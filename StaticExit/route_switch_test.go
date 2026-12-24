package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func selectorFixture(t *testing.T) (string, []byte, []byte) {
	t.Helper()
	parent := ""
	if runtime.GOOS == "darwin" {
		parent = "/tmp"
	}
	dir, err := os.MkdirTemp(parent, "wn-switch-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	route := mockSystemRoute()
	route.Text = `proxies:
- {name: sample, type: socks5, server: a.invalid, port: 1080}
- {name: alternate, type: socks5, server: b.invalid, port: 1080}
- {name: forbidden, type: socks5, server: c.invalid, port: 1080, custom-script: disallowed}`
	build := func(r request) []byte {
		config, err := buildRouteConfig(r, &proxyEndpoint{}, "api.ipify.org", true)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(config), "c.invalid") || !strings.Contains(string(config), `"dialer-proxy":"`+relayName+`"`) {
			t.Fatal("untrusted proxy or missing dialer")
		}
		return config
	}
	next := route
	next.Relay = "alternate"
	next.Seq = 123
	next.Action = "connect"
	if !sameRelayPolicy(route, next) || routeFingerprint(route) == routeFingerprint(next) {
		t.Fatal("relay change not detected")
	}
	old, alternate := build(route), build(next)
	if selectedAlias(old) != nodeAlias(0) || selectedAlias(alternate) != nodeAlias(1) {
		t.Fatal("unstable relay names")
	}
	for _, change := range []func(*request){
		func(r *request) { r.Bypass = "different.example" },
		func(r *request) { r.Apps = []string{"fixture"} },
		func(r *request) { r.Text += "\n" },
		func(r *request) { profile := *r.Exit; profile.Password = "changed"; r.Exit = &profile },
	} {
		modified := next
		change(&modified)
		if sameRelayPolicy(route, modified) || routeFingerprint(modified) == routeFingerprint(next) {
			t.Fatal("policy changes must revalidate")
		}
	}
	return dir, old, alternate
}

func TestSelectorRestoresOrRetiresAfterFailedReset(t *testing.T) {
	dir, old, next := selectorFixture(t)
	api, err := net.Listen("unix", filepath.Join(dir, "api.sock"))
	if err != nil {
		t.Fatal(err)
	}
	var selected atomic.Value
	var rejectRollback atomic.Bool
	server := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "PUT /proxies/" + relayName:
			var input struct{ Name string }
			if json.NewDecoder(r.Body).Decode(&input) != nil {
				t.Error("bad command")
			}
			selected.Store(input.Name)
		case "GET /proxies/" + relayName:
			json.NewEncoder(w).Encode(map[string]any{"now": selected.Load()})
			return
		case "DELETE /connections":
			if selected.Load() == nodeAlias(1) || rejectRollback.Load() {
				w.WriteHeader(500)
				return
			}
		default:
			t.Error("unexpected endpoint")
		}
		w.WriteHeader(204)
	})}
	go server.Serve(api)
	defer server.Close()
	c, err := newCoreControl(dir, old, nil)
	if err != nil {
		t.Fatal(err)
	}
	if c.switchRelay(t.Context(), next) == nil || selected.Load() != nodeAlias(0) || selectedAlias(c.config) != nodeAlias(0) {
		t.Fatal("old selector not restored")
	}
	rejectRollback.Store(true)
	if c.switchRelay(t.Context(), next) == nil || c.config != nil {
		t.Fatal("ambiguous route left active")
	}
}

func TestSelectorRealCoreWithoutTUN(t *testing.T) {
	path := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if path == "" {
		t.Skip("set WORKNOOK_TEST_MIHOMO for a local controller test")
	}
	dir, old, next := selectorFixture(t)
	c, err := newCoreControl(dir, old, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := manager{core: path}
	process, err := m.startCore(dir, c.config)
	if err != nil {
		t.Fatal(err)
	}
	defer process.stop()
	if err = c.ready(t.Context(), process); err != nil {
		t.Fatal(err)
	}
	for _, config := range [][]byte{next, old} {
		if err = c.switchRelay(t.Context(), config); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPriorityInterruptAndDeferredZoneRestore(t *testing.T) {
	ctx, done := context.WithTimeout(t.Context(), 4*time.Second)
	defer done()
	server, client := net.Pipe()
	w := tunnelClient{&serviceSession{Conn: client}, tunnelScanner(client)}
	defer w.close()
	started := make(chan struct{})
	finish := make(chan struct{})
	stopped := make(chan error, 1)
	var restored atomic.Int32
	zone := &timezoneSession{path: filepath.Join(t.TempDir(), "zone.json"), os: zoneSystem{
		read: func(context.Context) (string, error) { return "temporary", nil },
		set: func(ctx context.Context, zone string) error {
			select {
			case <-finish:
			case <-ctx.Done():
				return ctx.Err()
			}
			if zone != "original" {
				t.Error("wrong restore target")
			}
			restored.Add(1)
			return nil
		},
	}}
	if err := writeSettingsFile(zone.path, timezoneBackup{Original: "original", Applied: "temporary"}); err != nil {
		t.Fatal(err)
	}
	go func() {
		defer server.Close()
		stopped <- serveTunnelSession(ctx, server, func(task context.Context, _ []byte) error {
			close(started)
			<-task.Done()
			return task.Err()
		}, func(context.Context, []byte, string) (*coreProcess, error) { return nil, errors.New("must not launch") }, func(*coreProcess, string) error { return nil }, zone)
	}()
	task, interrupt := context.WithCancel(ctx)
	defer interrupt()
	requestDone := make(chan error, 1)
	go func() {
		_, err := w.send(task, tunnelCommand{Action: "start", Route: mockSystemRoute()})
		requestDone <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("validation never started")
	}
	start := time.Now()
	interrupt()
	if err := <-requestDone; err == nil {
		t.Fatal("interrupted work returned success")
	}
	reply, err := w.send(ctx, tunnelCommand{Action: "stop"})
	if err != nil || !reply.ZonePending || reply.Seq != 2 || reply.Running || time.Since(start) > time.Second {
		t.Fatal("stop blocked or misdelivered", err)
	}
	close(finish)
	w.close()
	if err := <-stopped; err != nil || restored.Load() != 1 {
		t.Fatal("did not finish restoration once", err)
	}
}

func TestFreshDNSRescuesStalledLookup(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	var calls atomic.Int32
	hosts := make(chan string, 3)
	drained := make(chan struct{})
	if !raceDNS(ctx, func(ctx context.Context, host string) bool {
		hosts <- host
		if calls.Add(1) == 1 {
			<-ctx.Done()
			close(drained)
			return false
		}
		return true
	}) {
		t.Fatal("failed to race DNS")
	}
	select {
	case <-drained:
	case <-ctx.Done():
		t.Fatal("loser not cancelled")
	}
	if <-hosts == <-hosts {
		t.Fatal("reused cached query")
	}
}

func TestStopDuringReplacementNeverReactivatesOldRoute(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	server, client := net.Pipe()
	defer client.Close()
	defer server.Close()
	w := tunnelClient{&serviceSession{Conn: client}, tunnelScanner(client)}
	previous := mockSystemRoute()
	m := manager{tunnel: &w, tunnelRoute: &previous, tunnelDevice: "fixture", current: &coreProcess{info: connection{System: true, State: "connected"}, done: make(chan struct{})}}
	task, abort := context.WithCancelCause(ctx)
	defer abort(nil)
	result := make(chan error, 1)
	go func() {
		replacement := mockSystemRoute()
		replacement.Bypass = "updated.invalid"
		_, err := m.connectSystem(task, replacement)
		result <- err
	}()
	server.SetDeadline(time.Now().Add(2 * time.Second))
	decoder := json.NewDecoder(server)
	var activate, interrupt tunnelCommand
	if decoder.Decode(&activate) != nil || activate.Action != "start" {
		t.Fatal("replacement missing")
	}
	abort(errUserStop)
	if decoder.Decode(&interrupt) != nil || interrupt.Action != "interrupt" || interrupt.Seq != activate.Seq {
		t.Fatal("wrong interruption target")
	}
	if err := json.NewEncoder(server).Encode(tunnelReply{Seq: activate.Seq, Error: "interrupted"}); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if !errors.Is(err, errUserStop) || w.session().seq != 1 {
			t.Fatal("stop started another operation", err)
		}
	case <-ctx.Done():
		t.Fatal("rollback blocked stop")
	}
}
