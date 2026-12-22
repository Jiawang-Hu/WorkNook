package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestImportsAndGeneratedRoute(t *testing.T) {
	source := `proxies:
- {name: sample, type: socks5, server: relay.example, port: '1080', dialer-proxy: other, skip-cert-verify: true}
external-controller: 0.0.0.0:9090
proxy-groups: [{name: other, type: select, proxies: [DIRECT]}]
rules: [MATCH,DIRECT]
`
	sub, err := readSubscription(context.Background(), request{Text: source})
	if err != nil || len(sub.Nodes) != 1 || strings.Contains(sub.Text, "external-controller") || strings.Contains(sub.Text, "dialer-proxy") || strings.Contains(sub.Text, "skip-cert-verify") {
		t.Fatalf("unsafe or invalid subscription import: %v", err)
	}
	rows, err := readCSV("\ufeffip:port,username,password,remark,expired\r\n[2001:db8::1]:8000,user,\"a,b\",Sample,2030-02-12\r\n")
	if err != nil || len(rows) != 1 || rows[0].Server != "2001:db8::1" || rows[0].Password != "a,b" {
		t.Fatalf("CSV parser did not preserve fields: %v", err)
	}
	cfg, err := makeConfig(request{Text: sub.Text, Relay: "sample", Exit: &rows[0], ChinaDirect: true, Bypass: "*.example.test\n192.0.2.0/24"}, &proxyEndpoint{Port: 1234}, "probe.example")
	if err != nil {
		t.Fatal(err)
	}
	var conf struct {
		Proxies []map[string]any `json:"proxies"`
		Rules   []string         `json:"rules"`
	}
	if err := json.Unmarshal(cfg, &conf); err != nil {
		t.Fatal(err)
	}
	if len(conf.Proxies) != 2 || conf.Proxies[1]["dialer-proxy"] != relayName || conf.Rules[0] != "DOMAIN,probe.example,"+exitName || conf.Rules[len(conf.Rules)-1] != "MATCH,"+exitName {
		t.Fatal("wrong proxy chain or rule priority")
	}
	if _, err := bypassRules("example.test,MATCH,DIRECT"); err == nil {
		t.Fatal("accepted a rule in a bypass field")
	}
	if _, err := readCSV("ip:port,username,password\nexample.test:1080,,\nsecond.test:0,,\n"); err == nil {
		t.Fatal("accepted incomplete CSV import")
	}
}

func TestDelayConfigIsolatesRelayDNS(t *testing.T) {
	config, err := delayConfig(nil, "127.0.0.1:12345", "fixture", "en7")
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		Device string `json:"interface-name"`
		DNS    struct {
			Enable    bool
			Mode      string   `json:"enhanced-mode"`
			Resolvers []string `json:"proxy-server-nameserver"`
		}
		Tun struct{ Enable bool }
	}
	if err := json.Unmarshal(config, &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.Device != "en7" || parsed.Tun.Enable || !parsed.DNS.Enable || parsed.DNS.Mode != "redir-host" ||
		len(parsed.DNS.Resolvers) != 1 || parsed.DNS.Resolvers[0] != "https://223.5.5.5/dns-query#DIRECT" {
		t.Fatalf("unexpected relay probe settings: %+v", parsed)
	}
}

func TestLatencyUsesSubscriptionTLSOptionsPerNode(t *testing.T) {
	core := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if core == "" {
		t.Skip("set WORKNOOK_TEST_MIHOMO to test the real core")
	}
	// Only the explicitly configured relay should accept this self-signed proxy.
	proxy := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect || r.Host != "probe.invalid:80" {
			http.Error(w, "unexpected destination", http.StatusBadRequest)
			return
		}
		conn, stream, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(3 * time.Second))
		io.WriteString(conn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		for {
			if _, err := http.ReadRequest(stream.Reader); err != nil {
				return
			}
			io.WriteString(conn, "HTTP/1.1 204 No Content\r\n\r\n")
		}
	}))
	defer proxy.Close()
	port := proxy.Listener.Addr().(*net.TCPAddr).Port
	source := fmt.Sprintf(`proxies:
- {name: custom, type: http, tls: true, server: 127.0.0.1, port: %[1]d, skip-cert-verify: true}
- {name: strict, type: http, tls: true, server: 127.0.0.1, port: %[1]d}`, port)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sub, err := readSubscription(ctx, request{Text: source})
	if err != nil {
		t.Fatal(err)
	}
	m := manager{core: core}
	rows, err := m.measureNodes(ctx, request{Text: sub.Text}, "http://probe.invalid/generate_204")
	if err != nil || len(rows) != 2 || !rows[0].OK || rows[1].OK {
		t.Fatalf("unexpected proxy TLS results: %+v, %v", rows, err)
	}
}

func TestMihomoConnectionAndRollback(t *testing.T) {
	core := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if core == "" {
		t.Skip("set WORKNOOK_TEST_MIHOMO to an absolute path to test the real core")
	}
	fixture := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "8.8.4.4")
	}))
	defer fixture.Close()
	transport := http.DefaultTransport
	http.DefaultTransport = fixture.Client().Transport
	defer func() { http.DefaultTransport = transport }()
	probe, _ := url.Parse(fixture.URL)
	tlsTarget := probe.Host
	probe.Host = net.JoinHostPort("example.com", probe.Port())
	out := socksFixture(t, probe.Host, tlsTarget)
	relay := socksFixture(t, out.address, out.address)
	_, port, _ := net.SplitHostPort(out.address)
	portNumber, _ := strconv.Atoi(port)
	profile := exit{Server: "127.0.0.1", Port: portNumber, Expected: "8.8.4.4"}
	_, relayPort, _ := net.SplitHostPort(relay.address)
	subscription := "proxies: [{name: sample, type: socks5, server: 127.0.0.1, port: " + relayPort + "}]"
	manager := manager{core: core, cache: t.TempDir(), probeURL: probe.String()}
	defer manager.stop()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	req := request{Text: subscription, Relay: "sample", Exit: &profile}
	status, err := manager.connect(ctx, req)
	if err != nil || status.IP != "8.8.4.4" || relay.hits.Load() == 0 || out.hits.Load() == 0 {
		t.Fatalf("could not verify chain through both SOCKS5 servers: IP %s, relay %d, exit %d, error %v", status.IP, relay.hits.Load(), out.hits.Load(), err)
	}
	local := net.JoinHostPort("127.0.0.1", strconv.Itoa(status.Proxy.Port))
	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: http.ProxyURL(&url.URL{Scheme: "http", Host: local})}}
	if resp, err := client.Get("http://test.invalid/"); err != nil || resp.StatusCode != http.StatusProxyAuthRequired {
		t.Fatalf("the loopback listener accepted a request without authentication: %v", err)
	} else {
		_ = resp.Body.Close()
	}
	badProfile := profile
	badProfile.Expected = "1.1.1.1"
	req.Exit = &badProfile
	if _, err = manager.connect(ctx, req); err == nil || !strings.Contains(err.Error(), "不符") {
		t.Fatalf("expected IP mismatch: %v", err)
	}
	if previous := manager.status(); previous.IP != status.IP || previous.Proxy.Port != status.Proxy.Port {
		t.Fatal("failed switch discarded the working connection")
	}
	if check, err := manager.verify(ctx); err != nil || check.IP != status.IP {
		t.Fatalf("previous connection failed after rollback: %v", err)
	}
	latencyTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer latencyTarget.Close()
	latencyURL, _ := url.Parse(latencyTarget.URL)
	latencyAddress := latencyURL.Host
	latencyURL.Host = net.JoinHostPort("example.com", latencyURL.Port())
	node := socksFixture(t, latencyURL.Host, latencyAddress)
	_, nodePort, _ := net.SplitHostPort(node.address)
	latencyRequest := request{Text: "proxies: [{name: 模拟/节点, type: socks5, server: 127.0.0.1, port: " + nodePort + "}]"}
	measurements, err := manager.measureNodes(ctx, latencyRequest, latencyURL.String())
	if err != nil || len(measurements) != 1 || measurements[0].Name != "模拟/节点" || !measurements[0].OK || node.hits.Load() == 0 {
		t.Fatalf("relay speed test did not reach the fixture: %+v, %v", measurements, err)
	}
	if runtime.GOOS == "darwin" {
		// A reload must keep the original process and endpoint. Only the new
		// relay accepts the delay target, the active one accepts only the exit.
		oldPID := manager.current.cmd.Process.Pid
		standby := socksFixture(t, "cp.cloudflare.com:80", latencyAddress)
		_, standbyPort, _ := net.SplitHostPort(standby.address)
		req.Text = strings.TrimSuffix(subscription, "]") + ", {name: spare, type: socks5, server: 127.0.0.1, port: " + standbyPort + "}]"
		req.Exit = &profile
		req.Bypass = "example.local"
		switched, err := manager.connect(ctx, req)
		if err != nil || switched.Proxy.Port != status.Proxy.Port || manager.current.cmd.Process.Pid != oldPID {
			t.Fatalf("hot reload did not preserve the core and port: %v", err)
		}
		if _, err := manager.beginLatency(ctx, request{Text: subscription}); err == nil {
			t.Fatal("accepted stale subscription")
		}
		if _, err := manager.beginLatency(ctx, request{Text: req.Text}); err != nil {
			t.Fatal(err)
		}
		select {
		case <-manager.latency.done:
		case <-ctx.Done():
			t.Fatal("active probe timed out")
		}
		result, err := manager.latencyResult()
		if err != nil {
			t.Fatal(err)
		}
		rows := result.(map[string]any)["rows"].([]nodeLatency)
		if len(rows) != 2 || rows[0].OK || !rows[1].OK || standby.hits.Load() == 0 {
			t.Fatalf("wrong active core relay measurements: %+v", rows)
		}
		candidate := request{
			Action: "startSelectionLatency",
			Text:   "proxies: [{name: candidate, type: socks5, server: 127.0.0.1, port: " + standbyPort + "}]",
		}
		active := manager.current
		if _, err := manager.handle(ctx, candidate); err != nil {
			t.Fatal(err)
		}
		defer manager.stopLatency()
		select {
		case <-manager.latency.done:
		case <-ctx.Done():
			t.Fatal("candidate probe timed out")
		}
		result, err = manager.latencyResult()
		if err != nil {
			t.Fatal(err)
		}
		rows = result.(map[string]any)["rows"].([]nodeLatency)
		if len(rows) != 1 || rows[0].Name != "candidate" || !rows[0].OK {
			t.Fatalf("unexpected candidate measurements: %+v", rows)
		}
		if manager.current != active || !active.running() {
			t.Fatal("candidate measurement changed the live route")
		}
	}
	unreachable := request{Text: "proxies: [{name: offline, type: socks5, server: 127.0.0.1, port: 1}]"}
	failed, err := manager.measureNodes(ctx, unreachable, latencyURL.String())
	if err != nil || len(failed) != 1 || failed[0].OK || failed[0].Name != "offline" {
		t.Fatalf("all-failed batch lost node status: %+v, %v", failed, err)
	}
	if manager.status().Proxy.Port != status.Proxy.Port {
		t.Fatal("node speed test changed the live connection")
	}
	manager.current.info.Expected = "1.1.1.1"
	if _, err := manager.verify(ctx); err == nil || manager.status().State != "failed" {
		t.Fatal("a verified connection stayed active after its IP stopped matching")
	}
	manager.stop()
	if manager.status().State != "disconnected" {
		t.Fatal("connection did not stop")
	}
	if conn, err := net.DialTimeout("tcp", local, time.Second); err == nil {
		conn.Close()
		t.Fatal("loopback listener was left open after disconnect")
	}
}

type mockSOCKS struct {
	address string
	hits    atomic.Int64
}

func socksFixture(t *testing.T, match, target string) *mockSOCKS {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	fixture := &mockSOCKS{address: listener.Addr().String()}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go fixture.forward(conn, match, target)
		}
	}()
	return fixture
}

func (fixture *mockSOCKS) forward(conn net.Conn, match, target string) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	greeting := make([]byte, 2)
	if _, err := io.ReadFull(conn, greeting); err != nil || greeting[0] != 5 {
		return
	}
	if _, err := io.CopyN(io.Discard, conn, int64(greeting[1])); err != nil {
		return
	}
	if _, err := conn.Write([]byte{5, 0}); err != nil {
		return
	}
	header := make([]byte, 4)
	if _, err := io.ReadFull(conn, header); err != nil || header[1] != 1 {
		return
	}
	var host string
	var length int
	switch header[3] {
	case 1:
		length = 4
	case 3:
		var size [1]byte
		if _, err := io.ReadFull(conn, size[:]); err != nil {
			return
		}
		length = int(size[0])
	case 4:
		length = 16
	default:
		return
	}
	address := make([]byte, length+2)
	if _, err := io.ReadFull(conn, address); err != nil {
		return
	}
	if header[3] == 3 {
		host = string(address[:length])
	} else {
		host = net.IP(address[:length]).String()
	}
	requested := net.JoinHostPort(host, strconv.Itoa(int(binary.BigEndian.Uint16(address[length:]))))
	if requested != match {
		return
	}
	upstream, err := net.DialTimeout("tcp", target, time.Second)
	if err != nil {
		return
	}
	defer upstream.Close()
	fixture.hits.Add(1)
	if _, err := conn.Write([]byte{5, 0, 0, 1, 127, 0, 0, 1, 0, 0}); err != nil {
		return
	}
	go func() { _, _ = io.Copy(upstream, conn); _ = upstream.(*net.TCPConn).CloseWrite() }()
	_, _ = io.Copy(conn, upstream)
}

func TestProviderCSVAndProtocols(t *testing.T) {
	rows, err := readCSV("\ufeffip:port,username,password,remark,expired\r\n2001:db8::1:443,user,\"a,b\",Example,2035-02-12 22:10:15\r\nexit.example:80,,,local,unknown")
	if err != nil || len(rows) != 2 || rows[0].Server != "2001:db8::1" || rows[0].Password != "a,b" || rows[0].Expires != "2035-02-12" || rows[1].Expires != "" || rows[0].Protocol != "socks5" {
		t.Fatalf("provider CSV conversion failed: %v", err)
	}
	for _, protocol := range []string{"socks5", "http", "https"} {
		profile := exit{Server: "203.0.113.8", Port: 443, Protocol: protocol}
		if err := profile.validate(); err != nil || profile.Expected != "" {
			t.Fatal("manual profiles must allow an empty expected IP")
		}
		config, err := systemConfig(request{Exit: &profile}, "utun", "api.ipify.org")
		var parsed struct {
			Proxies []struct {
				Type string
				TLS  bool
			}
		}
		if err != nil || json.Unmarshal(config, &parsed) != nil || len(parsed.Proxies) != 1 {
			t.Fatalf("invalid %s config", protocol)
		}
		proxy := parsed.Proxies[0]
		if (proxy.Type == "http") != (protocol != "socks5") || proxy.TLS != (protocol == "https") {
			t.Errorf("incorrect %s proxy: %+v", protocol, proxy)
		}
	}
}

func TestDirectDNSAndNodeSelection(t *testing.T) {
	for _, bad := range []string{"0.0.0.0/0", "::/0", "*.com", "example.*", "localhost"} {
		if _, err := bypassRules(bad); err == nil {
			t.Errorf("overbroad bypass %s", bad)
		}
	}
	req := mockSystemRoute()
	req.Bypass = "*.example.cn\nnews*.example.org"
	config, err := systemConfig(req, "utun", "api.ipify.org")
	if err != nil || !strings.Contains(string(config), `"+.example.cn":["https://223.5.5.5/dns-query#DIRECT"]`) || strings.Contains(string(config), `"news*.example.org":`) {
		t.Fatalf("invalid whitelist DNS policy: %v", err)
	}
	sub, err := readSubscription(context.Background(), request{Text: `proxies:
- {name: 剩余流量, type: socks5, server: relay.example, port: 80}
- {name: '2 GB / 7 GB', type: socks5, server: relay.example, port: 80}
- {name: 香港 10G 专线, type: socks5, server: relay.example, port: 80}`})
	if err != nil || len(sub.Nodes) != 1 || sub.Nodes[0].Name != "香港 10G 专线" {
		t.Fatalf("info rows appeared in node picker: %v", err)
	}
}

func TestLatencyCanBePreempted(t *testing.T) {
	m := manager{core: os.Getenv("WORKNOOK_TEST_MIHOMO")}
	req := request{Text: "proxies: [{name: test, type: socks5, server: 127.0.0.1, port: 1}]"}
	m.startLatency(req)
	job := m.latency
	if _, err := m.handle(context.Background(), request{Action: "disconnect"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-job.done:
	default:
		t.Error("disconnect left a test running")
	}
	if _, err := m.latencyResult(); err == nil {
		t.Fatal("stale latency result returned")
	}
}
