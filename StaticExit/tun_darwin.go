package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

var serviceLock sync.Mutex

func serviceRequest(payload any) error {
	if !networkBridge {
		return errors.New("请从 WorkNook 启动网络服务。")
	}
	serviceLock.Lock()
	defer serviceLock.Unlock()
	conn, err := net.FileConn(os.Stderr)
	if err != nil {
		return errors.New("无法联系 WorkNook 网络服务。")
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(24 * time.Second))
	var reply struct{ Error *string }
	if json.NewEncoder(conn).Encode(payload) != nil || json.NewDecoder(conn).Decode(&reply) != nil || reply.Error == nil {
		return errors.New("网络服务通信中断，请重新打开 WorkNook。")
	}
	if *reply.Error != "" {
		return errors.New(*reply.Error)
	}
	return nil
}

func launchTunnelWorker(_, handoff string) error {
	session, err := readSettingsFile[tunnelLaunch](handoff)
	if err != nil || session == nil {
		return errors.New("网络服务会话无效。")
	}
	return serviceRequest(map[string]any{"operation": "tunnel", "session": session})
}

func tunnelWorkerPrivileged() bool { return os.Geteuid() == 0 }
func lockSystemTunnel() (func(), error) {
	fd, err := syscall.Open("/private/var/run/worknook-tun.lock", syscall.O_CREAT|syscall.O_RDWR|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = syscall.Close(fd)
		return nil, err
	}
	return func() { _ = syscall.Close(fd) }, nil
}
func privateTunnelDirectory() (string, error) {
	return os.MkdirTemp("/private/var/tmp", "worknook-tun-")
}
func configureTunnelProcess(*exec.Cmd) error        { return nil }
func signalTunnelProcess(process *os.Process) error { return process.Signal(syscall.SIGTERM) }
func tunnelSignals() []os.Signal                    { return []os.Signal{os.Interrupt, syscall.SIGTERM} }
func tunnelEnvironment(dir string) []string {
	return []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "HOME=" + dir, "TMPDIR=" + dir, "SKIP_SYSTEM_IPV6_CHECK=1"}
}

func systemDNSLookup(ctx context.Context, host string) ([]netip.Addr, error) {
	data, err := exec.CommandContext(ctx, "/usr/bin/dscacheutil", "-q", "host", "-a", "name", host).Output()
	if err != nil {
		return nil, err
	}
	var addresses []netip.Addr
	for line := range strings.SplitSeq(string(data), "\n") {
		kind, raw, ok := strings.Cut(line, ": ")
		if !ok || (kind != "ip_address" && kind != "ipv6_address") {
			continue
		}
		if ip, err := netip.ParseAddr(strings.TrimSpace(raw)); err == nil {
			addresses = append(addresses, ip)
		}
	}
	return addresses, nil
}

func platformNetworkSnapshot(ctx context.Context) string {
	dns, err := exec.CommandContext(ctx, "/usr/sbin/scutil", "--dns").Output()
	if err != nil {
		return ""
	}
	var entries []string
	for raw := range strings.SplitSeq(string(dns), "\n") {
		line := strings.TrimSpace(raw)
		if strings.HasPrefix(line, "nameserver[") || strings.HasPrefix(line, "search domain[") {
			entries = append(entries, line)
		}
	}
	sort.Strings(entries)
	for _, family := range []string{"-inet", "-inet6"} {
		result, _ := exec.CommandContext(ctx, "/sbin/route", "-n", "get", family, "default").Output()
		for raw := range strings.SplitSeq(string(result), "\n") {
			line := strings.TrimSpace(raw)
			if strings.HasPrefix(line, "gateway:") || strings.HasPrefix(line, "interface:") {
				entries = append(entries, family+" "+line)
			}
		}
	}
	return strings.Join(entries, "\n")
}

// Check a real public destination, not just the existence of a utun interface.
// Other VPNs can own the default route even when our fake-IP DNS still answers.
func publicInterface(ctx context.Context) string {
	task, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	out, err := exec.CommandContext(task, "/sbin/route", "-n", "get", "1.1.1.1").Output()
	if err != nil {
		return ""
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		key, value, found := strings.Cut(strings.TrimSpace(line), ":")
		if found && key == "interface" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func otherTunnel(ctx context.Context) bool {
	return strings.HasPrefix(publicInterface(ctx), "utun")
}

func delayInterface(ctx context.Context, _ string) (string, error) {
	check, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	output, err := exec.CommandContext(check, "/sbin/route", "-n", "get", "default").Output()
	match := regexp.MustCompile(`(?m)^\s*interface:\s*(en[0-9]{1,3}|utun[0-9]+)\s*$`).FindSubmatch(output)
	if err == nil && match != nil {
		device := string(match[1])
		if strings.HasPrefix(device, "en") {
			return device, nil
		}
		// Resolve the physical uplink afresh when WorkNook owns the default route.
		if tunnelInterfaceActive(device) {
			table, err := exec.CommandContext(check, "/usr/sbin/netstat", "-rn", "-f", "inet").Output()
			physical := regexp.MustCompile(`(?m)^default[ \t]+\S+[ \t]+\S+[ \t]+(en[0-9]{1,3})\b`).FindSubmatch(table)
			if err == nil && physical != nil {
				return string(physical[1]), nil
			}
		}
	}
	return "", errors.New("无法确认测速所用的物理网卡，请检查 Wi-Fi、以太网或 VPN 的默认路由。")
}

func systemRouteActive(ctx context.Context, device string) bool {
	actual := publicInterface(ctx)
	return strings.HasPrefix(actual, "utun") && (device == "utun" || actual == device) && tunnelInterfaceActive(actual)
}
