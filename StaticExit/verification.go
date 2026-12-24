package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"runtime"
	"strings"
	"sync/atomic"
	"time"
)

const systemWebURL = "https://www.google.com/generate_204"

var errProbeTLS = errors.New("出口检测未通过 TLS 证书验证。")
var errInconsistentIP = errors.New("不同检测站返回的出口 IP 不一致，请检查分流。")

func probeTargets(primary string, system bool) []string {
	// Keep custom/local probes and IPv6-only checks on their designated endpoint.
	if primary != ipv4Probe {
		return []string{primary}
	}
	if system && runtime.GOOS == "windows" {
		// Windows uses domain rules scoped to its probe process.
		return []string{primary, "https://icanhazip.com/", "https://www.cloudflare.com/cdn-cgi/trace", "https://checkip.amazonaws.com/"}
	}
	return []string{"https://1.1.1.1/cdn-cgi/trace", "https://1.0.0.1/cdn-cgi/trace", primary, "https://icanhazip.com/"}
}

func publicProbeIP(body string) string {
	if len(body) > 1024 {
		return ""
	}
	value := strings.TrimSpace(body)
	if strings.Contains(value, "=") {
		value = ""
		for line := range strings.SplitSeq(body, "\n") {
			if field, ok := strings.CutPrefix(line, "ip="); ok {
				if value != "" {
					return ""
				}
				value = strings.TrimSpace(field)
			}
		}
	}
	ip, err := netip.ParseAddr(value)
	if err != nil || !locationIP(value) {
		return ""
	}
	return ip.Unmap().String()
}

type siteFailure struct{ reason string }

func (e *siteFailure) Error() string { return e.reason }

type probeResult struct {
	tcpMS, tlsMS, firstByteMS int64
	ip                        string
	fatal                     error
	retry                     error
}

func probeOnce(ctx context.Context, client *http.Client, address, expected string) probeResult {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return probeResult{}
	}
	resp, err := client.Do(req)
	if err != nil {
		var invalid *tls.CertificateVerificationError
		if errors.As(err, &invalid) || errors.Is(err, errProbeTLS) {
			return probeResult{fatal: errProbeTLS}
		}
		var reason *siteFailure
		if errors.As(err, &reason) {
			return probeResult{retry: reason}
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return probeResult{retry: &siteFailure{"连接超时，中转线路或查询服务尚未响应。"}}
		}
		return probeResult{retry: &siteFailure{"无法连接公网 IP 查询服务。"}}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return probeResult{retry: &siteFailure{fmt.Sprintf("公网 IP 查询服务返回 HTTP %d。", resp.StatusCode)}}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1025))
	if err != nil {
		return probeResult{}
	}
	ip := publicProbeIP(string(data))
	if ip == "" {
		return probeResult{retry: &siteFailure{"公网 IP 查询服务未返回合法的公网地址。"}}
	}
	if expected != "" && ip != expected {
		return probeResult{fatal: ipMismatch{ip, expected}}
	}
	return probeResult{ip: ip}
}

// Trace only the verified winner. No host, address, certificate or path
// escapes the request. A late transport callback cannot mutate the manager.
func traceProbe(ctx context.Context, client *http.Client, site, expected string) probeResult {
	begin := time.Now()
	var dial, connected, handshake, secure, first atomic.Int64
	elapsed := func() int64 { return time.Since(begin).Milliseconds() }
	trace := &httptrace.ClientTrace{
		ConnectStart: func(_ string, _ string) { dial.Store(elapsed()) },
		ConnectDone: func(_ string, _ string, err error) {
			if err == nil {
				connected.Store(elapsed())
			}
		},
		TLSHandshakeStart: func() { handshake.Store(elapsed()) },
		TLSHandshakeDone: func(_ tls.ConnectionState, err error) {
			if err == nil {
				secure.Store(elapsed())
			}
		},
		GotFirstResponseByte: func() { first.Store(elapsed()) },
	}
	r := probeOnce(httptrace.WithClientTrace(ctx, trace), client, site, expected)
	r.tcpMS = max(0, connected.Load()-dial.Load())
	r.tlsMS = max(0, secure.Load()-handshake.Load())
	r.firstByteMS = first.Load()
	return r
}

// Start the backup pair after a head start, or as soon as both initial sites fail.
// Drain completed responses before accepting success or changing the route.
func checkExitSites(ctx context.Context, client *http.Client, targets []string, expected string) (string, error) {
	return checkExitSitesTimed(ctx, client, targets, expected, nil)
}
func checkExitSitesTimed(ctx context.Context, client *http.Client, targets []string, expected string, timing *networkCheck) (string, error) {
	task, cancel := context.WithCancel(ctx)
	defer cancel()
	probe := probeOnce
	if runtime.GOOS == "windows" && timing != nil {
		probe = traceProbe
	}
	replies := make(chan probeResult, len(targets))
	pending := 0
	launch := func(sites []string) {
		for _, site := range sites {
			pending++
			go func() { replies <- probe(task, client, site, expected) }()
		}
	}
	first := min(2, len(targets))
	launch(targets[:first])
	backup := targets[first:]
	headStart := 4 * time.Second
	if runtime.GOOS == "windows" && len(backup) != 0 {
		headStart = 90 * time.Millisecond
	}
	timer := time.NewTimer(headStart)
	defer timer.Stop()
	var found string
	var fatal, retry error
	for pending > 0 {
		select {
		case <-timer.C:
			if task.Err() == nil {
				launch(backup)
			}
			backup = nil
		case reply := <-replies:
			pending--
			if reply.retry != nil {
				retry = reply.retry
			}
			if reply.fatal != nil {
				fatal = reply.fatal
			}
			if reply.ip != "" {
				if timing != nil && found == "" {
					timing.TCPMS, timing.TLSMS, timing.FirstByteMS = reply.tcpMS, reply.tlsMS, reply.firstByteMS
				}
				if found != "" && reply.ip != found {
					fatal = errInconsistentIP
				}
				found = reply.ip
			}
			if fatal != nil || found != "" {
				cancel()
			}
			if pending == 0 && task.Err() == nil {
				launch(backup)
				backup = nil
			}
		}
	}
	if fatal != nil {
		return "", fatal
	}
	if found == "" && retry != nil && ctx.Err() == nil {
		return "", retry
	}
	return found, ctx.Err()
}
