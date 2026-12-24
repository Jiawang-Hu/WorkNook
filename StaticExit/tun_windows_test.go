package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestWindowsPreparedActivation(t *testing.T) {
	dir := t.TempDir()
	listener, err := net.Listen("unix", filepath.Join(dir, "api.sock"))
	if err != nil {
		t.Fatal(err)
	}
	var enabled, closed atomic.Bool
	api := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "PATCH /configs":
			var body struct{ Tun struct{ Enable bool } }
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("bad patch")
			}
			enabled.Store(body.Tun.Enable)
			w.WriteHeader(204)
		case "DELETE /connections":
			if enabled.Load() {
				t.Error("closing streams before TUN stopped")
			}
			closed.Store(true)
			w.WriteHeader(204)
		case "GET /configs":
			fmt.Fprintf(w, `{"tun":{"enable":%t}}`, enabled.Load())
		default:
			t.Error("unexpected controller operation", r.Method, r.URL.Path)
			w.WriteHeader(400)
		}
	})}
	go api.Serve(listener)
	defer api.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	server, client := net.Pipe()
	worker := tunnelClient{&serviceSession{Conn: client}, tunnelScanner(client)}
	defer worker.close()
	done := make(chan error, 1)
	var validations atomic.Int32
	go func() {
		defer server.Close()
		done <- serveTunnel(ctx, server, func(config []byte) error {
			validations.Add(1)
			if strings.Contains(string(config), "changed-password") {
				return fmt.Errorf("fixture rejection")
			}
			return nil
		}, func(config []byte, device string) (*coreProcess, error) {
			if device != "" || !strings.Contains(string(config), `"stack":"gvisor"`) {
				t.Error("wrong standby configuration")
			}
			control, err := newCoreControl(dir, config, nil)
			return &coreProcess{control: control, done: make(chan struct{})}, err
		}, func(*coreProcess, string) error { return nil }, nil)
	}()
	route := mockSystemRoute()
	prepare := func() error { _, err := worker.send(ctx, tunnelCommand{Action: "prepare", Route: route}); return err }
	activate := func() (tunnelReply, error) { return worker.send(ctx, tunnelCommand{Action: "activate"}) }
	if _, err := activate(); err == nil {
		t.Fatal("activated without preparation")
	}
	if err := prepare(); err != nil {
		t.Fatal(err)
	}
	revoked := worker.session().ticket
	route.Exit.Password = "changed-password"
	if err := prepare(); err == nil {
		t.Fatal("reused a stale route")
	}
	if _, err := activate(); err == nil || enabled.Load() {
		t.Fatal("activated after failed preparation")
	}
	route.Exit.Password = ""
	route.Action = "connect"
	if err := prepare(); err != nil {
		t.Fatal(err)
	}
	ticket := worker.session().ticket
	if ticket == "" || ticket == revoked || worker.session().prepared != routeFingerprint(route) {
		t.Fatal("ticket missing or bound to a different route")
	}
	if _, err := worker.send(ctx, tunnelCommand{Action: "status"}); err != nil {
		t.Fatal(err)
	}
	if _, err := worker.send(ctx, tunnelCommand{Action: "activate", Ticket: revoked}); err == nil || enabled.Load() {
		t.Fatal("stale ticket activated")
	}
	if reply, err := worker.send(ctx, tunnelCommand{Action: "activate", Ticket: ticket}); err != nil || !reply.Running || validations.Load() != 2 || !enabled.Load() {
		t.Fatal("activation", err, validations.Load())
	}
	if reply, err := worker.send(ctx, tunnelCommand{Action: "stop"}); err != nil || reply.Running || !reply.Warm || enabled.Load() || !closed.Load() || worker.session().ticket != ticket {
		t.Fatal("warm stop did not release forwarding and close its streams", err)
	}
	if reply, err := worker.send(ctx, tunnelCommand{Action: "activate", Ticket: ticket}); err != nil || !reply.Running || !enabled.Load() || validations.Load() != 2 {
		t.Fatal("warm activation required another prepare", err)
	}
	worker.close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestWindowsFirstResponseMustBe204(t *testing.T) {
	core := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if core == "" {
		t.Skip("requires packaged Windows core")
	}
	// One relay accepts a single request then stalls. The other returns a
	// captive portal. Neither should require waiting for the five-second cutoff.
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect || r.Host != "probe.invalid:80" {
			t.Error("unexpected probe destination")
			w.WriteHeader(400)
			return
		}
		conn, stream, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(5 * time.Second))
		io.WriteString(conn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		req, err := http.ReadRequest(stream.Reader)
		if err != nil {
			return
		}
		if req.URL.Path == "/portal" {
			io.WriteString(conn, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
		} else {
			io.WriteString(conn, "HTTP/1.1 204 No Content\r\n\r\n")
		}
		if _, err := http.ReadRequest(stream.Reader); err == nil {
			t.Error("unnecessary second HEAD")
		}
	}))
	defer proxy.Close()
	m := manager{core: core}
	req := request{Text: fmt.Sprintf("proxies: [{name: test, type: http, server: 127.0.0.1, port: %d}]", proxy.Listener.Addr().(*net.TCPAddr).Port)}
	for _, path := range []string{"/generate_204", "/portal"} {
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
		rows, err := m.measureNodes(ctx, req, "http://probe.invalid"+path, "", nil)
		cancel()
		if err != nil || len(rows) != 1 || rows[0].OK != (path == "/generate_204") || rows[0].Timeout {
			t.Fatal(path, rows, err)
		}
	}
}

func TestWindowsServiceDirectoryChecksOwnerAndExactACL(t *testing.T) {
	if err := protectedServiceDirectory(t.TempDir(), false); err == nil {
		t.Fatal("unprotected user directory accepted for an elevated service")
	}
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		t.Fatal(err)
	}
	var token syscall.Token
	if err := syscall.OpenProcessToken(process, syscall.TOKEN_QUERY, &token); err != nil {
		t.Fatal(err)
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	sid, err := user.User.Sid.String()
	if err != nil {
		t.Fatal(err)
	}
	// Use the current user as owner in a disposable directory, so this tests
	// the same Win32 ACL creation and comparison without installing a service.
	dir := filepath.Join(t.TempDir(), "acl-fixture")
	sddl := "O:" + sid + "D:P(A;OICI;FA;;;" + sid + ")(A;OICI;FA;;;SY)(A;OICI;RC;;;OW)"
	if err := verifyServiceDirectory(dir, sddl, true); err != nil {
		t.Fatal(err)
	}
	if err := verifyServiceDirectory(dir, sddl, false); err != nil {
		t.Fatal(err)
	}
	if err := protectedServiceDirectory(dir, false); err == nil {
		t.Fatal("wrong owner and DACL accepted")
	}
}

func TestServiceVersionFilesAndSessionRestriction(t *testing.T) {
	file := filepath.Join(t.TempDir(), "fixture.exe")
	if err := os.WriteFile(file, []byte("verified"), 0600); err != nil {
		t.Fatal(err)
	}
	hash, err := hashServiceFile(file)
	if err != nil || !serviceFileReady(file, hash) {
		t.Fatal("verified program was rejected", err)
	}
	if err := os.WriteFile(file, []byte("modified"), 0600); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Add(time.Second)
	if err := os.Chtimes(file, now, now); err != nil {
		t.Fatal(err)
	}
	if serviceFileReady(file, hash) {
		t.Fatal("changed service program accepted")
	}
	for _, core := range []string{"", `C:\UserWritable\other.exe`, `\\server\share\other.exe`} {
		data, err := json.Marshal(tunnelLaunch{Address: "127.0.0.1:12345", Core: core})
		if err != nil {
			t.Fatal(err)
		}
		_, err = decodeServiceTunnel([]string{"tunnel", base64.RawStdEncoding.EncodeToString(data)})
		if (err == nil) != (core == "") {
			t.Fatal("service allowed an arbitrary privileged core path")
		}
	}
}

func installedTestCore(t *testing.T) string {
	helper := os.Getenv("WORKNOOK_TEST_NETWORK_SERVICE")
	if helper == "" {
		t.Skip("set WORKNOOK_TEST_NETWORK_SERVICE to the installed version's packaged helper")
	}
	if tunnelWorkerPrivileged() {
		t.Fatal("run this test without administrator privileges")
	}
	version, err := hashServiceFile(helper)
	if err != nil {
		t.Fatal(err)
	}
	// The test executable has a different hash than the packaged helper.
	original := selfVersion
	selfVersion = func() (string, error) { return version, nil }
	t.Cleanup(func() { selfVersion = original })
	if installed, _ := networkServiceState(); installed == nil || !*installed {
		t.Fatal("matching network service has not been installed")
	}
	return filepath.Join(filepath.Dir(helper), "mihomo.exe")
}

func TestWindowsInstalledServiceReconnect(t *testing.T) {
	core := installedTestCore(t)
	for attempt := 0; attempt < 2; attempt++ {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		client, err := newTunnel(ctx, core)
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		status, err := client.send(ctx, tunnelCommand{Action: "status"})
		client.close()
		cancel()
		if err != nil || status.Running {
			t.Fatal("idle service session failed", err)
		}
	}
}

// Opt-in only. Real system routing is temporarily redirected to a fixture
// which accepts only the test host. Never forward arbitrary system traffic.
func TestWindowsLocalTunnelTiming(t *testing.T) {
	mode := os.Getenv("WORKNOOK_TEST_LOCAL_TUN")
	if mode != "cold" && mode != "warm" {
		t.Skip("requires explicit temporary Windows route takeover")
	}
	core := installedTestCore(t)
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "8.8.4.4") }))
	defer origin.Close()
	host := "wn-" + strconv.FormatInt(time.Now().UnixNano(), 10) + ".example.com"
	// The local SOCKS fixture terminates this destination at origin. Use
	// the real probe name to exercise reservation and consumption over TUN.
	if mode == "warm" {
		host = "api.ipify.org"
	}
	proxy := socksFixture(t, host+":443", origin.Listener.Addr().String())
	_, raw, _ := net.SplitHostPort(proxy.address)
	port, _ := strconv.Atoi(raw)
	route := request{System: true, Exit: &exit{Server: "127.0.0.1", Port: port, Expected: "8.8.4.4"}}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	snapshot, err := beforeTunnel(ctx)
	if err != nil {
		t.Fatal(err)
	}
	original := snapshot
	begin := time.Now()
	client, err := newTunnel(ctx, core)
	if err != nil {
		t.Fatal(err)
	}
	var idleIndex int
	// Closing the client starts asynchronous service shutdown. A repeat
	// must not sample its baseline while the prior adapter is disappearing.
	defer func() {
		client.close()
		if !waitTunnelRelease(t.Context(), 6*time.Second, func() bool {
			adapters, err := windowsAdapters()
			_, present := adapters[idleIndex]
			return err != nil || (idleIndex != 0 && present) || snapshotWithAdapters(t.Context(), adapters) != original
		}) {
			t.Error("network did not return to its pre-service snapshot")
		}
	}()
	if mode == "warm" {
		reply, err := client.send(ctx, tunnelCommand{Action: "prepare", Route: route})
		if err != nil || !reply.Warm || reply.Running {
			t.Fatal("prepare", err)
		}
		// A disconnected Wintun may advertise Windows' three placeholder
		// IPv6 DNS addresses. Ignore only those on the new, down adapter.
		adapters, err := windowsAdapters()
		if err != nil {
			t.Fatal(err)
		}
		for index, a := range adapters {
			if a.name != reply.Device {
				continue
			}
			if a.up || a.tun {
				t.Fatal("active adapter before connect")
			}
			for _, ip := range a.dns {
				if !strings.HasPrefix(ip, "fec0:") {
					t.Fatal("unexpected idle DNS")
				}
			}
			delete(adapters, index)
		}
		if snapshotWithAdapters(ctx, adapters) != snapshot {
			t.Fatal("preload changed the original routes or DNS")
		}
		snapshot, err = beforeTunnel(ctx)
		if err != nil {
			t.Fatal(err)
		}
		iface, err := net.InterfaceByName(reply.Device)
		if err != nil {
			t.Fatal("missing idle device", err)
		}
		idleIndex = iface.Index
		t.Log("preload", time.Since(begin))
		begin = time.Now()
	}
	for i := 0; i < 2; i++ {
		s := client.session()
		if s == nil {
			t.Fatal("update the installed service for protocol v2")
		}
		if mode == "cold" {
			if prepared, err := client.send(ctx, tunnelCommand{Action: "prepare", Route: route}); err != nil || !prepared.Warm {
				t.Fatal("cold prepare", err)
			}
			snapshot, err = beforeTunnel(ctx)
			if err != nil {
				t.Fatal(err)
			}
		}
		if s.prepared != routeFingerprint(route) {
			t.Fatal("missing or stale preparation ticket")
		}
		command := tunnelCommand{Action: "activate", Ticket: s.ticket}
		reply, err := client.send(ctx, command)
		if err != nil || !reply.Running || reply.Device == "" {
			t.Fatal("start", err)
		}
		started := time.Now()
		probe, done := context.WithTimeout(ctx, 12*time.Second)
		for !systemRouteActive(probe, reply.Device) && probe.Err() == nil {
			time.Sleep(10 * time.Millisecond)
		}
		routed := time.Now()
		check := systemProbeClient()
		tr := check.Transport.(*http.Transport)
		tr.TLSClientConfig = origin.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
		tr.TLSClientConfig.ServerName = "example.com"
		var dialTime, dnsTime atomic.Int64
		dial := tr.DialContext
		tr.DialContext = func(ctx context.Context, network, target string) (net.Conn, error) {
			conn, err := dial(ctx, network, target)
			dialTime.Store(int64(time.Since(routed)))
			return conn, err
		}
		ip, probeErr := verifySystemPath(probe, check, []string{"https://" + host + "/"}, "8.8.4.4", func(ctx context.Context, name string) bool {
			ok := systemDNSIntercepted(ctx, name)
			dnsTime.Store(int64(time.Since(routed)))
			return ok
		})
		t.Log("DNS challenge", time.Duration(dnsTime.Load()), "DNS+TCP", time.Duration(dialTime.Load()), "SOCKS dials", proxy.hits.Load())
		ok := systemRouteActive(probe, reply.Device) && ip == "8.8.4.4" && proxy.hits.Load() > int64(i)
		done()
		check.CloseIdleConnections()
		end := time.Now()
		stopped, err := client.send(ctx, tunnelCommand{Action: "stop"})
		actual, released := afterTunnel(ctx, reply.Device)
		t.Log("start", started.Sub(begin), "route", routed.Sub(started), "DNS+TLS", end.Sub(routed), "total", end.Sub(begin), "workerStopMS", stopped.StopMS, "stop", time.Since(end), "warm", stopped.Warm, "restored", actual == snapshot)
		if err != nil || !released || actual != snapshot || mode == "warm" && !stopped.Warm {
			t.Fatal("stop/restore", err)
		}
		if mode == "warm" {
			iface, err := net.InterfaceByName(reply.Device)
			if err != nil || iface.Index != idleIndex {
				t.Fatal("adapter not reused", err)
			}
		}
		if probeErr != nil || !ok {
			t.Fatal("probe", probeErr)
		}
		if mode == "cold" {
			break
		}
		begin = time.Now()
	}
}

func TestWindowsMihomoPrivateController(t *testing.T) {
	core := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if core == "" {
		t.Skip("set WORKNOOK_TEST_MIHOMO to test the packaged controller")
	}
	if err := approvedCore(core, io.Discard); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	base := []byte(`{"rules":["MATCH,DIRECT"],"mode":"rule","log-level":"silent"}`)
	control, err := newCoreControl(dir, base, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := manager{core: core}
	process, err := m.startCore(dir, control.config)
	if err != nil {
		t.Fatal(err)
	}
	defer process.stop()
	if err := control.ready(t.Context(), process); err != nil {
		t.Fatal(err)
	}
	if err := control.apply(t.Context(), []byte(`{"rules":["MATCH,REJECT"],"mode":"rule","log-level":"silent"}`)); err != nil {
		t.Fatal(err)
	}
	config, err := systemConfig(mockSystemRoute(), "WorkNookFixture", "api.ipify.org")
	if err != nil {
		t.Fatal(err)
	}
	idle, err := withTunnelEnabled(config, false)
	if err != nil {
		t.Fatal(err)
	}
	if err = control.apply(t.Context(), idle); err != nil {
		t.Fatal(err)
	}
	if err = control.setTunnel(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	if !process.running() {
		t.Fatal("Mihomo stopped during reload")
	}
}

func TestWindowsPublicRouteLookup(t *testing.T) {
	index, err := bestWindowsInterface(publicRouteTargets[0])
	if err != nil {
		t.Skipf("machine has no IPv4 route: %v", err)
	}
	iface, err := net.InterfaceByIndex(index)
	if err != nil {
		t.Fatal(err)
	}
	adapters, err := windowsAdapters()
	if _, ok := adapters[index]; err != nil || !ok {
		t.Fatal("route interface is missing from Windows adapter information")
	}
	// Compare the single IP Helper enumeration with the independent net API.
	// This is read-only, including when a WorkNook TUN is already active.
	addrs, err := iface.Addrs()
	if err != nil {
		t.Fatal(err)
	}
	tun := false
	for _, address := range addrs {
		if prefix, err := netip.ParsePrefix(address.String()); err == nil && tunNetwork.Contains(prefix.Addr()) {
			tun = true
		}
	}
	if tun != adapters[index].tun || adapters[index].name != iface.Name {
		t.Fatal("native adapter name or TUN address differs from the system interface")
	}
	second, err := bestWindowsInterface(publicRouteTargets[1])
	if active := systemRouteActive(t.Context(), iface.Name); active != (tun && err == nil && second == index) {
		t.Fatal("unexpected TUN public route status")
	}
	if tun {
		if name, err := delayInterface(t.Context(), iface.Name); err != nil || name == iface.Name {
			t.Fatal("no independent uplink for candidate measurement", err)
		}
	}
}
