package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mockSystemRoute() request {
	return request{System: true, Text: "proxies: [{name: sample, type: socks5, server: relay.example, port: 1080}]", Relay: "sample",
		Exit: &exit{Server: "exit.example", Port: 1080, Expected: "8.8.4.4"}, Bypass: "*.example.cn"}
}

func TestSystemConfigUsesOnlyTemporaryTunnelAndRestrictsTraffic(t *testing.T) {
	route := mockSystemRoute()
	if runtime.GOOS == "darwin" {
		route.Apps = []string{"/Applications/Fixture.app"}
	}
	config, err := systemConfig(route, "WorkNookFixture", "api.ipify.org")
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		Port        int
		Controller  string `json:"external-controller"`
		AllowLAN    bool   `json:"allow-lan"`
		FindProcess string `json:"find-process-mode"`
		Tun         map[string]any
		DNS         map[string]any
		Rules       []string
	}
	if json.Unmarshal(config, &parsed) != nil || parsed.Port != 0 || parsed.AllowLAN || parsed.Controller != "" || parsed.FindProcess != "strict" {
		t.Fatal("system mode created a separate listener or omitted process matching")
	}
	if parsed.Tun["auto-route"] != true || parsed.Tun["strict-route"] != true || parsed.DNS["fake-ip-range"] != tunRange || parsed.DNS["enable"] != true {
		t.Fatalf("incomplete TUN or DNS configuration: %+v", parsed)
	}
	if strings.Contains(strings.Join(parsed.Rules, "|"), "WorkNookStaticExit") || (runtime.GOOS == "darwin" && parsed.DNS["respect-rules"] != true) {
		t.Fatal("TUN checks must follow the same policy as ordinary applications")
	}
	if strings.Join(parsed.Rules[len(parsed.Rules)-3:], "|") != "NETWORK,UDP,REJECT|IP-CIDR6,::/0,REJECT,no-resolve|MATCH,"+exitName {
		t.Fatal("probe and fallback rules are not isolated")
	}
	for platform, path := range map[string]string{"darwin": "/Applications/Example (Work).app", "windows": `C:\Program Files\Example (Work)\example.exe`} {
		rules, err := applicationRules([]string{path, path}, platform)
		if err != nil || len(rules) != 1 || !strings.HasSuffix(rules[0], ",DIRECT") || !strings.Contains(rules[0], `\(`) {
			t.Fatalf("invalid %s application bypass: %v", platform, rules)
		}
		if _, err := applicationRules([]string{path + ",REJECT"}, platform); err == nil {
			t.Fatal("raw rule separator was accepted in application path")
		}
	}
	route.Text = "proxies: [{name: sample, type: trojan, server: relay.example, port: 443, ca: /etc/example, password: example}]"
	if _, err := systemConfig(route, "WorkNookFixture", "api.ipify.org"); err != nil { // the base parser removes ca rather than forwarding it
		t.Fatal(err)
	}
	route.Text = "proxies: [{name: sample, type: trojan, server: relay.example, port: 443, private-key: /etc/example, password: example}]"
	if _, err := systemConfig(route, "WorkNookFixture", "api.ipify.org"); err == nil {
		t.Fatal("system worker accepted a privileged file option")
	}
}

func TestWhitelistNormalizationAndPriority(t *testing.T) {
	req := mockSystemRoute()
	req.Bypass = "*.Example.com\nEXAMPLE.COM.\n203.0.113.9/24\n203.0.113.0/24\n2001:db8::1/128\n2001:db8::1\napi*.example.org"
	req.Apps = []string{"/Applications/C++ (beta).app/", "/Applications/C++ (beta).app"}
	normalized, err := normalizedBypass(req, "darwin")
	if err != nil || normalized["bypass"] != "example.com\n203.0.113.0/24\n2001:db8::1\napi*.example.org" || len(normalized["apps"].([]string)) != 1 {
		t.Fatalf("whitelist did not normalize: %+v, %v", normalized, err)
	}
	apps, err := applicationRules(req.Apps, "darwin")
	if err != nil || len(apps) != 1 || apps[0] != `PROCESS-PATH-REGEX,^/Applications/C\+\+ \(beta\)\.app/,DIRECT` {
		t.Fatalf("incorrect app bundle rule: %v, %v", apps, err)
	}
	pattern := regexp.MustCompile(strings.TrimSuffix(strings.TrimPrefix(apps[0], "PROCESS-PATH-REGEX,"), ",DIRECT"))
	if !pattern.MatchString("/Applications/C++ (beta).app/Contents/Frameworks/Helper") ||
		!pattern.MatchString("/Applications/C++ (beta).app/Helper") ||
		pattern.MatchString("/Applications/C++ (beta).app.backup/Helper") {
		t.Fatal("app rule does not match the exact bundle and its descendants")
	}
	for _, invalid := range []string{"/Applications/a,b.app", "/Applications/../x.app", "/Applications//x.app", "/Applications/\tx.app"} {
		if _, err := applicationRules([]string{invalid}, "darwin"); err == nil {
			t.Errorf("accepted invalid app path %q", invalid)
		}
	}
	large := request{Apps: []string{"/Applications/Fixture.app"}}
	for i := 0; i < whitelistLimit; i++ {
		large.Bypass += "host" + strconv.Itoa(i) + ".example.org\n"
	}
	if _, err := normalizedBypass(large, "darwin"); err == nil {
		t.Fatal("accepted more than 500 combined whitelist entries")
	}
	if runtime.GOOS != "darwin" {
		return
	}
	for _, mode := range []request{req, {System: true, Text: req.Text, Relay: req.Relay, ChinaDirect: true, Bypass: req.Bypass, Apps: req.Apps}, {System: true, Text: req.Text, Relay: req.Relay, Exit: req.Exit, ChinaDirect: true, Bypass: req.Bypass, Apps: req.Apps}} {
		config, err := systemConfig(mode, "utun", "api.ipify.org")
		var parsed struct {
			Rules       []string
			DNS         map[string]any
			FindProcess string `json:"find-process-mode"`
		}
		if err != nil || json.Unmarshal(config, &parsed) != nil {
			t.Fatalf("failed to generate whitelist configuration: %v", err)
		}
		expected := []string{"DOMAIN-SUFFIX,example.com,DIRECT", "IP-CIDR,203.0.113.0/24,DIRECT,no-resolve",
			"IP-CIDR6,2001:db8::1/128,DIRECT,no-resolve", "DOMAIN-WILDCARD,api*.example.org,DIRECT", apps[0]}
		if parsed.FindProcess != "strict" || strings.Join(parsed.Rules[11:16], "|") != strings.Join(expected, "|") {
			t.Fatalf("whitelist must follow LAN and precede public forwarding: %v", parsed.Rules)
		}
		policy := parsed.DNS["nameserver-policy"].(map[string]any)
		if policy["+.example.com"].([]any)[0] != directResolver || policy["api*.example.org"] != nil || (policy["geosite:cn"] != nil) != mode.ChinaDirect {
			t.Fatalf("unexpected DNS policy: %v", policy)
		}
	}
	req.Apps = nil
	config, err := systemConfig(req, "utun", "api.ipify.org")
	if err != nil || !strings.Contains(string(config), `"find-process-mode":"off"`) {
		t.Fatal("process lookup must be disabled after removing the final app")
	}
}

func TestSystemWorkerClosesTunnelOnDisconnectAndLostHost(t *testing.T) {
	for _, disconnect := range []bool{true, false} {
		server, client := net.Pipe()
		var started, stopped atomic.Int32
		finished := make(chan error, 1)
		go func() {
			finished <- serveTunnel(context.Background(), server, func(config []byte) error {
				if strings.Contains(string(config), "invalid.example") {
					return io.ErrUnexpectedEOF
				}
				return nil
			}, func([]byte, string) (*coreProcess, error) {
				started.Add(1)
				return &coreProcess{done: make(chan struct{})}, nil
			}, func(current *coreProcess, _ string) error {
				if current != nil && current.running() {
					close(current.done)
					stopped.Add(1)
				}
				return nil
			}, nil)
			_ = server.Close()
		}()
		connection := tunnelClient{client, tunnelScanner(client)}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		route := mockSystemRoute()
		if reply, err := connection.send(ctx, tunnelCommand{Action: "start", Route: route}); err != nil || !reply.Running {
			t.Fatalf("mock tunnel did not start: %+v %v", reply, err)
		}
		invalid := route
		invalid.Bypass = "injection,REJECT"
		if _, err := connection.send(ctx, tunnelCommand{Action: "start", Route: invalid}); err == nil || stopped.Load() != 0 {
			t.Fatal("invalid replacement changed the live tunnel")
		}
		invalid = mockSystemRoute()
		invalid.Exit.Server = "invalid.example"
		if reply, err := connection.send(ctx, tunnelCommand{Action: "start", Route: invalid}); err == nil || !reply.Running || stopped.Load() != 0 {
			t.Fatal("rejected preflight changed the live tunnel")
		}
		if disconnect {
			if _, err := connection.send(ctx, tunnelCommand{Action: "stop"}); err != nil || stopped.Load() != 1 {
				t.Fatalf("disconnect did not restore mock network: %v", err)
			}
		}
		connection.close()
		select {
		case err := <-finished:
			if err != nil || started.Load() != 1 || stopped.Load() != 1 {
				t.Fatalf("worker failed to clean up after host close: %v", err)
			}
		case <-ctx.Done():
			t.Fatal("worker stayed active after closing the host connection")
		}
		cancel()
	}
}

func TestApprovedMihomoParsesTUNConfigWithoutStartingNetwork(t *testing.T) {
	core := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if core == "" {
		t.Skip("set WORKNOOK_TEST_MIHOMO to validate real Mihomo config")
	}
	if err := approvedCore(core, io.Discard); err != nil {
		t.Fatal(err)
	}
	route := mockSystemRoute()
	route.Bypass += "\n203.0.113.9/24\n2001:db8::1\napi*.example.org"
	if runtime.GOOS == "darwin" {
		route.Apps = []string{"/Applications/C++ (beta).app"}
	}
	dir := t.TempDir()
	if _, err := os.Stat(filepath.Join(filepath.Dir(core), "geodata")); err == nil {
		if err := prepareGeoData(core, dir); err != nil {
			t.Fatal(err)
		}
		route.ChinaDirect = true
	}
	config, err := systemConfig(route, "utun", "api.ipify.org")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(core, "-t", "-d", dir, "-f", "-")
	cmd.Stdin = strings.NewReader(string(config))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Mihomo rejected the TUN config: %v %s", err, output)
	}
}

func TestTunnelWorkerTLSUsesOnlyItsEphemeralCertificate(t *testing.T) {
	certificate, err := tunnelCertificate()
	if err != nil {
		t.Fatal(err)
	}
	listener, err := tls.Listen("tcp4", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS13})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		if conn, err := listener.Accept(); err == nil {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
			_ = json.NewEncoder(conn).Encode(tunnelReply{Token: "fixture"})
		}
	}()
	cert, err := x509.ParseCertificate(certificate.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(cert)
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 2 * time.Second}, "tcp4", listener.Addr().String(), &tls.Config{RootCAs: roots, ServerName: "127.0.0.1", MinVersion: tls.VersionTLS13})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	var hello tunnelReply
	if err := readTunnelLine(tunnelScanner(conn), &hello); err != nil || hello.Token != "fixture" {
		t.Fatalf("worker handshake failed: %v", err)
	}
}

func TestTunnelHotReloadAndLiveDelays(t *testing.T) {
	parent := ""
	if runtime.GOOS == "darwin" {
		parent = "/tmp"
	}
	dir, err := os.MkdirTemp(parent, "worknook-tunnel-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	listener, err := net.Listen("unix", filepath.Join(dir, "api.sock"))
	if err != nil {
		t.Fatal(err)
	}
	var starts, reloads, closes atomic.Int32
	var refuseClose atomic.Bool
	var firstDevice atomic.Value
	api := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "PUT /configs":
			var payload struct{ Payload string }
			if json.NewDecoder(r.Body).Decode(&payload) != nil || !strings.Contains(payload.Payload, "mixed-port") {
				t.Error("missing session configuration")
			}
			var config struct{ Tun struct{ Device string } }
			if json.Unmarshal([]byte(payload.Payload), &config) != nil || config.Tun.Device != firstDevice.Load() {
				t.Error("hot reload changed the TUN device")
			}
			reloads.Add(1)
			if strings.Contains(payload.Payload, "rejected.example") {
				w.WriteHeader(400)
				return
			}
			w.WriteHeader(204)
		case "DELETE /connections":
			closes.Add(1)
			if refuseClose.Swap(false) {
				w.WriteHeader(500)
				return
			}
			w.WriteHeader(204)
		case "GET /proxies/WorkNook-Relay/delay":
			if r.URL.Query().Get("url") != delayTarget {
				t.Error("unexpected probe target")
			}
			io.WriteString(w, `{"delay":67}`)
		default:
			t.Error("unexpected controller request")
			w.WriteHeader(404)
		}
	})}
	go api.Serve(listener)
	defer api.Close()
	server, client := net.Pipe()
	worker := tunnelClient{client, tunnelScanner(client)}
	defer worker.close()
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		defer server.Close()
		finished <- serveTunnel(ctx, server, func([]byte) error { return nil }, func(config []byte, _ string) (*coreProcess, error) {
			starts.Add(1)
			control, err := newCoreControl(dir, config, &proxyEndpoint{Port: 12345, Username: "local", Password: "fixture"})
			return &coreProcess{control: control, done: make(chan struct{})}, err
		}, func(p *coreProcess, _ string) error {
			if p != nil && p.running() {
				close(p.done)
			}
			return nil
		}, nil)
	}()
	route := mockSystemRoute()
	apply := func() (tunnelReply, error) { return worker.send(ctx, tunnelCommand{Action: "start", Route: route}) }
	initial, err := apply()
	if err != nil {
		t.Fatal(err)
	}
	firstDevice.Store(initial.Device)
	route.Bypass = "local.example"
	if _, err := apply(); err != nil {
		t.Fatal(err)
	}
	route.Bypass = "changed.example"
	refuseClose.Store(true)
	if _, err := apply(); err == nil {
		t.Fatal("whitelist switch succeeded with stale connections")
	}
	route.Bypass = "local.example"
	route.Exit.Server = "rejected.example"
	if _, err := apply(); err == nil {
		t.Fatal("invalid hot reload succeeded")
	}
	if starts.Load() != 1 || reloads.Load() != 5 || closes.Load() != 3 {
		t.Fatalf("unexpected core starts/reloads/connection resets: %d %d %d", starts.Load(), reloads.Load(), closes.Load())
	}
	m := manager{tunnel: &worker, current: &coreProcess{source: route.Text, done: make(chan struct{})}}
	delays, err := m.measureNow(ctx, request{Text: route.Text})
	if err != nil {
		t.Fatal(err)
	}
	if len(delays) != 1 || delays[0].Delay != 67 {
		t.Fatalf("wrong active latency: %+v", delays)
	}
	worker.close()
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
}

func TestTunnelServiceRestoresTimezoneOnDisableAndHostLoss(t *testing.T) {
	server, client := net.Pipe()
	worker := tunnelClient{client, tunnelScanner(client)}
	defer worker.close()
	currentZone := "UTC"
	session := timezoneSession{path: filepath.Join(t.TempDir(), "zone.json"), os: zoneSystem{
		read:    func(context.Context) (string, error) { return currentZone, nil },
		set:     func(_ context.Context, zone string) error { currentZone = zone; return nil },
		convert: func(zone string) (string, error) { return zone, nil },
	}}
	finished := make(chan error, 1)
	go func() {
		defer server.Close()
		finished <- serveTunnel(t.Context(), server, func([]byte) error { return nil }, func([]byte, string) (*coreProcess, error) {
			return &coreProcess{done: make(chan struct{})}, nil
		}, func(p *coreProcess, _ string) error {
			if p != nil && p.running() {
				close(p.done)
			}
			return nil
		}, &session)
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if _, err := worker.send(ctx, tunnelCommand{Action: "start", Route: mockSystemRoute()}); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"timezone", "restoreTimezone", "timezone"} {
		if _, err := worker.send(ctx, tunnelCommand{Action: action, Route: request{Text: "America/New_York"}}); err != nil {
			t.Fatal(err)
		}
	}
	worker.close()
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
	if currentZone != "UTC" {
		t.Fatal("service host loss did not restore time zone")
	}
	if _, err := os.Stat(session.path); !os.IsNotExist(err) {
		t.Fatal("restoration journal was not cleared")
	}
}
