//go:build go1.25

package main

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// All nonzero fixture latencies are in milliseconds. A zero waits for cancellation.
// -1 selects a deterministic mix of healthy nodes, unavailable sites and dead relays.
func fixtureTimes(msA, msB time.Duration, i int) (time.Duration, time.Duration) {
	if msA != -1 {
		return msA, msB
	}
	switch i % 8 {
	case 0:
		return 0, 0
	case 1:
		return 0, 80
	case 2:
		return 4200, 0
	default:
		return 100, 80
	}
}

func TestAdaptiveProbeReplay(t *testing.T) {
	for _, tc := range []struct {
		n            int
		shared       bool
		main, backup time.Duration
	}{
		{64, false, 0, 80}, {24, true, 0, 80}, {256, false, 0, 80}, {256, false, 100, 80}, {256, false, 0, 0}, {256, true, 0, 80}, {256, false, 4200, 0}, {256, true, 100, 80}, {256, false, -1, -1},
	} {
		synctest.Test(t, func(t *testing.T) {
			nodes := make([]delayNode, tc.n)
			for i := range nodes {
				host := fmt.Sprintf("mock%d.invalid", i)
				if tc.shared {
					host = "mock.invalid"
				}
				nodes[i] = delayNode{nodeAlias(i), nodeAlias(i), host}
			}
			var primary, backup, live, peak atomic.Int32
			client := &http.Client{Transport: mockTransport(func(req *http.Request) (*http.Response, error) {
				n := live.Add(1)
				defer live.Add(-1)
				for p := peak.Load(); n > p && !peak.CompareAndSwap(p, n); p = peak.Load() {
				}
				q := req.URL.Query()
				if q.Get("expected") != "204" {
					t.Error("missing status check")
				}
				i, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(req.URL.Path, "/proxies/WorkNook-Node-"), "/delay"))
				if err != nil || i < 0 || i >= tc.n {
					t.Error("unexpected alias")
					return mockResponse(400, "")
				}
				ms, alt := fixtureTimes(tc.main, tc.backup, i)
				switch q.Get("url") {
				case delayTarget:
					primary.Add(1)
				case delayBackup:
					backup.Add(1)
					ms = alt
				default:
					t.Error("bad URL")
				}
				if ms == 0 {
					<-req.Context().Done()
					return nil, req.Context().Err()
				}
				select {
				case <-req.Context().Done():
					return nil, req.Context().Err()
				case <-time.After(ms * time.Millisecond):
					return mockResponse(200, fmt.Sprintf(`{"delay":%d}`, ms))
				}
			})}
			start := time.Now()
			got, err := adaptiveDelays(context.Background(), &coreProcess{}, client, "http://localhost", "", delayTarget, nodes, nil)
			if err != nil || len(got) != tc.n || live.Load() != 0 {
				t.Fatal(err, len(got), live.Load())
			}
			ok, timedout, missed := 0, 0, 0
			for i, row := range got {
				if row.Name != nodes[i].name {
					t.Error("node order changed")
				}
				a, b := fixtureTimes(tc.main, tc.backup, i)
				if a == 0 && b == 0 && row.OK {
					t.Error("unreachable relay reported a success")
				}
				if (a > 0 || b > 0) && !row.OK {
					missed++
				}
				if row.OK {
					ok++
				}
				if row.Timeout {
					timedout++
				}
			}
			if missed != 0 {
				t.Errorf("missed %d usable nodes", missed)
			}
			if peak.Load() > 104 || (tc.shared && peak.Load() > 27) {
				t.Error("probe limit exceeded")
			}
			if tc.main == 0 && tc.backup == 0 {
				for _, row := range got {
					if !row.Unconfirmed || row.Timeout {
						t.Fatal("outage misreported as node timeout")
					}
				}
			}
			if tc.main == -1 && (timedout != 32 || ok != 224) {
				t.Error("invalid mixed-batch classification")
			}
			if tc.main == 100 && !tc.shared && time.Since(start) > 350*time.Millisecond {
				t.Error("concurrency did not adapt")
			}
			t.Logf("n=%d shared=%t primary=%dms alt=%dms sent=%d/%d peak=%d ok=%d timeout=%d missed=%d elapsed=%v", tc.n, tc.shared, tc.main, tc.backup, primary.Load(), backup.Load(), peak.Load(), ok, timedout, missed, time.Since(start))
		})
	}
}
