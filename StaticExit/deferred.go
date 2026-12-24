package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type webCheck struct {
	cancel context.CancelFunc
	done   chan string
}

type locationJob struct {
	cancel context.CancelFunc
	done   chan *exitLocation
}

// Only the command loop mutates connection state. Join pending requests before
// releasing the TUN or switching routes, even if a result is already buffered.
func (m *manager) cancelLocation() {
	if job := m.locating; job != nil {
		job.cancel()
		<-job.done
		m.locating = nil
	}
}

func (m *manager) cancelChecks() {
	if job := m.web; job != nil {
		job.cancel()
		<-job.done
		m.web = nil
	}
	m.cancelLocation()
}

func (m *manager) collectChecks() {
	if job := m.web; job != nil {
		select {
		case warning := <-job.done:
			m.networkWarning = warning
			result := "ok"
			if warning != "" {
				result = "warning"
			}
			m.recordCheck(networkCheck{Phase: "deferred", Result: result})
			m.web = nil
		default:
		}
	}
	if job := m.locating; job != nil {
		select {
		case location := <-job.done:
			m.finishLocation(location)
		default:
		}
	}
}

func (m *manager) finishLocation(location *exitLocation) {
	m.locating = nil
	if m.current == nil || !m.current.running() {
		return
	}
	m.current.info.Location = location
	if m.followTimezone {
		parent := m.background
		if parent == nil {
			parent = context.Background()
		}
		ctx, cancel := context.WithTimeout(parent, 10*time.Second)
		defer cancel()
		m.applyLocationTimezone(ctx, m.current)
	}
}

func (m *manager) startLocation(ip string) {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	job := &locationJob{cancel, make(chan *exitLocation, 1)}
	m.locating = job
	lookup := m.location
	go func() {
		defer cancel()
		loc, err := lookup(ctx, ip)
		if err != nil {
			job.done <- nil
			return
		}
		job.done <- &loc
	}()
}

func (m *manager) startDeferredChecks() {
	m.networkWarning = ""
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	job := &webCheck{cancel, make(chan string, 1)}
	m.web = job
	process := m.current
	go func() {
		defer cancel()
		job.done <- deferredChecks(ctx, process.info.IP, func(ctx context.Context) (string, error) {
			if process.info.Proxy == nil {
				return process.info.IP, nil
			}
			return m.probe(ctx, process)
		}, systemProbeClient())
	}()
}

func deferredChecks(ctx context.Context, verified string, probe func(context.Context) (string, error), client *http.Client) string {
	web := make(chan string, 1)
	go func() { web <- checkWeb(ctx, client) }()
	actual, err := probe(ctx)
	var warnings []string
	if err != nil {
		warnings = append(warnings, "本地代理端口检测失败，请重新检测出口。")
	} else if actual != verified {
		warnings = append(warnings, "本地代理与系统出口 IP 不一致，请重新连接。")
	}
	if warning := <-web; warning != "" {
		warnings = append(warnings, warning)
	}
	return strings.Join(warnings, " ")
}

func checkWeb(ctx context.Context, client *http.Client) string {
	defer client.CloseIdleConnections()
	task, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	type webResult struct {
		status     int
		certFailed bool
	}
	results := make(chan webResult, 2)
	attempt := func() {
		req, _ := http.NewRequestWithContext(task, http.MethodGet, systemWebURL, nil)
		resp, err := client.Do(req)
		if err != nil {
			var cert *tls.CertificateVerificationError
			results <- webResult{certFailed: errors.As(err, &cert) || errors.Is(err, errProbeTLS)}
			return
		}
		resp.Body.Close()
		results <- webResult{status: resp.StatusCode}
	}
	go attempt()
	timer := time.NewTimer(4 * time.Second)
	defer timer.Stop()
	pending := 1
	retried := false
	var status int
	var fatal bool
	for pending > 0 {
		select {
		case <-timer.C:
		case result := <-results:
			pending--
			if result.certFailed {
				fatal = true
			}
			if status == 0 {
				status = result.status
			}
			if fatal || status != 0 {
				cancel()
			}
		}
		if !retried && task.Err() == nil {
			retried = true
			pending++
			go attempt()
		}
	}
	if fatal {
		return "Google 网页证书验证失败。"
	}
	if status == http.StatusOK || status == http.StatusNoContent {
		return ""
	}
	if status != 0 {
		return fmt.Sprintf("Google 已建立 HTTPS 连接，网站返回 HTTP %d。", status)
	}
	return "Google 网页连通性检测未通过。"
}
