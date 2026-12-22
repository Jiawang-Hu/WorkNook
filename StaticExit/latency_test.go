package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestDelayRoundRecoversSharedOutage(t *testing.T) {
	var mu sync.Mutex
	attempts := map[string]int{}
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Query().Get("timeout") != "5000" || req.URL.Query().Get("url") != delayTarget {
			t.Error("probe parameters changed")
		}
		mu.Lock()
		defer mu.Unlock()
		key := req.URL.Path
		attempts[key]++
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
	rows := make([]nodeLatency, 16)
	for i := range rows {
		names[i] = fmt.Sprint("test", i)
		rows[i].Name = names[i]
	}
	got, err := probeDelays(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, names, rows)
	if err != nil {
		t.Fatal(err)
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
	rows, err := probeDelays(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, []string{"a", "b"}, []nodeLatency{{Name: "a"}, {Name: "b"}})
	if err != nil {
		t.Fatal(err)
	}
	m := manager{cache: dir}
	m.saveMeasurements(req, rows, false)
	cached := delayCache(dir, req, nil)
	if len(cached) != 2 || !cached[0].Timeout || cached[1].Timeout || cached[0].OK || cached[1].OK || cached[0].Delay != 0 || cached[1].Delay != 0 {
		t.Fatal(cached)
	}
	checks, err := readSettingsFile[[]networkCheck](filepath.Join(dir, "network-checks.json"))
	if err != nil || checks == nil || len(*checks) != 1 {
		t.Fatal("missing diagnostics")
	}
	counts := (*checks)[0].Nodes["socks5"]
	if counts.Retried != 2 || counts.Recovered != 0 || counts.TimedOut != 1 {
		t.Fatal(counts)
	}
}

func TestSelectionLatencyMeasuresNodesBeyondFirstBatch(t *testing.T) {
	aliases := make([]string, latencyBatchSize+1)
	rows := make([]nodeLatency, len(aliases))
	for i := range aliases {
		aliases[i] = nodeAlias(i)
		rows[i].Name = fmt.Sprintf("relay %d", i)
	}
	lastPath := "/proxies/" + aliases[len(aliases)-1] + "/delay"
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == lastPath {
			return mockResponse(200, `{"delay":25}`)
		}
		return mockResponse(200, `{"delay":100}`)
	})}
	got, err := probeDelayBatches(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, aliases, rows)
	if err != nil {
		t.Fatal(err)
	}
	for i, row := range got {
		want := uint16(100)
		if i == len(got)-1 {
			want = 25
		}
		if !row.OK || row.Delay != want {
			t.Errorf("node %d: got %+v, want %d ms", i, row, want)
		}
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
		runDelayRound(ctx, failedDelays(rows), 4, rows, func(ctx context.Context, i int) nodeLatency {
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
