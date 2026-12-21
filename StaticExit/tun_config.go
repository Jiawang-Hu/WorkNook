package main

import (
	"encoding/json"
	"errors"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"runtime"
	"strings"
	"unicode"
	"unicode/utf8"
)

const tunVersion = "v1.19.35"
const directResolver = "https://223.5.5.5/dns-query#DIRECT"
const tunRange = "198.19.0.1/16"

var tunNetwork = netip.MustParsePrefix("198.19.0.0/16")

// A privileged core only receives data from this schema. In particular,
// subscriptions cannot turn on controllers, providers, local file options or hooks.
var tunNodeOptions = map[string]string{
	"name": "", "type": "", "server": "", "port": "", "ports": "", "mport": "", "hop-interval": "", "encryption": "", "ech-opts": "enable config query-server-name", "cipher": "", "password": "", "username": "", "uuid": "",
	"alterId": "", "security": "", "tls": "", "servername": "", "sni": "", "network": "", "flow": "", "client-fingerprint": "", "fingerprint": "",
	"alpn": "", "tfo": "", "fast-open": "", "congestion-controller": "", "udp-relay-mode": "", "udp-over-tcp": "", "udp-over-tcp-version": "",
	"protocol": "", "protocol-param": "", "obfs": "", "obfs-param": "", "obfs-password": "", "auth": "", "auth-str": "", "up": "", "down": "",
	"ip-version": "", "packet-encoding": "", "authentication-timeout": "", "heartbeat-interval": "", "reduce-rtt": "", "disable-sni": "",
	"skip-cert-verify": "", "udp": "-", "xudp": "-", "dialer-proxy": "-", "interface-name": "-", "routing-mark": "-",
	"reality-opts": "public-key short-id support-x25519mlkem768", "ws-opts": "path headers max-early-data early-data-header-name v2ray-http-upgrade v2ray-http-upgrade-fast-open",
	"http-opts": "method path headers", "h2-opts": "host path", "grpc-opts": "grpc-service-name grpc-user-agent",
	"smux": "enabled protocol max-connections min-streams max-streams padding statistics only-tcp", "headers": "*",
	"plugin": "", "plugin-opts": "mode host path headers tls mux servername password version fingerprint",
	"idle-session-check-interval": "", "idle-session-timeout": "", "min-idle-session": "",
}

func tunNode(proxy map[string]any) (map[string]any, error) {
	if proxy["type"] == "wireguard" {
		return nil, errors.New("当前中转节点包含系统模式不支持的 WireGuard 配置。")
	}
	if name, ok := proxy["plugin"]; ok && name != "obfs" && name != "v2ray-plugin" && name != "shadow-tls" {
		return nil, errors.New("当前中转节点包含系统模式不支持的插件。")
	}
	return restrictTunOptions(proxy, tunNodeOptions)
}

func restrictTunOptions(fields map[string]any, schema map[string]string) (map[string]any, error) {
	clean := make(map[string]any, len(fields))
	for key, value := range fields {
		shape, allowed := schema[key]
		if !allowed {
			return nil, errors.New("当前节点包含系统模式不支持的选项。")
		}
		if shape == "-" {
			continue
		}
		if shape != "" {
			object, ok := value.(map[string]any)
			if !ok {
				return nil, errors.New("中转节点选项格式无效。")
			}
			if shape == "*" {
				for _, value := range object {
					if !tunScalar(value) {
						return nil, errors.New("中转节点请求头格式无效。")
					}
				}
				clean[key] = object
				continue
			}
			nested := make(map[string]string)
			for _, field := range strings.Fields(shape) {
				nested[field] = ""
			}
			if _, ok := nested["headers"]; ok {
				nested["headers"] = "*"
			}
			safe, err := restrictTunOptions(object, nested)
			if err != nil {
				return nil, err
			}
			clean[key] = safe
			continue
		}
		if !tunScalar(value) {
			return nil, errors.New("中转节点选项格式无效。")
		}
		clean[key] = value
	}
	return clean, nil
}

func tunScalar(value any) bool {
	switch v := value.(type) {
	case string, bool, int, uint64, int64, float64:
		return true
	case []any:
		for _, item := range v {
			if _, ok := item.(string); !ok {
				return false
			}
		}
		return true
	}
	return false
}

func normalizeApplicationPaths(paths []string, platform string) ([]string, error) {
	apps := make([]string, 0, len(paths))
	seen := make(map[string]bool)
	for _, raw := range paths {
		value := strings.TrimSpace(raw)
		if len(value) > 1024 || strings.ContainsRune(value, ',') || strings.ContainsFunc(value, unicode.IsControl) || !utf8.ValidString(value) || value == "" {
			return nil, errors.New("应用白名单包含无效路径。")
		}
		switch platform {
		case "darwin":
			value = strings.TrimRight(value, "/")
			if !strings.HasPrefix(value, "/") || path.Clean(value) != value {
				return nil, errors.New("请选择 macOS 应用的绝对路径。")
			}
			if !strings.HasSuffix(strings.ToLower(value), ".app") {
				return nil, errors.New("请选择一个 macOS .app 应用。")
			}
		case "windows":
			if !windowsAppPattern.MatchString(value) {
				return nil, errors.New("请选择一个 Windows .exe 应用。")
			}
		default:
			return nil, errors.New("当前平台不支持应用直连。")
		}
		if !seen[value] {
			seen[value] = true
			apps = append(apps, value)
			if len(apps) > whitelistLimit {
				return nil, errors.New("直连白名单最多 500 条。")
			}
		}
	}
	return apps, nil
}

func applicationRules(paths []string, platform string) ([]string, error) {
	apps, err := normalizeApplicationPaths(paths, platform)
	if err != nil {
		return nil, err
	}
	var rules []string
	for _, app := range apps {
		pattern := "^" + regexp.QuoteMeta(app) + "/"
		if platform == "windows" {
			pattern = "(?i)^" + regexp.QuoteMeta(app) + "$"
		}
		rules = append(rules, "PROCESS-PATH-REGEX,"+pattern+",DIRECT")
	}
	return rules, nil
}

func normalizedBypass(req request, platform string) (map[string]any, error) {
	entries, err := parseNetworkBypass(req.Bypass)
	if err != nil {
		return nil, err
	}
	apps, err := normalizeApplicationPaths(req.Apps, platform)
	if err != nil {
		return nil, err
	}
	if len(entries)+len(apps) > whitelistLimit {
		return nil, errors.New("直连白名单最多 500 条。")
	}
	values := make([]string, 0, len(entries))
	for _, entry := range entries {
		values = append(values, entry.value)
	}
	return map[string]any{"bypass": strings.Join(values, "\n"), "apps": apps}, nil
}

var windowsAppPattern = regexp.MustCompile(`(?i)^[a-z]:\\[^\r\n]+\.exe$`)

func systemConfig(req request, device, probeHost string) ([]byte, error) {
	req.System = true
	if req.Exit != nil {
		if err := req.Exit.validate(); err != nil {
			return nil, err
		}
	}
	// Rebuild the privileged configuration from fields, never forward an arbitrary YAML document.
	base, err := makeConfig(req, &proxyEndpoint{}, probeHost)
	if err != nil {
		return nil, err
	}
	var document map[string]any
	if err := json.Unmarshal(base, &document); err != nil {
		return nil, err
	}
	delete(document, "port")
	delete(document, "authentication")
	document["ipv6"] = true
	document["find-process-mode"] = "strict"
	dnsMode := "native"
	if runtime.GOOS == "windows" {
		dnsMode = "hijack"
	}
	document["tun"] = map[string]any{
		"enable": true, "device": device, "stack": "mixed", "auto-route": true, "auto-detect-interface": true,
		"strict-route": true, "dns-mode": dnsMode, "dns-hijack": []string{"any:53", "tcp://any:53"},
		"inet6-address": []string{"fd3e:2a7c:8b12::1/126"},
	}
	outbound := relayName
	if req.Exit != nil {
		outbound = exitName
	}
	baseRules := document["rules"].([]any)
	policy := make(map[string][]string)
	directDNS := []string{directResolver}
	if req.ChinaDirect {
		policy["geosite:cn"] = directDNS
	}
	for _, rule := range baseRules {
		if domain, ok := strings.CutPrefix(rule.(string), "DOMAIN-SUFFIX,"); ok {
			domain = strings.TrimSuffix(domain, ",DIRECT")
			if strings.Contains(domain, ".") {
				policy["+."+domain] = directDNS
			}
		}
	}
	dns := map[string]any{
		"enable": true, "ipv6": false, "enhanced-mode": "fake-ip", "fake-ip-range": tunRange, "fake-ip-ttl": 4,
		"fake-ip-filter":          []string{"localhost", "+.local", "+.lan", "+.home.arpa"},
		"default-nameserver":      []string{"223.5.5.5", "1.1.1.1"},
		"proxy-server-nameserver": directDNS,
		"direct-nameserver":       directDNS,
		"nameserver":              []string{"https://1.1.1.1/dns-query#" + outbound},
	}
	if len(policy) > 0 {
		dns["nameserver-policy"] = policy
	}
	document["dns"] = dns
	// No private process exception for verification. The TUN probe must
	// see the same rules as an ordinary application on this Mac.
	rules := []any{}
	if runtime.GOOS == "windows" {
		probeProcess := "WorkNookStaticExit.exe"
		for _, address := range append(probeTargets("https://"+probeHost+"/", true), systemWebURL) {
			endpoint, _ := url.Parse(address)
			rules = append(rules, "AND,((DOMAIN,"+endpoint.Hostname()+"),(PROCESS-NAME,"+probeProcess+")),"+outbound)
		}
	} else {
		if len(req.Apps) == 0 {
			document["find-process-mode"] = "off"
		}
		dns["listen"] = "127.0.0.1:0"
		dns["respect-rules"] = true
		dns["default-nameserver"] = []string{"223.5.5.5"}
		dns["nameserver"] = []string{"https://1.1.1.1/dns-query"}
		delete(dns, "direct-nameserver")
	}
	rules = append(rules, baseRules[1:len(baseRules)-1]...)
	rules = append(rules, "NETWORK,UDP,REJECT", "IP-CIDR6,::/0,REJECT,no-resolve", baseRules[len(baseRules)-1])
	document["rules"] = rules
	return json.Marshal(document)
}
