package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

type exit struct {
	Name     string `json:"name"`
	Protocol string `json:"protocol"`
	Server   string `json:"server"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
	Expected string `json:"expected"`
	Expires  string `json:"expires"`
}

var hostPattern = regexp.MustCompile(`(?i)^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$`)

func validHost(host string) bool {
	ip, err := netip.ParseAddr(host)
	return (err == nil && ip.Zone() == "") || (len(host) <= 253 && hostPattern.MatchString(host))
}

func (e *exit) validate() error {
	e.Server = strings.Trim(strings.TrimSpace(e.Server), "[]")
	legacy := e.Protocol == ""
	if legacy {
		e.Protocol = "socks5"
	}
	switch e.Protocol {
	case "socks5", "http", "https":
	default:
		return errors.New("请选择 SOCKS5、HTTP 或 HTTPS 代理。")
	}
	e.Name = strings.TrimSpace(e.Name)
	e.Expected = strings.TrimSpace(e.Expected)
	if !validHost(e.Server) || e.Port < 1 || e.Port > 65535 {
		return errors.New("请检查代理地址和端口。")
	}
	if e.Name == "" {
		e.Name = e.Server
	}
	if len(e.Name) > 512 || len(e.Username) > 255 || len(e.Password) > 255 {
		return errors.New("代理名称、账号或密码过长。")
	}
	if legacy && e.Expected == "" {
		if ip, err := netip.ParseAddr(e.Server); err == nil && ip.IsGlobalUnicast() && !ip.IsPrivate() {
			e.Expected = ip.Unmap().String()
		}
	}
	if e.Expected != "" {
		ip, err := netip.ParseAddr(e.Expected)
		if err != nil || ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() {
			return errors.New("预期出口请填写公网 IP 地址。")
		}
		e.Expected = ip.Unmap().String()
	}
	if e.Expires != "" {
		if _, err := time.Parse(time.DateOnly, e.Expires); err != nil {
			return errors.New("到期日应采用 YYYY-MM-DD 格式。")
		}
	}
	return nil
}

func readCSV(text string) ([]exit, error) {
	if len(text) > maxDocument {
		return nil, limitError("CSV")
	}
	if !utf8.ValidString(text) {
		return nil, errors.New("请将 CSV 另存为 UTF-8。")
	}
	reader := csv.NewReader(strings.NewReader(strings.TrimPrefix(text, "\ufeff")))
	reader.FieldsPerRecord = -1
	header, err := reader.Read()
	if err != nil {
		return nil, errors.New("无法读取 CSV 表头。")
	}
	columns := make(map[string]int)
	for index, value := range header {
		columns[strings.ToLower(strings.TrimSpace(value))] = index
	}
	for _, field := range []string{"ip:port", "username", "password"} {
		if _, ok := columns[field]; !ok {
			return nil, errors.New("CSV 需要 ip:port、username 和 password 列。")
		}
	}
	var rows []exit
	for {
		record, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil || len(rows) == 1000 {
			return nil, errors.New("CSV 包含格式错误，或超过 1,000 条出口。")
		}
		if len(record) > len(header) || columns["ip:port"] >= len(record) || columns["username"] >= len(record) || columns["password"] >= len(record) {
			return nil, fmt.Errorf("CSV 第 %d 条列数与表头不符。", len(rows)+1)
		}
		field := func(name string) string {
			if i, ok := columns[name]; ok && i < len(record) {
				return record[i]
			}
			return ""
		}
		address := strings.TrimSpace(field("ip:port"))
		separator := strings.LastIndexByte(address, ':')
		if separator < 1 {
			return nil, fmt.Errorf("CSV 第 %d 条缺少代理地址或端口。", len(rows)+1)
		}
		number, err := strconv.Atoi(strings.TrimSpace(address[separator+1:]))
		if err != nil {
			return nil, fmt.Errorf("CSV 第 %d 条端口无效。", len(rows)+1)
		}
		expires := strings.TrimSpace(field("expired"))
		// Providers often include a time of day. The library compares calendar days.
		if len(expires) >= 10 {
			expires = expires[:10]
		}
		if _, err := time.Parse(time.DateOnly, expires); err != nil {
			expires = ""
		}
		row := exit{Server: address[:separator], Port: number, Name: field("remark"), Username: field("username"), Password: field("password"), Expected: field("expected"), Expires: expires}
		if err := row.validate(); err != nil {
			return nil, fmt.Errorf("CSV 第 %d 条出口无效，%w", len(rows)+1, err)
		}
		rows = append(rows, row)
	}
	if len(rows) == 0 {
		return nil, errors.New("CSV 没有出口记录。")
	}
	return rows, nil
}

type node struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type usage struct {
	Used  int64 `json:"used"`
	Total int64 `json:"total"`
	Until int64 `json:"until"`
}

type subscription struct {
	Name  string `json:"name,omitempty"`
	Text  string `json:"text"`
	Nodes []node `json:"nodes"`
	Usage *usage `json:"usage,omitempty"`
}

func subscriptionURL(raw string) (*url.URL, error) {
	address, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (address.Scheme != "http" && address.Scheme != "https") || address.Hostname() == "" || address.User != nil || address.Fragment != "" {
		return nil, errors.New("请填写有效的 HTTP 或 HTTPS 订阅链接。")
	}
	return address, nil
}

func httpsURL(raw string) (*url.URL, error) {
	address, err := url.Parse(raw)
	if err != nil || address.Scheme != "https" || address.Hostname() == "" || address.User != nil || address.Fragment != "" {
		return nil, errors.New("请使用 HTTPS 订阅链接，或导入 YAML 文件。")
	}
	return address, nil
}

func readSubscription(ctx context.Context, req request) (subscription, error) {
	data := []byte(req.Text)
	var quota *usage
	var name string
	if req.URL != "" {
		var err error
		data, quota, name, err = downloadSubscription(ctx, req.URL, false)
		if err != nil {
			return subscription{}, err
		}
	}
	if name == "" && req.Filename != "" {
		name = safeSubscriptionName(req.Filename, true)
	}
	proxies, err := parseProxyDocument(data, true)
	if err != nil {
		return subscription{}, err
	}
	// Keep node definitions only. Imported listeners, DNS and rules never run.
	clean, err := yaml.Marshal(map[string]any{"proxies": proxies})
	if err != nil || len(clean) > maxDocument {
		return subscription{}, errors.New("无法保存订阅节点，或整理后的配置超过 16 MB。")
	}
	nodes := make([]node, 0, len(proxies))
	for _, proxy := range proxies {
		nodes = append(nodes, node{proxy["name"].(string), proxy["type"].(string)})
	}
	return subscription{Name: name, Text: string(clean), Nodes: nodes, Usage: quota}, nil
}

func safeSubscriptionName(value string, stripExtension bool) string {
	if len(value) > 4096 || !utf8.ValidString(value) {
		return ""
	}
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, value)
	value = strings.Join(strings.Fields(value), " ")
	if stripExtension {
		for _, extension := range []string{".yaml", ".yml"} {
			if strings.HasSuffix(strings.ToLower(value), extension) {
				value = value[:len(value)-len(extension)]
				break
			}
		}
	}
	if runes := []rune(value); len(runes) > 80 {
		value = string(runes[:80])
	}
	return strings.TrimSpace(value)
}

func subscriptionDisplayName(header http.Header, address *url.URL) string {
	title := strings.TrimSpace(header.Get("Profile-Title"))
	if len(title) >= 7 && strings.EqualFold(title[:7], "base64:") {
		encoded := strings.TrimSpace(title[7:])
		if decoded, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(encoded, "=")); err == nil {
			title = string(decoded)
		} else {
			title = ""
		}
	}
	if name := safeSubscriptionName(title, true); name != "" {
		return name
	}
	if _, values, err := mime.ParseMediaType(header.Get("Content-Disposition")); err == nil {
		filename := strings.ReplaceAll(values["filename"], `\`, "/")
		if name := safeSubscriptionName(filename[strings.LastIndex(filename, "/")+1:], true); name != "" {
			return name
		}
	}
	// The URL path and query may contain subscription credentials.
	if name := safeSubscriptionName(address.Hostname(), false); name != "" {
		return name
	}
	return "新订阅"
}

func downloadSubscription(ctx context.Context, raw string, metadataOnly bool) ([]byte, *usage, string, error) {
	address, err := subscriptionURL(raw)
	if err != nil {
		return nil, nil, "", err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address.String(), nil)
	if err != nil {
		return nil, nil, "", errors.New("订阅链接无效。")
	}
	request.Header.Set("User-Agent", "clash.meta StaticExitManager/0.3")
	transport := &http.Transport{TLSHandshakeTimeout: 5 * time.Second}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 25 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("too many redirects")
		}
		req.Header.Del("Referer")
		if via[len(via)-1].URL.Scheme == "https" && req.URL.Scheme != "https" {
			return errors.New("insecure redirect")
		}
		_, err := subscriptionURL(req.URL.String())
		return err
	}}
	result, err := client.Do(request)
	if err != nil {
		return nil, nil, "", errors.New("无法下载订阅，请检查网络或链接。")
	}
	defer result.Body.Close()
	if result.StatusCode != http.StatusOK {
		return nil, nil, "", fmt.Errorf("订阅服务器返回 HTTP %d。", result.StatusCode)
	}
	quota := subscriptionUsage(strings.Join(result.Header.Values("Subscription-Userinfo"), ";"))
	name := subscriptionDisplayName(result.Header, address)
	if metadataOnly {
		return nil, quota, name, nil
	}
	data, err := io.ReadAll(io.LimitReader(result.Body, maxDocument+1))
	if err != nil {
		return nil, nil, "", errors.New("读取订阅失败。")
	}
	return data, quota, name, nil
}

func subscriptionUsage(header string) *usage {
	if len(header) > 8192 {
		return nil
	}
	values := map[string]int64{}
	seen := map[string]bool{}
	for part := range strings.SplitSeq(header, ";") {
		key, raw, found := strings.Cut(part, "=")
		key = strings.ToLower(strings.TrimSpace(key))
		switch key {
		case "upload", "download", "total", "expire":
		default:
			continue
		}
		if seen[key] {
			delete(values, key)
			continue
		}
		seen[key] = true
		if n, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 62); found && err == nil && n >= 0 {
			if key != "expire" || (n >= 946684800 && n <= 4102444800) {
				values[key] = n
			}
		}
	}
	if len(values) == 0 {
		return nil
	}
	result := &usage{Used: -1, Total: -1, Until: values["expire"]}
	if upload, present := values["upload"]; present {
		if download, present := values["download"]; present {
			result.Used = upload + download
		}
	}
	if total, present := values["total"]; present {
		result.Total = total
	}
	return result
}

var informationalNode = regexp.MustCompile(`(?i)剩余|重置|到期|官网|发布页|全红|流量|套餐|expire|traffic|remaining|reset|website|[0-9]+(\.[0-9]+)?\s*[KMGT]i?B\s*[|/]`)

func parseProxies(data []byte) ([]map[string]any, error) {
	return parseProxyDocument(data, false)
}

// Existing subscriptions may contain metadata nodes or options accepted by a previous build.
func parseProxyDocument(data []byte, importing bool) ([]map[string]any, error) {
	if len(data) > maxDocument {
		return nil, limitError("YAML")
	}
	var document struct {
		Proxies []map[string]any `yaml:"proxies"`
	}
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	if !utf8.Valid(data) || decoder.Decode(&document) != nil || decoder.Decode(new(any)) != io.EOF {
		return nil, errors.New("请导入包含 proxies 列表的 Clash/Mihomo YAML。")
	}
	if len(document.Proxies) > 3000 {
		return nil, errors.New("订阅超过 3,000 个节点。")
	}
	seen := make(map[string]bool)
	var proxies []map[string]any
	for index, p := range document.Proxies {
		kind, _ := p["type"].(string)
		switch kind {
		case "direct", "reject", "compatible":
			continue
		case "ss", "ssr", "vmess", "vless", "trojan", "hysteria", "hysteria2", "tuic", "socks5", "http", "anytls", "wireguard":
		default:
			return nil, fmt.Errorf("第 %d 个节点使用了不支持的协议。", index+1)
		}
		name, _ := p["name"].(string)
		if importing && (name == "静态IP出口" || name == "静态IP机场中转" || informationalNode.MatchString(name)) {
			continue
		}
		host, _ := p["server"].(string)
		port, err := strconv.Atoi(fmt.Sprint(p["port"]))
		if strings.TrimSpace(name) == "" || len(name) > 512 || !validHost(host) || err != nil || port < 1 || port > 65535 {
			return nil, fmt.Errorf("第 %d 个节点的名称、服务器或端口无效。", index+1)
		}
		if seen[name] {
			return nil, errors.New("订阅中存在同名节点，请先为节点改名。")
		}
		seen[name] = true
		p["port"] = port
		for _, key := range []string{"dialer-proxy", "interface-name", "routing-mark", "ca", "private-key-path", "client-fingerprint-file"} {
			delete(p, key)
		}
		// Keep only an explicit, per-relay boolean. Never infer this from a failed handshake.
		if _, ok := p["skip-cert-verify"].(bool); !ok || ((kind == "socks5" || kind == "http") && p["tls"] != true) {
			delete(p, "skip-cert-verify")
		}
		if version, exists := p["ip-version"]; importing && exists {
			switch version {
			case "dual", "ipv4", "ipv6", "ipv4-prefer", "ipv6-prefer":
			default:
				return nil, fmt.Errorf("第 %d 个节点的 ip-version 无效。", index+1)
			}
		}
		if importing && kind != "wireguard" {
			if _, err := tunNode(p); err != nil {
				return nil, fmt.Errorf("第 %d 个节点包含不支持的字段或插件。", index+1)
			}
		}
		proxies = append(proxies, p)
	}
	if len(proxies) == 0 {
		return nil, errors.New("订阅没有可用的 Clash/Mihomo 节点。")
	}
	return proxies, nil
}
