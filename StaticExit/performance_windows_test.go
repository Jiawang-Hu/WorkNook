package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// Include a cold core launch, controller requests and real CONNECT handshakes
// against a loopback proxy. No user subscription or public traffic is needed.
func BenchmarkWindowsMihomoBatch(b *testing.B) {
	m := manager{core: os.Getenv("WORKNOOK_TEST_MIHOMO")}
	if m.core == "" {
		b.Skip("set WORKNOOK_TEST_MIHOMO to the packaged core")
	}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect || r.Host != "probe.invalid:80" {
			http.Error(w, "unexpected destination", http.StatusBadRequest)
			return
		}
		conn, stream, err := w.(http.Hijacker).Hijack()
		if err != nil {
			b.Error(err)
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(3 * time.Second))
		io.WriteString(conn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		for {
			if _, err := http.ReadRequest(stream.Reader); err != nil {
				return
			}
			time.Sleep(5 * time.Millisecond)
			io.WriteString(conn, "HTTP/1.1 204 No Content\r\n\r\n")
		}
	}))
	defer proxy.Close()
	var source strings.Builder
	source.WriteString("proxies:\n")
	for i := range 256 {
		fmt.Fprintf(&source, "- {name: test%d, type: http, server: 127.0.0.1, port: %d}\n", i, proxy.Listener.Addr().(*net.TCPAddr).Port)
	}
	req := request{Text: source.String()}
	for b.Loop() {
		rows, err := m.measureNodes(b.Context(), req, "http://probe.invalid/generate_204", "", nil)
		if err != nil || len(rows) != 256 || len(failedDelays(rows)) > 0 {
			b.Fatal("incomplete measurements", len(failedDelays(rows)), err)
		}
	}
}

func BenchmarkWindowsNetworkSnapshot(b *testing.B) {
	for b.Loop() {
		if snapshot, released := afterTunnel(b.Context(), "WorkNook-fixture"); !released || snapshot == "" {
			b.Fatal("network snapshot unavailable")
		}
	}
}

// Measure the scheduler separately from Internet variability. Each alias must
// complete a fresh controller request, even with a zero-latency transport.
func BenchmarkWindowsDelayBatch(b *testing.B) {
	for _, latency := range []time.Duration{0, 30 * time.Millisecond} {
		b.Run(latency.String(), func(b *testing.B) {
			client := &http.Client{Transport: mockTransport(func(*http.Request) (*http.Response, error) {
				time.Sleep(latency)
				return mockResponse(200, `{"delay":30}`)
			})}
			nodes := make([]delayNode, 256)
			for i := range nodes {
				nodes[i] = delayNode{fmt.Sprint(i), nodeAlias(i), fmt.Sprintf("relay%d.example", i)}
			}
			for b.Loop() {
				got, err := probeDelays(b.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, nodes, nil)
				if err != nil || len(got) != len(nodes) || len(failedDelays(got)) != 0 {
					b.Fatal("incomplete batch", err)
				}
			}
		})
	}
}
