package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"net/netip"
	"runtime"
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

var errOtherVPN = errors.New("其他 VPN 正在接管系统路由。请先断开静态出口管理器独立版或其他 VPN，再启动系统级连接。")
var errTunnelInUse = errors.New("系统已有占用 WorkNook TUN 地址范围的虚拟网卡，请先断开该连接。")

type tunnelWarmJob struct {
	cancel context.CancelFunc
	done   chan struct{}
	client *tunnelClient
	err    error
}

// The worker prepares a disabled TUN configuration off the request loop.
// The main loop alone adopts or closes the resulting session.
func (m *manager) prewarmSystem(req request) {
	m.warmUntil = time.Now().Add(10 * time.Minute)
	if runtime.GOOS != "windows" || m.current != nil || m.tunnel != nil || m.latency != nil || m.tunnelDevice != "" {
		return
	}
	m.collectWarm()
	if m.warming != nil {
		return
	}
	if installed, _ := networkServiceState(); installed == nil || !*installed {
		return
	}
	if _, err := systemConfig(req, "WorkNook", systemProbeHost(req.Exit)); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	job := &tunnelWarmJob{cancel: cancel, done: make(chan struct{}), client: m.idle}
	m.warming, m.idle = job, nil
	go func() {
		defer close(job.done)
		defer cancel()
		if job.client == nil {
			job.client, job.err = newTunnel(ctx, m.core)
		}
		if job.err == nil {
			client := job.client
			stop := context.AfterFunc(ctx, client.close)
			_, job.err = client.send(ctx, tunnelCommand{Action: "prepare", Route: req})
			if !stop() && ctx.Err() != nil && job.err == nil {
				job.err = ctx.Err()
			}
			if job.err != nil {
				client.close()
				job.client = nil
			}
		}
	}()
}

func (m *manager) collectWarm() {
	if job := m.warming; job != nil {
		select {
		case <-job.done:
			m.warming = nil
			if job.err == nil {
				m.idle = job.client
			}
		default:
		}
	}
}

func (m *manager) takeWarm(ctx context.Context) {
	if m.idle != nil {
		m.tunnel, m.idle = m.idle, nil
		return
	}
	job := m.warming
	if job == nil {
		return
	}
	select {
	case <-job.done:
		m.warming = nil
		if job.err == nil {
			m.tunnel = job.client
		}
	case <-ctx.Done():
	}
}

func (m *manager) closeWarm() {
	if job := m.warming; job != nil {
		job.cancel()
		<-job.done
		if job.client != nil {
			job.client.close()
		}
		m.warming = nil
	}
	if m.idle != nil {
		m.idle.close()
		m.idle = nil
	}
}

func (m *manager) connectSystem(ctx context.Context, route request) (connection, error) {
	begin := time.Now()
	if m.current != nil && !m.current.info.System && m.current.running() {
		return connection{}, errors.New("请先断开内置浏览器连接，再启动系统级 TUN。")
	}
	// The worker independently validates its final configuration before applying it.
	before := m.current
	previousRoute := m.tunnelRoute
	if before == nil {
		// Normalize the expected IP locally. The service validates the full
		// route at prepare time, including any changes since preloading.
		if runtime.GOOS == "windows" && (m.idle != nil || m.warming != nil) {
			if route.Exit != nil {
				if err := route.Exit.validate(); err != nil {
					return connection{}, err
				}
			}
		} else if _, err := systemConfig(route, "WorkNook", systemProbeHost(route.Exit)); err != nil {
			return connection{}, err
		}
		m.takeWarm(ctx)
		if ctx.Err() != nil {
			if m.tunnel != nil {
				m.idle, m.tunnel = m.tunnel, nil
			}
			return connection{}, ctx.Err()
		}
	}
	reused := m.tunnel != nil
	if m.tunnel == nil {
		client, err := newTunnel(ctx, m.core)
		if err != nil {
			return connection{}, err
		}
		m.tunnel = client
	}
	if runtime.GOOS == "windows" && before == nil {
		if result, err := m.tunnel.send(ctx, tunnelCommand{Action: "prepare", Route: route}); err != nil {
			// An idle service can have exited. A fresh session is safe because
			// no TUN has been activated yet.
			m.tunnel.close()
			m.tunnel = nil
			if !reused || result.Error != "" || ctx.Err() != nil {
				return connection{}, err
			}
			client, launchErr := newTunnel(ctx, m.core)
			if launchErr != nil {
				return connection{}, launchErr
			}
			m.tunnel = client
			if _, err = client.send(ctx, tunnelCommand{Action: "prepare", Route: route}); err != nil {
				client.close()
				m.tunnel = nil
				return connection{}, err
			}
		}
	}
	if before == nil {
		snapshot, err := beforeTunnel(ctx)
		if err != nil || ctx.Err() != nil {
			m.tunnel.close()
			m.tunnel = nil
			return connection{}, errors.Join(err, ctx.Err())
		}
		m.networkBefore = snapshot
	}
	m.cancelChecks()
	m.timing.PrepareMS = time.Since(begin).Milliseconds()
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
	if runtime.GOOS == "windows" && m.followTimezone && m.location != nil {
		m.startLocation(candidate.info.IP)
	} else {
		m.updateLocation(ctx, candidate)
	}
	return m.status(), nil
}

func (m *manager) startSystemRoute(ctx context.Context, route request) (*coreProcess, error) {
	command := tunnelCommand{Action: "start", Route: route}
	if runtime.GOOS == "windows" && m.current == nil {
		// prepare and activate are serialized on the same authenticated session.
		command = tunnelCommand{Action: "activate"}
	}
	begin := time.Now()
	started, err := m.tunnel.send(ctx, command)
	m.timing.SwitchMS += time.Since(begin).Milliseconds()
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
	begin = time.Now()
	ip, err := probeSystem(verify, started.Device, candidate.probeURL, candidate.info.Expected)
	m.timing.VerifyMS += time.Since(begin).Milliseconds()
	if err != nil {
		return nil, err
	}
	candidate.info.IP = ip
	candidate.info.VerifiedAt = time.Now().UnixMilli()
	candidate.info.DNS = true
	return candidate, nil
}

func probeSystem(ctx context.Context, device, address, expected string) (string, error) {
	for pause := 20 * time.Millisecond; !systemRouteActive(ctx, device); pause = min(pause*2, 200*time.Millisecond) {
		select {
		case <-ctx.Done():
			return "", errors.New("系统路径验证失败：公网路由未切换到本次 TUN。")
		case <-time.After(pause):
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
		var reply tunnelReply
		begin := time.Now()
		reply, stopErr = m.tunnel.send(ctx, tunnelCommand{Action: "stop"})
		m.timing.SwitchMS += time.Since(begin).Milliseconds()
		if stopErr != nil || !reply.Warm {
			m.tunnel.close()
			m.tunnel = nil
		}
	}
	device := m.tunnelDevice
	m.current = nil
	m.tunnelRoute = nil
	begin := time.Now()
	m.restoreTimezone(ctx)
	m.networkWarning = ""
	actual, released := afterTunnel(ctx, device)
	m.timing.RestoreMS = time.Since(begin).Milliseconds()
	if !released {
		if m.tunnel != nil {
			m.tunnel.close()
			m.tunnel = nil
		}
		m.networkWarning = "网络服务已停止，但虚拟网卡仍在工作。请检查系统网络设置。"
		return errors.New(m.networkWarning)
	}
	m.tunnelDevice = ""
	if m.tunnel != nil {
		m.idle, m.tunnel = m.tunnel, nil
		m.warmUntil = time.Now().Add(10 * time.Minute)
	}
	if before := m.networkBefore; before != "" {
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
