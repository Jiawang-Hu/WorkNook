package main

import (
	"context"
	"net/http"
	"net/netip"
	"sync/atomic"
	"testing"
	"time"
)

func TestStandbyRequiresCleanDNSAndUnchangedRouteMetric(t *testing.T) {
	const device = "WorkNook-test"
	routes := []defaultRoute{{2, netip.MustParseAddr("192.0.2.1"), 10}}
	base := networkSnapshot(nil, routes)
	parked := map[int]networkAdapter{9: {name: device, dns: []string{"fec0:0:0:ffff::1", "fec0:0:0:ffff::2", "fec0:0:0:ffff::3"}}}
	if windowsTunnelBusy(parked, device) || networkSnapshot(parked, routes) != base {
		t.Fatal("Windows placeholders were mistaken for configured DNS")
	}
	for _, resolver := range []string{"198.18.0.2", "2001:db8::53"} {
		parked[9] = networkAdapter{name: device, dns: []string{"fec0:0:0:ffff::1", resolver}}
		if !windowsTunnelBusy(parked, device) || networkSnapshot(parked, routes) == base {
			t.Fatal("a stopped interface retained a DNS server")
		}
	}
	routes[0].metric++
	if networkSnapshot(nil, routes) == base {
		t.Fatal("default route priority changed")
	}
}

func TestWindowsSnapshotOrderAndUplink(t *testing.T) {
	v4 := netip.MustParseAddr("192.0.2.1")
	v6 := netip.MustParseAddr("fe80::1")
	adapters := map[int]networkAdapter{
		1: {name: "WorkNook-test", up: true, tun: true},
		2: {name: "VPN", up: true, vpn: true},
		3: {name: "Wi-Fi", up: true, metric: 35, dns: []string{"192.0.2.2", "192.0.2.3"}},
		4: {name: "Ethernet", up: true, metric: 10, dns: []string{"2001:db8::1"}},
		5: {name: "Disabled"},
		6: {name: "IPv6 only", up: true},
	}
	routes := []defaultRoute{{1, v4, 0}, {2, v4, 1}, {3, v4, 1}, {4, v4, 15}, {5, v4, 1}, {6, v6, 1}}
	if got := delayUplink(adapters, routes, 1); got != "Ethernet" {
		t.Fatalf("incorrect combined metric or excluded route: %q", got)
	}
	if got := delayUplink(adapters, routes[:2], 1); got != "" {
		t.Fatal("selected a VPN or the active TUN")
	}
	if tunnelIndex(adapters, "*") != 1 || tunnelIndex(adapters, "WorkNook-test") != 1 || tunnelIndex(adapters, "Wi-Fi") != 0 {
		t.Fatal("TUN address or device isolation failed")
	}
	before := networkSnapshot(adapters, routes)
	routes[0], routes[5] = routes[5], routes[0]
	if networkSnapshot(adapters, routes) != before {
		t.Fatal("reordered routes changed the snapshot")
	}
	routes[0].hop = netip.MustParseAddr("fe80::2")
	if networkSnapshot(adapters, routes) == before {
		t.Fatal("missed IPv6 next hop change")
	}
	routes[0].hop = v6
	dns := adapters[3].dns
	dns[0], dns[1] = dns[1], dns[0]
	if networkSnapshot(adapters, routes) == before {
		t.Fatal("missed DNS priority change")
	}
}

func TestWindowsStandbyRelease(t *testing.T) {
	for _, a := range []networkAdapter{{up: true}, {tun: true}, {up: true, tun: true}, {}} {
		a.name = "WorkNook-fixture"
		if windowsTunnelBusy(map[int]networkAdapter{1: a, 2: {up: true, name: "other"}}, a.name) != (a.up || a.tun) {
			t.Fatal("incorrect standby state")
		}
	}
}

func TestWindowsBatchRetryIndependentOfStalledPeer(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	started := time.Now()
	defer cancel()
	attempt := 0
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/proxies/slow/delay" {
			if req.URL.Query().Get("url") == delayBackup {
				return mockResponse(503, "")
			}
			select {
			case <-req.Context().Done():
				return nil, req.Context().Err()
			case <-time.After(3 * time.Second):
				return mockResponse(200, `{"delay":45}`)
			}
		}
		if req.URL.Path == "/proxies/stalled/delay" {
			<-req.Context().Done()
			return nil, req.Context().Err()
		}
		attempt++
		if attempt == 1 {
			return mockResponse(504, "")
		}
		return mockResponse(200, `{"delay":87}`)
	})}
	progress := make(chan nodeLatency, 2)
	done := make(chan []nodeLatency, 1)
	go func() {
		rows, _ := probeDelays(ctx, &coreProcess{}, client, "http://localhost", "", delayTarget, []delayNode{{"stalled", "stalled", "a"}, {"recovered", "recovered", "b"}, {"slow", "slow", "c"}}, progress)
		done <- rows
	}()
	select {
	case row := <-progress:
		if !row.OK || row.Name != "recovered" || row.Attempts != 2 {
			t.Fatal(row)
		}
	case <-time.After(time.Second):
		t.Fatal("retry waited for a stalled peer")
	}
	select {
	case row := <-progress:
		if !row.OK || row.Name != "slow" || row.Delay != 45 {
			t.Fatal(row)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("a 3s handshake was dropped or delayed behind the stalled node")
	}
	rows := <-done
	if elapsed := time.Since(started); elapsed < 5*time.Second || elapsed > 6*time.Second {
		t.Fatal("unexpected per-node budget", elapsed)
	}
	if len(rows) != 3 || rows[0].OK || !rows[0].Timeout || rows[0].Attempts != 2 || rows[1].Delay != 87 {
		t.Fatal(rows)
	}
}

func TestWindowsBackupRescuesStuckProbe(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	stopped := make(chan struct{})
	updates := make(chan nodeLatency, 2)
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		q := req.URL.Query()
		if q.Get("expected") != "204" || req.URL.Path != "/proxies/a/delay" {
			t.Error("backup changed relay or accepted arbitrary responses")
		}
		switch q.Get("url") {
		case delayTarget:
			<-req.Context().Done()
			close(stopped)
			return nil, req.Context().Err()
		case delayBackup:
			return mockResponse(200, `{"delay":77}`)
		}
		return mockResponse(500, "")
	})}
	rows, err := probeDelays(ctx, &coreProcess{}, client, "http://localhost", "", delayTarget, []delayNode{{"a", "a", "example"}}, updates)
	if err != nil || len(rows) != 1 || rows[0].Delay != 77 || rows[0].Attempts != 2 || rows[0].Timeout || len(updates) != 1 || <-updates != rows[0] {
		t.Fatal("expected one recovered result", rows, err)
	}
	select {
	case <-stopped:
	default:
		t.Fatal("original probe still running")
	}
}

func TestWindowsBackupRescuesFullBatch(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	var started, stopped atomic.Int32
	allStarted := make(chan struct{})
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Query().Get("url") {
		case delayTarget:
			if started.Add(1) == delayParallelism {
				close(allStarted)
			}
			<-req.Context().Done()
			stopped.Add(1)
			return nil, req.Context().Err()
		case delayBackup:
			select {
			case <-allStarted:
				return mockResponse(200, `{"delay":77}`)
			case <-req.Context().Done():
				return nil, req.Context().Err()
			}
		default:
			t.Error("unexpected probe target")
			return mockResponse(500, "")
		}
	})}
	hosts := []string{"a.example", "b.example", "c.example"}
	nodes := make([]delayNode, delayParallelism)
	for i := range nodes {
		alias := nodeAlias(i)
		nodes[i] = delayNode{alias, alias, hosts[i/delayPerHost]}
	}
	updates := make(chan nodeLatency, len(nodes))
	rows, err := probeDelays(ctx, &coreProcess{}, client, "http://localhost", "", delayTarget, nodes, updates)
	if err != nil || len(rows) != len(nodes) || len(updates) != len(nodes) || stopped.Load() != delayParallelism {
		t.Fatalf("full batch did not recover: rows=%d updates=%d canceled=%d err=%v", len(rows), len(updates), stopped.Load(), err)
	}
	for _, row := range rows {
		if !row.OK || row.Timeout || row.Delay != 77 || row.Attempts != 2 {
			t.Fatal(row)
		}
	}
}

func TestWindowsSingleProbeSharesDeadlineAcrossRetries(t *testing.T) {
	var first time.Time
	calls := 0
	client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
		deadline, _ := req.Context().Deadline()
		calls++
		if calls == 1 {
			first = deadline
			if left := time.Until(deadline); left > 5*time.Second || left < 4800*time.Millisecond {
				t.Error("wrong budget", left)
			}
			return mockResponse(503, "")
		}
		if !deadline.Equal(first) || req.URL.Query().Get("timeout") == "5000" {
			t.Error("retry restarted the clock")
		}
		return mockResponse(200, `{"delay":123}`)
	})}
	rows, err := probeDelays(t.Context(), &coreProcess{}, client, "http://localhost", "", delayTarget, []delayNode{{"a", "a", "example"}}, nil)
	if err != nil || calls != 2 || len(rows) != 1 || !rows[0].OK {
		t.Fatal(rows, err)
	}
}

func TestWindowsDelayLimitsAndIndependentHosts(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	nodes := make([]delayNode, 96)
	for i := range nodes {
		nodes[i].host = "shared.example"
		if i%2 == 0 {
			nodes[i].host = "SHARED.EXAMPLE."
		}
	}
	nodes[len(nodes)-1].host = "independent.example"
	rows := make([]nodeLatency, len(nodes))
	started := make(chan int, len(nodes))
	done := make(chan struct{})
	go func() {
		defer close(done)
		runDelayRound(ctx, failedDelays(rows), delayParallelism, nodes, rows, func(ctx context.Context, i int) nodeLatency {
			started <- i
			<-ctx.Done()
			return nodeLatency{OK: true}
		})
	}()
	other := false
	for range delayPerHost + 1 {
		select {
		case i := <-started:
			if i == len(nodes)-1 {
				other = true
			}
		case <-ctx.Done():
			t.Fatal("independent probes stalled behind the shared relay")
		}
	}
	cancel()
	<-done
	if !other || len(started) != 0 || len(failedDelays(rows)) != len(rows) {
		t.Fatal("host cap, dispatch isolation or cancellation failed")
	}
}

func TestWindowsBackupDoesNotWaitForStalledPrimaries(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	targets := probeTargets(ipv4Probe, true)
	client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() == targets[2] {
			return mockResponse(200, "8.8.4.4")
		}
		<-r.Context().Done()
		return nil, r.Context().Err()
	})}
	if ip, err := checkExitSites(ctx, client, targets, "8.8.4.4"); err != nil || ip != "8.8.4.4" {
		t.Fatal("backup did not complete", err)
	}
}
