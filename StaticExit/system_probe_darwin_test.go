package main

import (
	"context"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSystemProbeMatchesStandalone(t *testing.T) {
	targets := probeTargets(ipv4Probe, true)
	if !slices.Equal(targets, []string{"https://1.1.1.1/cdn-cgi/trace", "https://1.0.0.1/cdn-cgi/trace", ipv4Probe, "https://icanhazip.com/"}) {
		t.Fatal(targets)
	}
	t.Setenv("HTTPS_PROXY", "http://fixture.invalid")
	for _, address := range append(targets, systemWebURL) {
		cmd, err := systemProbeCommand(t.Context(), address)
		if err != nil || cmd.Path != "/usr/bin/curl" || cmd.Args[1] != "-q" || len(cmd.Env) != 1 || !strings.HasPrefix(cmd.Env[0], "PATH=") || !strings.Contains(strings.Join(cmd.Args, " "), "--noproxy * --proxy  --proto =https --connect-timeout 10 --max-time 10") {
			t.Fatal("probe must use direct system HTTPS")
		}
	}
	if _, err := systemProbeCommand(t.Context(), "https://example.org/"); err == nil {
		t.Fatal("accepted arbitrary url")
	}
	for _, bad := range []string{"8.8.8.8", "ip=8.8.8.8\n000", strings.Repeat("x", 1025) + "\n200"} {
		if _, err := systemProbeResponse([]byte(bad)); err == nil {
			t.Fatal("bad response accepted")
		}
	}
}

func TestSystemPathIndependentDNSAndHTTPS(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var domains atomic.Int32
	started := make(chan struct{}, 2)
	client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "1.1.1.1" && r.URL.Host != "1.0.0.1" {
			domains.Add(1)
			return nil, errors.New("stale DNS")
		}
		started <- struct{}{}
		return systemProbeResponse([]byte("fl=fixture\nip=8.8.8.8\nloc=US\n\n200"))
	})}
	lookup := func(ctx context.Context, host string) bool {
		if !strings.HasSuffix(host, ".google.com") {
			return false
		}
		select {
		case <-started:
			return true
		case <-ctx.Done():
			return false
		}
	}
	ip, err := verifySystemPath(ctx, client, probeTargets(ipv4Probe, true), "8.8.8.8", lookup)
	if err != nil || ip != "8.8.8.8" || domains.Load() != 0 {
		t.Fatalf("numeric wave failed: %q %v", ip, err)
	}
}

func TestSystemPathFailsClosed(t *testing.T) {
	client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) { return mockResponse(200, "8.8.8.8") })}
	targets := probeTargets(ipv4Probe, true)
	names := map[string]bool{}
	ip, err := verifySystemPath(t.Context(), client, targets, "8.8.8.8", func(_ context.Context, host string) bool { names[host] = true; return false })
	if ip != "" || err == nil || !strings.Contains(err.Error(), "DNS") || len(names) != 3 {
		t.Fatal("failed DNS accepted or challenge reused")
	}
	ok := func(context.Context, string) bool { return true }
	_, err = verifySystemPath(t.Context(), client, targets, "8.8.4.4", ok)
	var mismatch ipMismatch
	if !errors.As(err, &mismatch) {
		t.Fatal("wrong IP accepted", err)
	}
	client.Transport = mockTransport(func(*http.Request) (*http.Response, error) { return mockResponse(503, "8.8.8.8") })
	if _, err = verifySystemPath(t.Context(), client, targets, "", ok); err == nil || !strings.Contains(err.Error(), "503") {
		t.Fatal("HTTP error hidden", err)
	}
}

// Exercise the real macOS curl with a loopback-only HTTPS origin and a
// test-only CA. Do not touch the system trust store, routes or DNS settings.
func TestMacSystemCurlLoopback(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/web" {
			w.WriteHeader(429)
			io.WriteString(w, strings.Repeat("x", 2048))
			return
		}
		io.WriteString(w, "ip=8.8.8.8\nloc=US\n")
	}))
	defer server.Close()
	cert := filepath.Join(t.TempDir(), "test.pem")
	if err := os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		target, path, ip string
		status           int
	}{{ipv4Probe, "/", "8.8.8.8", 200}, {systemWebURL, "/web", "", 429}} {
		cmd, err := systemProbeCommand(t.Context(), test.target)
		if err != nil {
			t.Fatal(err)
		}
		cmd.Args = append(cmd.Args[:len(cmd.Args)-1], "--cacert", cert, server.URL+test.path)
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		resp, err := systemProbeResponse(out)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != test.status || publicProbeIP(string(body)) != test.ip {
			t.Fatal("wrong probe result")
		}
	}
}
