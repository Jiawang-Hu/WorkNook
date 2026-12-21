package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

func systemProbeHost(profile *exit) string {
	if profile != nil {
		if ip, err := netip.ParseAddr(profile.Expected); err == nil && ip.Is6() {
			return "api6.ipify.org"
		}
	}
	return "api.ipify.org"
}

func (m *manager) connectSystem(ctx context.Context, route request) (connection, error) {
	if m.current != nil && !m.current.info.System && m.current.running() {
		return connection{}, errors.New("请先断开内置浏览器连接，再启动系统级 TUN。")
	}
	if route.Exit != nil {
		if err := route.Exit.validate(); err != nil {
			return connection{}, err
		}
	}
	// Reject invalid routes before requesting administrator permission or stopping an active route.
	if _, err := systemConfig(route, "WorkNook", systemProbeHost(route.Exit)); err != nil {
		return connection{}, err
	}
	before := m.current
	previousRoute := m.tunnelRoute
	if m.tunnel == nil {
		if otherTunnel(ctx) {
			return connection{}, errors.New("其他 VPN 正在接管系统路由。请先断开静态出口管理器独立版或其他 VPN，再启动系统级连接。")
		}
		if tunnelInterfaceActive("*") {
			return connection{}, errors.New("系统已有占用 WorkNook TUN 地址范围的虚拟网卡，请先断开该连接。")
		}
		m.networkBefore = platformNetworkSnapshot(ctx)
		client, err := newTunnel(ctx, m.core)
		if err != nil {
			return connection{}, err
		}
		m.tunnel = client
	}
	m.cancelChecks()
	candidate, err := m.startSystemRoute(ctx, route)
	if err != nil {
		if candidate == before && before != nil {
			// The worker rejected the replacement without stopping the verified route.
			m.startDeferredChecks()
			if before.info.Location == nil {
				m.updateLocation(ctx, before)
			}
			return connection{}, err
		}
		if before != nil && before.info.System && previousRoute != nil {
			rollback, cancel := context.WithTimeout(context.Background(), 35*time.Second)
			defer cancel()
			if restored, restoreErr := m.startSystemRoute(rollback, *previousRoute); restoreErr == nil {
				m.current = restored
				m.startDeferredChecks()
				m.updateLocation(ctx, restored)
				return connection{}, err
			}
		}
		cleanup, done := context.WithTimeout(context.Background(), 22*time.Second)
		defer done()
		if cleanupErr := m.disconnectSystem(cleanup); cleanupErr != nil {
			return connection{}, errors.Join(err, cleanupErr)
		}
		return connection{}, err
	}
	m.current = candidate
	m.tunnelRoute = &route
	m.followTimezone = route.FollowTimezone && m.stateDir != ""
	m.startDeferredChecks()
	m.updateLocation(ctx, candidate)
	return m.status(), nil
}

func (m *manager) startSystemRoute(ctx context.Context, route request) (*coreProcess, error) {
	started, err := m.tunnel.send(ctx, tunnelCommand{Action: "start", Route: route})
	if err != nil {
		if started.Running && started.Device == m.tunnelDevice {
			return m.current, err
		}
		return nil, err
	}
	if !started.Running || started.Device == "" {
		return nil, errors.New("系统级 TUN 内核未启动。")
	}
	m.tunnelDevice = started.Device
	candidate := &coreProcess{source: route.Text, done: make(chan struct{}), probeURL: "https://" + systemProbeHost(route.Exit) + "/", info: connection{State: "connected", System: true, Relay: route.Relay, Proxy: started.Proxy}}
	if route.Exit != nil {
		candidate.info.Expected = route.Exit.Expected
		candidate.info.Exit = route.Exit.Name
	}
	verify, done := context.WithTimeout(ctx, 25*time.Second)
	defer done()
	ip, err := probeSystem(verify, started.Device, candidate.probeURL, candidate.info.Expected)
	if err != nil {
		return nil, err
	}
	candidate.info.IP = ip
	candidate.info.VerifiedAt = time.Now().UnixMilli()
	candidate.info.DNS = true
	return candidate, nil
}

func probeSystem(ctx context.Context, device, address, expected string) (string, error) {
	for !systemRouteActive(ctx, device) {
		select {
		case <-ctx.Done():
			return "", errors.New("系统路径验证失败：公网路由未切换到本次 TUN。")
		case <-time.After(200 * time.Millisecond):
		}
	}
	client := systemProbeClient()
	defer client.CloseIdleConnections()
	ip, err := verifySystemPath(ctx, client, probeTargets(address, true), expected, systemDNSIntercepted)
	if err != nil {
		return "", err
	}
	if ctx.Err() != nil || !systemRouteActive(ctx, device) {
		return "", errors.New("系统路径验证失败：检测期间公网路由已改变。")
	}
	return ip, nil
}

// The fresh DNS challenge proves interception. Cached addresses of individual
// HTTPS sites must not prevent testing the actual system route.
func verifySystemPath(ctx context.Context, client *http.Client, targets []string, expected string, lookup func(context.Context, string) bool) (string, error) {
	task, cancel := context.WithCancel(ctx)
	defer cancel()
	dns := make(chan bool, 1)
	go func() {
		for attempt := 0; attempt < 3 && task.Err() == nil; attempt++ {
			var nonce [8]byte
			if _, err := rand.Read(nonce[:]); err != nil {
				break
			}
			if lookup(task, "se-"+hex.EncodeToString(nonce[:])+".google.com") {
				dns <- true
				return
			}
			if attempt < 2 {
				select {
				case <-task.Done():
				case <-time.After(200 * time.Millisecond):
				}
			}
		}
		cancel()
		dns <- false
	}()
	ip, err := checkExitSites(task, client, targets, expected)
	if err != nil || ip == "" {
		cancel()
	}
	ready := <-dns
	if err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
		return "", err
	}
	if !ready {
		return "", errors.New("系统路径验证失败：系统 DNS 未经过本应用的 TUN 解析。")
	}
	if err != nil || ip == "" {
		return "", errors.New("系统路径验证失败：公网 IP 查询超时，请检查中转节点和静态代理。")
	}
	return ip, nil
}

func systemDNSIntercepted(ctx context.Context, host string) bool {
	lookup, done := context.WithTimeout(ctx, 3*time.Second)
	defer done()
	addresses, err := systemDNSLookup(lookup, host)
	return err == nil && allTunnelAddresses(addresses)
}

func allTunnelAddresses(addresses []netip.Addr) bool {
	for _, ip := range addresses {
		if !tunNetwork.Contains(ip.Unmap()) {
			return false
		}
	}
	return len(addresses) > 0
}

func (m *manager) verifySystem(ctx context.Context) (connection, error) {
	if m.current == nil || !m.current.info.System || m.tunnel == nil {
		return connection{}, errors.New("当前没有可检测的系统级连接。")
	}
	if !m.current.running() {
		return connection{}, errors.New("系统级连接已中断。")
	}
	status, err := m.tunnel.send(ctx, tunnelCommand{Action: "status"})
	if err != nil || !status.Running {
		return connection{}, errors.New("系统级网络服务已停止。")
	}
	m.cancelChecks()
	verify, done := context.WithTimeout(ctx, 25*time.Second)
	defer done()
	proxy := make(chan probeResult, 1)
	web := make(chan string, 1)
	go func() { web <- checkWeb(verify, systemProbeClient()) }()
	if m.current.info.Proxy != nil {
		go func() { ip, err := m.probe(verify, m.current); proxy <- probeResult{ip: ip, fatal: err} }()
	}
	ip, err := probeSystem(verify, m.tunnelDevice, m.current.probeURL, m.current.info.Expected)
	if err != nil {
		done()
	}
	if m.current.info.Proxy != nil {
		result := <-proxy
		if err == nil {
			if result.fatal != nil {
				err = result.fatal
			} else if result.ip != ip {
				err = errInconsistentIP
			}
		}
	}
	if err != nil {
		done()
	}
	warning := <-web
	if err != nil {
		cleanup, cancel := context.WithTimeout(context.Background(), 22*time.Second)
		defer cancel()
		return connection{}, errors.Join(err, m.disconnectSystem(cleanup))
	}
	m.current.info.IP = ip
	m.current.info.VerifiedAt = time.Now().UnixMilli()
	m.current.info.DNS = true
	m.networkWarning = warning
	m.updateLocation(ctx, m.current)
	return m.status(), nil
}

func (m *manager) disconnectSystem(ctx context.Context) error {
	m.stopLatency()
	m.cancelChecks()
	var stopErr error
	if m.tunnel != nil {
		_, stopErr = m.tunnel.send(ctx, tunnelCommand{Action: "stop"})
		m.tunnel.close()
		m.tunnel = nil
	}
	device := m.tunnelDevice
	if device != "" {
		for i := 0; i < 16 && tunnelInterfaceActive(device) && ctx.Err() == nil; i++ {
			time.Sleep(200 * time.Millisecond)
		}
	}
	m.current = nil
	m.tunnelRoute = nil
	m.restoreTimezone(ctx)
	m.networkWarning = ""
	if device != "" && tunnelInterfaceActive(device) {
		m.networkWarning = "网络服务已停止，但虚拟网卡仍在工作。请检查系统网络设置。"
		return errors.New(m.networkWarning)
	}
	m.tunnelDevice = ""
	if before := m.networkBefore; before != "" {
		actual := platformNetworkSnapshot(ctx)
		if actual == "" {
			m.networkWarning = "已释放 TUN，但暂时无法复核系统路由和 DNS。"
		} else if strings.TrimSpace(actual) != strings.TrimSpace(before) {
			m.networkWarning = "已释放 TUN。当前默认路由或 DNS 与连接前不同，请核对系统网络。"
		}
	}
	m.networkBefore = ""
	if stopErr != nil && m.networkWarning == "" {
		m.networkWarning = stopErr.Error()
	}
	return nil
}

func (m *manager) inspectSystem(ctx context.Context) {
	if m.current == nil || !m.current.info.System || m.tunnel == nil {
		return
	}
	status, err := m.tunnel.send(ctx, tunnelCommand{Action: "status"})
	if err == nil && status.Running && systemRouteActive(ctx, m.tunnelDevice) {
		return
	}
	cleanup, done := context.WithTimeout(context.Background(), 22*time.Second)
	defer done()
	_ = m.disconnectSystem(cleanup)
	if m.networkWarning == "" {
		m.networkWarning = "系统级网络服务已退出，已释放网络接管。"
	}
}
