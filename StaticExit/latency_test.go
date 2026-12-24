package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"testing"
	"time"
)

func TestSelectionLatencyUsesCompleteRecentBatch(t *testing.T) {
	m := manager{cache: t.TempDir()}
	req := request{network: delayNetwork(), SubscriptionID: "fixture", Text: `proxies:
- {name: first, type: socks5, server: relay.example, port: 1080}
- {name: second, type: socks5, server: other.example, port: 1080}`}
	first := nodeLatency{Name: "first", OK: true, Delay: 100}
	second := nodeLatency{Name: "second", Timeout: true}
	delayCache(m.cache, req, []nodeLatency{first})
	result, err := m.beginSelectionLatency(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	if result.(map[string]any)["rows"] != nil || m.latency == nil {
		t.Fatal("a partial cache replaced an actual candidate measurement")
	}
	m.stopLatency()
	delayCache(m.cache, req, []nodeLatency{first, second})
	result, err = m.beginSelectionLatency(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	if rows, ok := result.(map[string]any)["rows"].([]nodeLatency); !ok || len(rows) != 2 || m.latency != nil {
		t.Fatal("a recent complete batch was not reused")
	}
}

func TestDelayRoundRecoversSharedOutage(t *testing.T) {
	var mu sync.Mutex
	attempts := map[string]int{}
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		timeout, _ := strconv.Atoi(req.URL.Query().Get("timeout"))
		valid := timeout == 5000
		if runtime.GOOS == "windows" {
			valid = timeout > 0 && int64(timeout) <= windowsNodeBudget.Milliseconds()
		}
		mu.Lock()
		defer mu.Unlock()
		key := req.URL.Path
		attempts[key]++
		want := delayTarget
		if runtime.GOOS == "windows" && attempts[key] == 2 {
			want = delayBackup
		}
		if !valid || req.URL.Query().Get("url") != want {
			t.Error("unexpected probe parameters")
		}
		if attempts[key] == 1 && key != "/proxies/test0/delay" && key != "/proxies/test15/delay" {
			if key == "/proxies/test12/delay" {
				return mockResponse(503, "")
			}
			return mockResponse(504, "")
		}
		if key == "/proxies/test8/delay" && attempts[key] == 2 {
			return mockResponse(504, "")
		}
		return mockResponse(200, `{"delay":123}`)
	})}
	names := make([]string, 16)
	nodes := make([]delayNode, 16)
	for i := range nodes {
		names[i] = fmt.Sprint("test", i)
		nodes[i] = delayNode{names[i], names[i], "relay.example"}
	}
	job := &latencyJob{updates: make(chan nodeLatency, len(nodes)), done: make(chan struct{})}
	got, err := probeDelays(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, nodes, job.updates)
	if err != nil {
		t.Fatal(err)
	}
	m := manager{latency: job}
	partial, err := m.latencyResult()
	if err != nil {
		t.Fatal(err)
	}
	progress := partial.(map[string]any)
	seen := map[string]bool{}
	for _, row := range progress["updates"].([]nodeLatency) {
		if !row.OK || seen[row.Name] {
			t.Fatal("progress included a failure or duplicate success")
		}
		seen[row.Name] = true
	}
	if progress["pending"] != true || len(seen) != len(nodes) || len(job.progress()) != 0 {
		t.Fatal("progress was incomplete or published twice")
	}
	for i, row := range got {
		want := 2
		if i == 0 || i == 15 {
			want = 1
		}
		if i == 8 {
			want = 3
		}
		if row.Name != names[i] || !row.OK || row.Delay != 123 || row.Timeout || row.Attempts != want || attempts["/proxies/"+row.Name+"/delay"] != want {
			t.Errorf("bad row %d %+v", i, row)
		}
	}
}

func TestDelayPermanentFailureReplacesSuccess(t *testing.T) {
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/proxies/a/delay" {
			return mockResponse(504, "")
		}
		return mockResponse(200, `{"delay":0}`)
	})}
	dir := t.TempDir()
	req := request{SubscriptionID: "test", Text: "proxies: [{name: a, type: socks5, server: proxy.invalid, port: 80}, {name: b, type: socks5, server: proxy.invalid, port: 81}]"}
	delayCache(dir, req, []nodeLatency{{Name: "a", OK: true, Delay: 97}})
	rows, err := probeDelays(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, []delayNode{{"a", "a", "proxy.invalid"}, {"b", "b", "proxy.invalid"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := manager{cache: dir}
	m.saveMeasurements(req, rows, false, 0)
	cached := delayCache(dir, req, nil)
	wantTimeout := runtime.GOOS != "windows"
	if len(cached) != 2 || cached[0].Timeout != wantTimeout || cached[0].Unconfirmed == wantTimeout || cached[1].Timeout || cached[0].OK || cached[1].OK || cached[0].Delay != 0 || cached[1].Delay != 0 {
		t.Fatal(cached)
	}
	checks, err := readSettingsFile[[]networkCheck](filepath.Join(dir, "network-checks.json"))
	if err != nil || checks == nil || len(*checks) != 1 {
		t.Fatal("missing diagnostics")
	}
	counts := (*checks)[0].Nodes["socks5"]
	if counts.Retried != 2 || counts.Recovered != 0 || counts.TimedOut+counts.Unconfirmed != 1 {
		t.Fatal(counts)
	}
}

func TestDelayCancellationDrainsWorkers(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	rows := make([]nodeLatency, 32)
	started := make(chan struct{}, 32)
	done := make(chan struct{})
	go func() {
		defer close(done)
		runDelayRound(ctx, failedDelays(rows), 4, make([]delayNode, len(rows)), rows, func(ctx context.Context, i int, _ delaySlots) nodeLatency {
			started <- struct{}{}
			<-ctx.Done()
			return nodeLatency{OK: true, Delay: 99}
		})
	}()
	for range 4 {
		<-started
	}
	time.Sleep(120 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("probe did not stop")
	}
	if len(started) != 0 || len(failedDelays(rows)) != 32 {
		t.Fatal("excess parallelism or stale result")
	}
}

func TestAlreadyInstalledWorkerRetry(t *testing.T) {
	server, client := net.Pipe()
	defer server.Close()
	worker := tunnelClient{client, tunnelScanner(client)}
	defer worker.close()
	go func() {
		defer server.Close()
		input := json.NewDecoder(server)
		for _, step := range []struct {
			action, relay string
			rows          []nodeLatency
		}{
			{"latencyResult", "", []nodeLatency{{Name: "A", OK: true, Delay: 101}, {Name: "B", Timeout: true}}},
			{"startLatency", "B", nil},
			{"latencyResult", "", []nodeLatency{{Name: "B", OK: true, Delay: 111}}},
		} {
			var cmd tunnelCommand
			if input.Decode(&cmd) != nil || cmd.Action != step.action || cmd.Route.Relay != step.relay {
				t.Error("unexpected worker command")
				return
			}
			if json.NewEncoder(server).Encode(tunnelReply{Rows: step.rows}) != nil {
				return
			}
		}
	}()
	m := manager{tunnel: &worker, latency: &latencyJob{remote: &request{}}}
	pending, err := m.latencyResult()
	if err != nil || !pending.(map[string]bool)["pending"] {
		t.Fatal("expected retry", err)
	}
	reply, err := m.latencyResult()
	if err != nil {
		t.Fatal(err)
	}
	rows := reply.(map[string]any)["rows"].([]nodeLatency)
	if len(rows) != 2 || rows[0].Delay != 101 || rows[1].Delay != 111 || rows[1].Timeout || rows[1].Attempts != 2 {
		t.Fatal(rows)
	}
}

func TestCompleteDelayCacheAndInFlightIsolation(t *testing.T) {
	req := request{Text: "proxies: [{name: a, type: socks5, server: a.invalid, port: 80}, {name: b, type: socks5, server: b.invalid, port: 81}]", SubscriptionID: "fixture", network: "wifi-1"}
	m := manager{cache: t.TempDir(), latency: &latencyJob{source: req}}
	if !m.sameBatch(req) {
		t.Fatal("identical measurement not reused")
	}
	rows := []nodeLatency{{Name: "a", OK: true, Delay: 70}, {Name: "b", OK: true, Delay: 55}}
	delayCache(m.cache, req, rows)
	single := req
	single.Relay = "a"
	delayCache(m.cache, single, []nodeLatency{{Name: "a", OK: true, Delay: 1}})
	if m.sameBatch(single) {
		t.Fatal("single probe joined a full batch")
	}
	rows[0] = nodeLatency{Name: "a", Unconfirmed: true}
	delayCache(m.cache, req, rows)
	if got := delayCacheFile(m.cache, req, nil, true); len(got) != 2 || got[0].Delay != 70 {
		t.Fatal("incomplete measurement replaced full batch")
	}
	for _, change := range []func(*request){
		func(r *request) { r.network = "wifi-2" },
		func(r *request) { r.network = unknownNetwork },
		func(r *request) { r.SubscriptionID = "other" },
		func(r *request) { r.Text = "proxies: [{name: a, type: socks5, server: changed.invalid, port: 80}]" },
	} {
		other := req
		change(&other)
		if m.sameBatch(other) || len(delayCacheFile(m.cache, other, nil, true)) != 0 {
			t.Fatal("crossed cache boundary")
		}
	}
}

func TestShortGatewayTimeoutIsNotProof(t *testing.T) {
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/proxies/ok/delay" {
			return mockResponse(200, `{"delay":50}`)
		}
		return mockResponse(504, "")
	})}
	rows, err := adaptiveDelays(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, []delayNode{{"ok", "ok", "a"}, {"error", "error", "b"}}, nil)
	if err != nil || !rows[0].OK || rows[1].OK || rows[1].Timeout || !rows[1].Unconfirmed || rows[1].Attempts != 3 {
		t.Fatal("premature gateway error", rows, err)
	}
}

func TestRankingDoesNotReplaceMeasurements(t *testing.T) {
	rows := []nodeLatency{
		{Site: 1, OK: true, Delay: 75, Attempts: 1},
		{Site: 2, OK: true, Delay: 45, Attempts: 2},
		{Site: 2, OK: true, Delay: 120, Attempts: 3},
		{Site: 1, OK: true, Delay: 110, Attempts: 1},
	}
	compareSites(t.Context(), rows, func(ctx context.Context, i, site, attempt int) nodeLatency {
		if i != 1 || site != 1 || attempt != 3 {
			t.Error("unexpected recheck")
		}
		return nodeLatency{OK: true, Delay: 105}
	})
	if rows[0].Rank != 75 || rows[1].Rank != 105 || rows[1].Delay != 45 || rows[2].Rank != 0 || rows[3].Rank != 110 {
		t.Fatal("different sites compared as equivalent", rows)
	}
}
