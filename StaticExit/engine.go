package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const relayName = "WorkNook-Relay"
const exitName = "WorkNook-Exit"

type proxyEndpoint struct {
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
}

type connection struct {
	VerifiedAt         int64          `json:"verifiedAt,omitempty"`
	State              string         `json:"state"`
	IP                 string         `json:"ip,omitempty"`
	Expected           string         `json:"expected,omitempty"`
	Relay              string         `json:"relay,omitempty"`
	Exit               string         `json:"exit,omitempty"`
	Proxy              *proxyEndpoint `json:"proxy,omitempty"`
	Location           *exitLocation  `json:"location,omitempty"`
	TimezoneWarning    string         `json:"timezoneWarning,omitempty"`
	ChromeLanguage     string         `json:"chromeLanguage,omitempty"`
	System             bool           `json:"system,omitempty"`
	DNS                bool           `json:"dns,omitempty"`
	NetworkWarning     string         `json:"networkWarning,omitempty"`
	ServiceInstalled   *bool          `json:"serviceInstalled,omitempty"`
	ServiceNeedsUpdate bool           `json:"serviceNeedsUpdate,omitempty"`
}

type ipMismatch struct{ measured, expected string }

func (e ipMismatch) Error() string {
	return fmt.Sprintf("实测出口 %s 与预期出口 %s 不符。", e.measured, e.expected)
}

type coreProcess struct {
	cmd      *exec.Cmd
	done     chan struct{}
	info     connection
	probeURL string

	restoreAttempted bool
	control          *coreControl
	source           string
	directory        string
}

func (p *coreProcess) running() bool {
	select {
	case <-p.done:
		return false
	default:
		return true
	}
}

func (p *coreProcess) stop() {
	if p.running() {
		_ = p.cmd.Process.Kill()
		<-p.done
	}
	if p.directory != "" {
		_ = os.RemoveAll(p.directory)
	}
}

type manager struct {
	background            context.Context
	nextWarm              *request
	zonePending           bool
	stopNotice            func()
	lastStatus            connection
	core, cache, probeURL string
	current               *coreProcess
	stateDir              string
	followTimezone        bool
	timezoneWarning       string
	location              func(context.Context, string) (exitLocation, error)
	tunnel                *tunnelClient
	warmUntil             time.Time
	warming               *tunnelWarmJob
	idle                  *tunnelClient
	tunnelRoute           *request
	tunnelDevice          string
	networkBefore         string
	networkWarning        string
	latency               *latencyJob
	web                   *webCheck
	locating              *locationJob
	timing                networkCheck
}

func (m *manager) status() connection {
	m.collectChecks()
	status := connection{State: "disconnected"}
	if m.tunnelDevice != "" && m.current == nil {
		status.State = "failed"
	}
	if m.current != nil {
		if m.current.running() {
			status = m.current.info
		} else {
			status.State = "failed"
		}
	}
	if status.System {
		status.Proxy = nil
	}
	status.TimezoneWarning = m.timezoneWarning
	status.ChromeLanguage = m.chromeLanguageState()
	status.NetworkWarning = m.networkWarning
	status.ServiceInstalled, status.ServiceNeedsUpdate = networkServiceState()
	m.lastStatus = connection{ChromeLanguage: status.ChromeLanguage, ServiceInstalled: status.ServiceInstalled, ServiceNeedsUpdate: status.ServiceNeedsUpdate}
	return status
}

// The next ordinary status refresh samples SCM and browser settings. Those
// probes must not delay a verified route reply.
func (m *manager) routeStatus() connection {
	if runtime.GOOS != "windows" {
		return m.status()
	}
	result := connection{State: "disconnected"}
	if m.current != nil {
		result = m.current.info
		result.Proxy = nil
		if !m.current.running() {
			result.State = "failed"
		}
	} else if m.tunnelDevice != "" {
		result.State = "failed"
	}
	result.ChromeLanguage = m.lastStatus.ChromeLanguage
	result.ServiceInstalled = m.lastStatus.ServiceInstalled
	result.ServiceNeedsUpdate = m.lastStatus.ServiceNeedsUpdate
	result.NetworkWarning = m.networkWarning
	result.TimezoneWarning = m.timezoneWarning
	return result
}

func (m *manager) stop() {
	m.cancelLocation()
	if m.current != nil {
		m.current.stop()
		m.current = nil
	}
}

func (m *manager) connect(ctx context.Context, req request) (connection, error) {
	if !filepath.IsAbs(m.core) || !filepath.IsAbs(m.cache) {
		return connection{}, errors.New("请先选择 Mihomo 可执行文件。")
	}
	if err := os.MkdirAll(m.cache, 0700); err != nil {
		return connection{}, errors.New("无法创建 Mihomo 数据目录。")
	}
	probeURL := m.probeURL
	if req.Exit != nil {
		if err := req.Exit.validate(); err != nil {
			return connection{}, err
		}
		if ip, err := netip.ParseAddr(req.Exit.Expected); probeURL == ipv4Probe && err == nil && ip.Is6() {
			probeURL = "https://api6.ipify.org/"
		}
	}
	probe, err := httpsURL(probeURL)
	if err != nil {
		return connection{}, err
	}
	previous := m.current
	hot := previous != nil && previous.running() && previous.control != nil
	var endpoint *proxyEndpoint
	if hot {
		endpoint = previous.info.Proxy
	} else {
		endpoint, err = newProxyEndpoint()
		if err != nil {
			return connection{}, err
		}
	}
	config, err := makeConfig(req, endpoint, probe.Hostname())
	if err != nil {
		return connection{}, err
	}
	dir := m.cache
	if hot {
		dir = previous.directory
	} else if runtime.GOOS == "darwin" {
		dir, err = os.MkdirTemp("/tmp", "worknook-core-")
		if err != nil {
			return connection{}, err
		}
		defer func() {
			if m.current == nil || m.current.directory != dir {
				_ = os.RemoveAll(dir)
			}
		}()
	}
	if req.ChinaDirect {
		if err := prepareGeoData(m.core, dir); err != nil {
			return connection{}, err
		}
	}
	var candidate *coreProcess
	var original []byte
	if hot {
		original = previous.control.config
		if err = previous.control.apply(ctx, config); err != nil {
			if previous.control.config == nil {
				previous.stop()
			}
			return connection{}, err
		}
		copy := *previous
		candidate = &copy
	} else {
		var control *coreControl
		if runtime.GOOS == "darwin" {
			control, err = newCoreControl(dir, config, nil)
			if err != nil {
				return connection{}, err
			}
			config = control.config
		}
		candidate, err = m.startCore(dir, config)
		if err != nil {
			return connection{}, err
		}
		if control != nil {
			candidate.control = control
			candidate.directory = dir
			if err = control.ready(ctx, candidate); err != nil {
				candidate.stop()
				return connection{}, err
			}
		}
	}
	candidate.source = req.Text
	candidate.probeURL = probeURL
	candidate.info = connection{State: "connected", Relay: req.Relay, Proxy: endpoint}
	if req.Exit != nil {
		candidate.info.Expected = req.Exit.Expected
		candidate.info.Exit = req.Exit.Name
	}
	ip, err := m.probe(ctx, candidate)
	if err != nil {
		if hot {
			if rollback := previous.control.update(context.Background(), original); rollback != nil {
				previous.stop()
				return connection{}, errors.Join(err, errors.New("原线路未能恢复，请恢复上次配置。"))
			}
		} else {
			candidate.stop()
		}
		return connection{}, err
	}
	candidate.info.IP = ip
	candidate.info.VerifiedAt = time.Now().UnixMilli()
	m.followTimezone = req.FollowTimezone && m.stateDir != ""
	if hot {
		m.cancelLocation()
	} else {
		m.stop()
	}
	m.current = candidate
	m.updateLocation(ctx, candidate)
	return m.status(), nil
}

func (m *manager) startCore(directory string, config []byte) (*coreProcess, error) {
	cmd := exec.Command(m.core, "-d", directory, "-f", "-")
	cmd.Stdin = bytes.NewReader(config)
	// Configuration goes through stdin. Core output can contain credentials.
	cmd.Env = coreEnvironment()
	configureProcess(cmd)
	if err := cmd.Start(); err != nil {
		return nil, errors.New("无法启动 Mihomo，请检查文件和处理器架构。")
	}
	process := &coreProcess{cmd: cmd, done: make(chan struct{})}
	go func() {
		_ = cmd.Wait()
		close(process.done)
	}()
	return process, nil
}

func (m *manager) verify(ctx context.Context) (connection, error) {
	if m.current == nil || !m.current.running() {
		return connection{}, errors.New("当前没有可检测的连接。")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	m.cancelLocation()
	m.current.info.IP = ""
	m.current.info.VerifiedAt = 0
	m.current.info.Location = nil
	m.current.info.State = "unverified"
	ip, err := m.probe(ctx, m.current)
	if err != nil {
		var mismatch ipMismatch
		if errors.As(err, &mismatch) || errors.Is(err, errInconsistentIP) || errors.Is(err, errProbeTLS) {
			m.current.stop()
			m.restoreTimezone(ctx)
		}
		return connection{}, err
	}
	m.current.info.State = "connected"
	m.current.info.IP = ip
	m.current.info.VerifiedAt = time.Now().UnixMilli()
	m.updateLocation(ctx, m.current)
	return m.status(), nil
}

func (m *manager) probe(ctx context.Context, process *coreProcess) (string, error) {
	endpoint := process.info.Proxy
	address := &url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(endpoint.Port)), User: url.UserPassword(endpoint.Username, endpoint.Password)}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = http.ProxyURL(address)
	transport.TLSHandshakeTimeout = 4 * time.Second
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for {
		if !process.running() {
			return "", errors.New("Mihomo 已退出，请检查内核版本和节点配置。")
		}
		ip, err := checkExitSites(ctx, client, probeTargets(process.probeURL, false), process.info.Expected)
		var retry *siteFailure
		if err != nil && ctx.Err() == nil && !errors.As(err, &retry) {
			return "", err
		}
		if ip != "" && process.running() && ctx.Err() == nil {
			return ip, nil
		}
		select {
		case <-ctx.Done():
			return "", errors.New("未能通过本地代理测得出口 IP，请检查代理、节点及网络。")
		case <-process.done:
			return "", errors.New("Mihomo 已退出，请检查内核版本和节点配置。")
		case <-time.After(350 * time.Millisecond):
		}
	}
}

func newProxyEndpoint() (*proxyEndpoint, error) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, errors.New("无法分配本地代理端口。")
	}
	port := listener.Addr().(*net.TCPAddr).Port
	_ = listener.Close()
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		return nil, errors.New("无法生成本地代理凭据。")
	}
	return &proxyEndpoint{port, "worknook", hex.EncodeToString(secret)}, nil
}

func coreEnvironment() []string {
	var environment []string
	for _, variable := range os.Environ() {
		key, _, _ := strings.Cut(variable, "=")
		key = strings.ToUpper(key)
		if key != "WORKNOOK_IDLE_ADAPTER" && !strings.HasPrefix(key, "CLASH_") && !strings.HasPrefix(key, "MIHOMO_") && key != "UNSAFE_PATHS" {
			environment = append(environment, variable)
		}
	}
	return environment
}

func makeConfig(req request, endpoint *proxyEndpoint, probeHost string) ([]byte, error) {
	return buildRouteConfig(req, endpoint, probeHost, req.System && runtime.GOOS == "windows")
}

func buildRouteConfig(req request, endpoint *proxyEndpoint, probeHost string, selector bool) ([]byte, error) {
	var proxies []map[string]any
	var selected string
	if req.Relay != "" {
		nodes, err := parseProxies([]byte(req.Text))
		if err != nil {
			return nil, err
		}
		found := false
		for i, node := range nodes {
			active := node["name"] == req.Relay
			if req.System {
				node, err = tunNode(node)
				if err != nil {
					if active {
						return nil, err
					}
					continue
				}
			}
			if active {
				found = true
				node["name"] = relayName
				if selector && len(nodes) > 1 {
					selected = nodeAlias(i)
					node["name"] = selected
				}
			} else {
				node["name"] = nodeAlias(i)
			}
			node["udp"] = false
			proxies = append(proxies, node)
		}
		if !found {
			return nil, errors.New("所选中转节点已不在订阅中。")
		}
	}
	outbound := relayName
	if e := req.Exit; e != nil {
		outbound = exitName
		proxy := map[string]any{"name": exitName, "type": "socks5", "server": e.Server, "port": e.Port, "udp": false}
		switch e.Protocol {
		case "http", "https":
			proxy["type"] = "http"
			proxy["tls"] = e.Protocol == "https"
		case "", "socks5":
		default:
			return nil, errors.New("不支持的静态出口协议。")
		}
		if e.Username != "" || e.Password != "" {
			proxy["username"], proxy["password"] = e.Username, e.Password
		}
		if len(proxies) > 0 {
			proxy["dialer-proxy"] = relayName
		}
		proxies = append(proxies, proxy)
	}
	if len(proxies) == 0 {
		return nil, errors.New("请至少选择一个静态出口或中转节点。")
	}
	rules := []string{"DOMAIN," + probeHost + "," + outbound,
		"DOMAIN,localhost,DIRECT", "DOMAIN-SUFFIX,local,DIRECT", "DOMAIN-SUFFIX,lan,DIRECT",
		"IP-CIDR,127.0.0.0/8,DIRECT,no-resolve", "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
		"IP-CIDR,172.16.0.0/12,DIRECT,no-resolve", "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
		"IP-CIDR,169.254.0.0/16,DIRECT,no-resolve", "IP-CIDR6,::1/128,DIRECT,no-resolve",
		"IP-CIDR6,fc00::/7,DIRECT,no-resolve", "IP-CIDR6,fe80::/10,DIRECT,no-resolve"}
	bypass, err := bypassRules(req.Bypass)
	if err != nil {
		return nil, err
	}
	if !req.System && probeHost == "api.ipify.org" {
		rules = append(rules, "DOMAIN,icanhazip.com,"+outbound, "IP-CIDR,1.1.1.1/32,"+outbound+",no-resolve", "IP-CIDR,1.0.0.1/32,"+outbound+",no-resolve")
	}
	rules = append(rules, bypass...)
	if req.System {
		apps, err := applicationRules(req.Apps, runtime.GOOS)
		if err != nil {
			return nil, err
		}
		if len(bypass)+len(apps) > whitelistLimit {
			return nil, errors.New("直连白名单最多 500 条。")
		}
		rules = append(rules, apps...)
	}
	if req.ChinaDirect {
		rules = append(rules, "GEOSITE,cn,DIRECT", "GEOIP,CN,DIRECT,no-resolve")
	}
	rules = append(rules, "MATCH,"+outbound)
	dns := map[string]any{"enable": false}
	if runtime.GOOS == "darwin" && req.Relay != "" && !req.System {
		dns = map[string]any{"enable": true, "ipv6": false, "enhanced-mode": "redir-host", "nameserver": []string{"system"}, "proxy-server-nameserver": []string{directResolver}}
	}
	config := map[string]any{
		"port": endpoint.Port, "allow-lan": false, "bind-address": "127.0.0.1",
		"authentication": []string{endpoint.Username + ":" + endpoint.Password},
		"mode":           "rule", "log-level": "silent", "find-process-mode": "off",
		"tun": map[string]bool{"enable": false}, "dns": dns,
		"profile":         map[string]bool{"store-selected": false, "store-fake-ip": false},
		"geo-auto-update": false, "tcp-concurrent": true, "unified-delay": runtime.GOOS != "windows", "geodata-mode": false, "proxies": proxies, "rules": rules,
	}
	if selected != "" {
		// Stable aliases allow changing the dialer of a static exit without
		// recreating the adapter. Only whitelisted nodes reach the selector.
		names := []string{selected}
		for _, p := range proxies {
			name := p["name"].(string)
			if name != selected && name != exitName {
				names = append(names, name)
			}
		}
		config["proxy-groups"] = []any{map[string]any{"name": relayName, "type": "select", "proxies": names}}
	}
	return json.Marshal(config)
}

const whitelistLimit = 500

var whitelistWildcardPattern = regexp.MustCompile(`^[a-z0-9.*?-]{1,253}$`)

type networkBypassEntry struct {
	value string
	rule  string
}

func parseNetworkBypass(text string) ([]networkBypassEntry, error) {
	var entries []networkBypassEntry
	seen := make(map[string]bool)
	for raw := range strings.SplitSeq(text, "\n") {
		value := strings.TrimSpace(raw)
		if value == "" {
			continue
		}
		value = strings.ToLower(value)
		prefix, err := netip.ParsePrefix(value)
		if err != nil {
			if ip, err := netip.ParseAddr(value); err == nil && ip.Zone() == "" {
				prefix = netip.PrefixFrom(ip, ip.BitLen())
			}
		}
		if prefix.IsValid() && prefix.Bits() == 0 {
			return nil, errors.New("直连白名单不能包含覆盖全部地址的网段。")
		}
		var entry networkBypassEntry
		if prefix.IsValid() {
			prefix = prefix.Masked()
			kind := "IP-CIDR"
			if prefix.Addr().Is6() {
				kind = "IP-CIDR6"
			}
			entry = networkBypassEntry{prefix.String(), kind + "," + prefix.String() + ",DIRECT,no-resolve"}
			if prefix.Bits() == prefix.Addr().BitLen() {
				entry.value = prefix.Addr().String()
			}
		} else {
			domain := strings.TrimSuffix(strings.TrimLeft(value, "."), ".")
			if strings.HasPrefix(domain, "*.") || strings.HasPrefix(domain, "+.") {
				domain = strings.TrimLeft(domain, "*+.")
			}
			if validBypassDomain(domain) {
				entry = networkBypassEntry{domain, "DOMAIN-SUFFIX," + domain + ",DIRECT"}
			} else if whitelistWildcardPattern.MatchString(domain) && strings.ContainsAny(domain, "*?") {
				tail := domain[strings.LastIndexAny(domain, "*?")+1:]
				if !strings.HasPrefix(tail, ".") || !validBypassDomain(tail[1:]) {
					return nil, errors.New("通配符后需要固定的完整域名，例如 api*.example.com。")
				}
				entry = networkBypassEntry{domain, "DOMAIN-WILDCARD," + domain + ",DIRECT"}
			} else {
				return nil, errors.New("无法识别白名单中的域名、IP 或网段。")
			}
		}
		if !seen[entry.rule] {
			seen[entry.rule] = true
			entries = append(entries, entry)
			if len(entries) > whitelistLimit {
				return nil, errors.New("直连白名单最多 500 条。")
			}
		}
	}
	return entries, nil
}

func validBypassDomain(domain string) bool {
	return strings.Contains(domain, ".") && !strings.HasSuffix(domain, ".") && len(domain) <= 253 && hostPattern.MatchString(domain)
}

func bypassRules(text string) ([]string, error) {
	entries, err := parseNetworkBypass(text)
	if err != nil {
		return nil, err
	}
	rules := make([]string, 0, len(entries))
	for _, entry := range entries {
		rules = append(rules, entry.rule)
	}
	return rules, nil
}
