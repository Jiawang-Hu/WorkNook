package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type mockTransport func(*http.Request) (*http.Response, error)

func (fn mockTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }
func mockResponse(code int, body string) (*http.Response, error) {
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestProbeBackupsAndRejectedResponses(t *testing.T) {
	targets := probeTargets(ipv4Probe, false)
	var attempts atomic.Int32
	client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
		attempts.Add(1)
		if r.URL.String() == targets[2] {
			return mockResponse(200, "ip=8.8.8.8\nloc=US")
		}
		return mockResponse(502, "")
	})}
	ip, err := checkExitSites(t.Context(), client, targets, "8.8.8.8")
	if err != nil || ip != "8.8.8.8" || attempts.Load() < 3 {
		t.Fatalf("backup probe failed: %s %v", ip, err)
	}
	var mismatch ipMismatch
	if _, err := checkExitSites(t.Context(), client, targets, "8.8.4.4"); !errors.As(err, &mismatch) {
		t.Fatal("wrong exit accepted")
	}
	client.Transport = mockTransport(func(*http.Request) (*http.Response, error) {
		return nil, &tls.CertificateVerificationError{Err: errors.New("invalid")}
	})
	if _, err := checkExitSites(t.Context(), client, targets, ""); !errors.Is(err, errProbeTLS) {
		t.Fatal("TLS error ignored")
	}
	for _, body := range []string{"127.0.0.1", "ip=8.8.8.8\nip=1.1.1.1", "ip=10.0.0.1", strings.Repeat(" ", 1025) + "8.8.8.8"} {
		if publicProbeIP(body) != "" {
			t.Fatal("accepted malformed/private probe")
		}
	}
}

func TestDeferredChecksRespectRouteLifetime(t *testing.T) {
	for _, code := range []int{200, 204, 403, 502} {
		client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
			if r.URL.String() != systemWebURL {
				t.Fatal("wrong target")
			}
			return mockResponse(code, "")
		})}
		if (checkWeb(t.Context(), client) == "") != (code < 300) {
			t.Fatal("wrong web warning")
		}
	}
	m := manager{location: func(ctx context.Context, ip string) (exitLocation, error) {
		<-ctx.Done()
		return exitLocation{City: "old"}, nil
	}}
	m.current = &coreProcess{done: make(chan struct{}), info: connection{IP: "8.8.8.8"}}
	m.updateLocation(t.Context(), m.current)
	if m.locating == nil {
		t.Fatal("location lookup blocked command loop")
	}
	m.cancelChecks()
	m.collectChecks()
	if m.locating != nil || m.current.info.Location != nil {
		t.Fatal("stale result reached new route")
	}
}

func TestLocationAgreementAndBoundaries(t *testing.T) {
	var calls atomic.Int32
	primary := `{"ip":"8.8.8.8","country":"US","city":"Mountain View","loc":"37.4,-122.1","timezone":"America/Los_Angeles"}`
	local := `{"success":true,"ip":"8.8.8.8","country":"美国","country_code":"US","city":"山景城","latitude":37,"longitude":-122,"timezone":{"id":"America/Los_Angeles"}}`
	client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.URL.Host == "ipinfo.io" {
			return mockResponse(200, primary)
		}
		return mockResponse(200, local)
	})}
	for _, reserved := range []string{"192.168.1.1", "100.64.0.1", "198.18.0.1", "2001:db8::1", "::ffff:127.0.0.1", "203.0.113.1", "8.8.8.8/32"} {
		if _, err := resolvePlace(t.Context(), client, reserved); err == nil {
			t.Fatal("non-public input accepted")
		}
	}
	if calls.Load() != 0 {
		t.Fatal("address disclosed")
	}
	get := func() exitLocation {
		value, err := resolvePlace(t.Context(), client, "8.8.8.8")
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	if loc := get(); loc.City != "山景城" || loc.Timezone != "America/Los_Angeles" {
		t.Fatal(loc)
	}
	primary = strings.Replace(primary, "37.4", "42.4", 1)
	if loc := get(); loc.City != "Mountain View" || loc.Country != "美国" {
		t.Fatal(loc)
	}
	primary = strings.Replace(primary, "8.8.8.8", "8.8.4.4", 1)
	if get().City != "山景城" {
		t.Fatal("wrong IP used")
	}
	for _, invalid := range []string{strings.Replace(local, "山景城", `山\u202e景城`, 1), local + strings.Repeat(" ", 16384)} {
		local = invalid
		if _, err := resolvePlace(t.Context(), client, "8.8.8.8"); err == nil {
			t.Fatal("invalid response accepted")
		}
	}
}

func TestLocationCacheDoesNotApplyExpiredTimezone(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "exit-locations.json")
	ip := "8.8.8.8"
	count := 0
	lookup := locationCache(dir, func(ctx context.Context, ip string) (exitLocation, error) {
		count++
		if count == 1 {
			return exitLocation{City: "Tokyo", Timezone: "Asia/Tokyo"}, nil
		}
		return exitLocation{}, errLocation
	})
	for range 2 {
		if loc, err := lookup(t.Context(), ip); err != nil || loc.Timezone != "Asia/Tokyo" || count != 1 {
			t.Fatal(loc, err, count)
		}
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	for _, days := range []int{10, 31} {
		cache, err := readSettingsFile[map[string]placeEntry](path)
		if err != nil || cache == nil {
			t.Fatal(err)
		}
		row := (*cache)[ip]
		row.Fetched = time.Now().Add(-time.Duration(days) * 24 * time.Hour)
		row.Attempted = row.Fetched
		(*cache)[ip] = row
		if err := writeSettingsFile(path, cache); err != nil {
			t.Fatal(err)
		}
		before := count
		for range 2 {
			loc, err := lookup(t.Context(), ip)
			if days == 10 && (err != nil || !loc.Stale || loc.Timezone != "" || loc.City != "Tokyo") {
				t.Fatal(loc, err)
			}
			if days == 31 && err == nil {
				t.Fatal("expired result returned")
			}
			if count != before+1 {
				t.Fatal("did not throttle retry")
			}
		}
	}
}

func TestMigrationKeepsManifestRelayAndQuota(t *testing.T) {
	files := map[string]string{
		"profiles.yaml": `current: A
items:
- {uid: A, type: remote, url: "http://example.test/sub", file: a.yml, selected: [{now: second}], extra: {total: 99}}
- {uid: B, type: local, file: a.yml, selected: [{now: first},{now: second}]}`,
		"profiles/a.yml":   `proxies: [{name: first, type: socks5, server: relay.example, port: 80},{name: second, type: http, server: relay.example, port: 80}]`,
		"clash-verge.yaml": "[broken",
	}
	result, err := importVerge(t.Context(), files)
	if err != nil || len(result.Subscriptions) != 2 {
		t.Fatalf("expected two subscriptions: %v", err)
	}
	a, b := result.Subscriptions[0], result.Subscriptions[1]
	if a.URL == "" || a.Relay != "second" || b.Relay != "first" || a.Usage == nil || a.Usage.Used != -1 || a.Usage.Total != 99 || b.Usage != nil {
		t.Fatal("migration lost relay or quota")
	}
}

func TestImportCurrentRestoresHTTPS(t *testing.T) {
	result, err := importCurrent(`{"proxies":[{"name":"静态IP出口","type":"http","tls":true,"server":"8.8.8.8","port":443,"password":"fixture"}]}`)
	if err != nil || result.Protocol != "https" || result.Expected != "8.8.8.8" || result.Password != "fixture" {
		t.Fatalf("active.json did not produce the expected record: %v", err)
	}
	if _, err := importCurrent(`{"proxies":[]}`); err == nil {
		t.Fatal("active.json without a static exit was accepted")
	}
}

func TestDelayCacheIsolation(t *testing.T) {
	dir := t.TempDir()
	req := request{SubscriptionID: "fixture-id", Text: "proxies: [{name: fixture-relay, type: socks5, server: relay.example, port: 1080, password: fixture-secret}]"}
	delayCache(dir, req, []nodeLatency{{Name: "fixture-relay", Delay: 102, OK: true}})
	if rows := delayCache(dir, req, nil); len(rows) != 1 || rows[0].Delay != 102 {
		t.Fatal("missing delay")
	}
	other := req
	other.SubscriptionID = "different"
	if len(delayCache(dir, other, nil)) != 0 {
		t.Fatal("results leaked across subscriptions")
	}
	req.Text = strings.Replace(req.Text, "fixture-secret", "another-secret", 1)
	if len(delayCache(dir, req, nil)) != 0 {
		t.Fatal("stale delay for changed credentials")
	}
	files, _ := filepath.Glob(filepath.Join(dir, "node-delays", "*.json"))
	if len(files) != 1 {
		t.Fatal("missing delay cache")
	}
	data, err := os.ReadFile(files[0])
	if err != nil || strings.Contains(string(data), "fixture") || strings.Contains(string(data), "relay.example") {
		t.Fatal("sensitive node data cached")
	}
}

func TestValidationCacheKeyAndFailures(t *testing.T) {
	dir := t.TempDir()
	core := filepath.Join(dir, "core")
	m := manager{cache: dir, core: core}
	if err := os.WriteFile(core, []byte("mock"), 0600); err != nil {
		t.Fatal(err)
	}
	first := m.validationKey([]byte("configuration"))
	if first == "" || first == m.validationKey([]byte("changed")) {
		t.Fatal("configuration not bound to cache")
	}
	if err := os.WriteFile(core, []byte("new"), 0600); err != nil {
		t.Fatal(err)
	}
	if first == m.validationKey([]byte("configuration")) {
		t.Fatal("cache reused after core replacement")
	}
	err := m.validateSubscription(t.Context(), "proxies: [{name: test, type: socks5, server: relay.example, port: 1080}]")
	if err == nil {
		t.Fatal("invalid core unexpectedly ran")
	}
	if _, err := os.Stat(filepath.Join(dir, "subscription-validation-v1.json")); !os.IsNotExist(err) {
		t.Fatal("failed validation cached")
	}
}

func TestRejectMixedTunnelDNS(t *testing.T) {
	fake := tunNetwork.Addr().Next().Next()
	if !allTunnelAddresses([]netip.Addr{fake}) || allTunnelAddresses(nil) || allTunnelAddresses([]netip.Addr{fake, netip.MustParseAddr("8.8.8.8")}) {
		t.Fatal("system DNS requires exclusively fake-IP results")
	}
	if publicProbeIP(fake.String()) != "" {
		t.Fatal("accepted virtual address as public exit")
	}
}

func TestDeferredChecksOverlapAndReportBothWarnings(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	webStarted := make(chan struct{})
	proxyStarted := make(chan struct{})
	client := &http.Client{Transport: mockTransport(func(*http.Request) (*http.Response, error) {
		close(webStarted)
		select {
		case <-proxyStarted:
			return mockResponse(403, "")
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})}
	result := deferredChecks(ctx, "8.8.4.4", func(ctx context.Context) (string, error) {
		close(proxyStarted)
		select {
		case <-webStarted:
			return "8.8.8.8", nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}, client)
	if !strings.Contains(result, "不一致") || !strings.Contains(result, "403") || ctx.Err() != nil {
		t.Fatalf("wrong deferred result: %s", result)
	}
}
