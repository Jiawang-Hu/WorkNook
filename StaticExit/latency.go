package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const delayTarget = "http://cp.cloudflare.com/generate_204"
const latencyBatchSize = 256
const latencyBatchBudget = 96 * time.Second

var errDelayTimeout = errors.New("节点测速超时。")

type nodeLatency struct {
	Attempts int    `json:"attempts,omitempty"`
	TestedAt int64  `json:"testedAt,omitempty"`
	Name     string `json:"name"`
	Delay    uint16 `json:"delay,omitempty"`
	OK       bool   `json:"ok"`
	Timeout  bool   `json:"timeout,omitempty"`
}

// Keep measurements off the command loop so disconnect and route changes can preempt them.
type latencyJob struct {
	remote *request
	first  []nodeLatency
	cancel context.CancelFunc
	done   chan struct{}
	rows   []nodeLatency
	err    error
}

func (m *manager) stopLatency() {
	if job := m.latency; job != nil {
		if job.remote != nil {
			if m.tunnel != nil {
				_, _ = m.tunnel.send(context.Background(), tunnelCommand{Action: "cancelLatency"})
			}
		} else {
			job.cancel()
			<-job.done
		}
		m.latency = nil
	}
}

// Never store node names, addresses or credentials in the delay cache.
type delayRecord struct {
	Delay   uint16
	OK      bool
	Timeout bool
	Tested  time.Time
}

func delayCache(path string, req request, results []nodeLatency) []nodeLatency {
	if req.SubscriptionID == "" || !filepath.IsAbs(path) {
		return nil
	}
	key := sha256.Sum256([]byte(req.SubscriptionID))
	file := filepath.Join(path, "node-delays", hex.EncodeToString(key[:])+".json")
	saved, _ := readSettingsFile[map[string]delayRecord](file)
	if saved == nil && results == nil {
		return nil
	}
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil
	}
	byName := make(map[string]nodeLatency)
	for _, row := range results {
		byName[row.Name] = row
	}
	records := map[string]delayRecord{}
	var cached []nodeLatency
	now := time.Now().UTC()
	for _, node := range nodes {
		name := node["name"].(string)
		encoded, err := json.Marshal(node)
		if err != nil {
			continue
		}
		sum := sha256.Sum256(append([]byte("v6:"+delayTarget+"\n"), encoded...))
		id := hex.EncodeToString(sum[:])
		if row, ok := byName[name]; ok {
			records[id] = delayRecord{row.Delay, row.OK, row.Timeout, now}
		} else if saved != nil {
			row, ok := (*saved)[id]
			if !ok || row.Tested.IsZero() || row.Tested.After(now) || row.Delay > 5000 || row.OK != (row.Delay > 0) {
				continue
			}
			records[id] = row
			cached = append(cached, nodeLatency{TestedAt: row.Tested.UnixMilli(), Name: name, Delay: row.Delay, OK: row.OK, Timeout: row.Timeout})
		}
	}
	if results != nil {
		_ = writeSettingsFile(file, records)
	}
	return cached
}

// Keep the synchronous bridge on the same active/offline path as UI batches.
func (m *manager) measureNow(ctx context.Context, req request) ([]nodeLatency, error) {
	if _, err := m.beginLatency(ctx, req); err != nil {
		return nil, err
	}
	defer m.stopLatency()
	for {
		result, err := m.latencyResult()
		if err != nil {
			return nil, err
		}
		if complete, ok := result.(map[string]any); ok {
			return complete["rows"].([]nodeLatency), nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func (m *manager) beginLatency(ctx context.Context, req request) (any, error) {
	if m.current != nil && m.current.running() && m.current.source != req.Text {
		return nil, errors.New("订阅与当前连接不一致，请重新应用所选订阅。")
	}
	if m.tunnel == nil || runtime.GOOS != "darwin" {
		return m.startLatency(req), nil
	}
	m.stopLatency()
	if _, err := m.tunnel.send(ctx, tunnelCommand{Action: "startLatency", Route: request{Relay: req.Relay}}); err != nil {
		return nil, err
	}
	m.latency = &latencyJob{remote: &req}
	return map[string]any{"cached": delayCache(m.cache, req, nil)}, nil
}

func (m *manager) startLatency(req request) any {
	m.stopLatency()
	selection := req.Action == "startSelectionLatency"
	var ctx context.Context
	var cancel context.CancelFunc
	if selection {
		ctx, cancel = context.WithCancel(context.Background())
	} else {
		ctx, cancel = context.WithTimeout(context.Background(), latencyBatchBudget)
	}
	job := &latencyJob{cancel: cancel, done: make(chan struct{})}
	m.latency = job
	cached := delayCache(m.cache, req, nil)
	active := m.current
	go func() {
		defer close(job.done)
		defer cancel()
		// Measure the candidate in a separate core until the new route is selected.
		live := !selection && active != nil && active.control != nil && active.running()
		if live {
			job.rows, job.err = active.measure(ctx, req)
		} else {
			job.rows, job.err = m.measureNodes(ctx, req, delayTarget)
		}
		if job.err == nil && ctx.Err() == nil && m.cache != "" {
			m.saveMeasurements(req, job.rows, live)
		}
	}()
	if len(cached) > 0 {
		return map[string]any{"cached": cached}
	}
	return true
}

func (m *manager) latencyResult() (any, error) {
	job := m.latency
	if job == nil {
		return nil, errors.New("测速已结束。")
	}
	if job.remote != nil {
		reply, err := m.tunnel.send(context.Background(), tunnelCommand{Action: "latencyResult"})
		if err == nil && reply.Pending {
			return map[string]bool{"pending": true}, nil
		}
		// A previously installed worker supports only one pass and returns no
		// attempt count. Reuse its live controller, never a second TUN.
		// It only supports one or all. Limit a repeat to two 16-node waves.
		if err == nil && len(job.first) == 0 && len(reply.Rows) > 0 && len(reply.Rows) <= 32 && reply.Rows[0].Attempts == 0 {
			missing := failedDelays(reply.Rows)
			if len(missing) > 0 {
				relay := ""
				if len(missing) == 1 {
					relay = reply.Rows[missing[0]].Name
				}
				if _, err = m.tunnel.send(context.Background(), tunnelCommand{Action: "startLatency", Route: request{Relay: relay}}); err == nil {
					job.first = reply.Rows
					return map[string]bool{"pending": true}, nil
				}
			}
		}
		m.latency = nil
		if err == nil {
			if len(job.first) > 0 {
				mergeDelayRetry(job.first, reply.Rows)
				reply.Rows = job.first
			}
			m.saveMeasurements(*job.remote, reply.Rows, true)
		}
		return map[string]any{"rows": reply.Rows}, err
	}
	select {
	case <-job.done:
		m.latency = nil
		return map[string]any{"rows": job.rows}, job.err
	default:
		return map[string]bool{"pending": true}, nil
	}
}

// The temporary core must reach relay hosts directly, even when another core
// owns the system DNS resolver and routes traffic through its fake-IP space.
func delayConfig(selected []map[string]any, address, secret, device string) ([]byte, error) {
	config := map[string]any{
		"external-controller": address, "secret": secret, "allow-lan": false,
		"log-level": "silent", "mode": "rule", "proxies": selected, "rules": []string{"MATCH,REJECT"},
		"profile":       map[string]bool{"store-selected": false, "store-fake-ip": false},
		"unified-delay": true, "tcp-concurrent": true, "geo-auto-update": false,
		"tun": map[string]bool{"enable": false}, "find-process-mode": "off",
	}
	if device != "" {
		resolver := []string{directResolver}
		config["interface-name"] = device
		config["ipv6"] = false
		config["dns"] = map[string]any{
			"enable": true, "listen": "127.0.0.1:0", "ipv6": false,
			"enhanced-mode": "redir-host", "respect-rules": true,
			"default-nameserver": resolver, "nameserver": resolver,
			"proxy-server-nameserver": resolver, "direct-nameserver": resolver,
		}
		config["rules"] = []string{"MATCH,DIRECT"}
	}
	return json.Marshal(config)
}

func delayInterface(ctx context.Context) (string, error) {
	if runtime.GOOS != "darwin" {
		return "", nil
	}
	check, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	output, err := exec.CommandContext(check, "/sbin/route", "-n", "get", "default").Output()
	match := regexp.MustCompile(`(?m)^\s*interface:\s*(en[0-9]{1,3}|utun[0-9]+)\s*$`).FindSubmatch(output)
	if err == nil && match != nil {
		device := string(match[1])
		if strings.HasPrefix(device, "en") {
			return device, nil
		}
		// WorkNook's TUN may own the unscoped route. Resolve its physical
		// uplink afresh so changing Wi-Fi does not reuse a stale interface.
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

func nodeAlias(index int) string { return "WorkNook-Node-" + strconv.Itoa(index) }

func (p *coreProcess) measure(ctx context.Context, req request) ([]nodeLatency, error) {
	if req.Text == "" || req.Text != p.source {
		return nil, errors.New("当前内核尚未加载所选订阅。")
	}
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil, err
	}
	var aliases []string
	var rows []nodeLatency
	for i, node := range nodes {
		name := node["name"].(string)
		if req.Relay != "" && name != req.Relay {
			continue
		}
		alias := nodeAlias(i)
		if name == p.info.Relay {
			alias = relayName
		}
		aliases = append(aliases, alias)
		rows = append(rows, nodeLatency{Name: name})
	}
	if len(rows) == 0 || len(rows) > latencyBatchSize {
		return nil, errors.New("请选择 1 至 256 个订阅节点。")
	}
	client := p.control.client()
	defer client.CloseIdleConnections()
	return probeDelays(ctx, p, client, "http://localhost", "", delayTarget, aliases, rows)
}

func (m *manager) measureNodes(ctx context.Context, req request, target string) ([]nodeLatency, error) {
	if !filepath.IsAbs(m.core) {
		return nil, errors.New("请先选择 Mihomo 可执行文件。")
	}
	proxies, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil, err
	}
	var selected []map[string]any
	var aliases []string
	var results []nodeLatency
	for _, proxy := range proxies {
		name := proxy["name"].(string)
		if req.Relay != "" && name != req.Relay {
			continue
		}
		alias := nodeAlias(len(aliases))
		aliases = append(aliases, alias)
		results = append(results, nodeLatency{Name: name})
		proxy["name"] = alias
		selected = append(selected, proxy)
	}
	if len(selected) > latencyBatchSize && req.Action != "startSelectionLatency" {
		return nil, errors.New("单次最多可测速 256 个节点。")
	}
	if len(selected) == 0 {
		return nil, errors.New("所选中转节点已不在订阅中。")
	}
	device, err := delayInterface(ctx)
	if err != nil {
		return nil, err
	}
	parent := ""
	if runtime.GOOS == "darwin" {
		parent = "/tmp"
	}
	dir, err := os.MkdirTemp(parent, "worknook-node-test-")
	if err != nil {
		return nil, errors.New("无法创建测速目录。")
	}
	defer os.RemoveAll(dir)
	var address, secret string
	if runtime.GOOS != "darwin" {
		endpoint, err := newProxyEndpoint()
		if err != nil {
			return nil, err
		}
		address = net.JoinHostPort("127.0.0.1", strconv.Itoa(endpoint.Port))
		secret = endpoint.Password
	}
	config, err := delayConfig(selected, address, secret, device)
	if err != nil {
		return nil, errors.New("无法创建测速配置。")
	}
	var control *coreControl
	if runtime.GOOS == "darwin" {
		control, err = newCoreControl(dir, config, nil)
		if err != nil {
			return nil, err
		}
		config = control.config
	}
	process, err := m.startCore(dir, config)
	if err != nil {
		return nil, err
	}
	defer process.stop()
	if control != nil {
		if err = control.ready(ctx, process); err != nil {
			return nil, err
		}
		client := control.client()
		defer client.CloseIdleConnections()
		return probeDelayBatches(ctx, process, client, "http://localhost", "", target, aliases, results)
	}
	transport := &http.Transport{}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	route := "http://" + address
	startup, end := context.WithTimeout(ctx, 3*time.Second)
	defer end()
	for {
		start, cancel := context.WithTimeout(startup, 500*time.Millisecond)
		err = controllerJSON(start, client, route+"/version", secret, new(map[string]any))
		cancel()
		if err == nil {
			break
		}
		select {
		case <-startup.Done():
			return nil, errors.New("测速内核启动超时。")
		case <-process.done:
			return nil, errors.New("测速内核无法加载订阅中的节点配置。")
		case <-time.After(100 * time.Millisecond):
		}
	}
	return probeDelayBatches(ctx, process, client, route, secret, target, aliases, results)
}

// Large subscriptions use the same temporary core and the existing concurrency limit
// for each batch. The caller can cancel the entire job between or during batches.
func probeDelayBatches(ctx context.Context, process *coreProcess, client *http.Client, route, secret, target string, aliases []string, results []nodeLatency) ([]nodeLatency, error) {
	for start := 0; start < len(aliases); start += latencyBatchSize {
		end := min(start+latencyBatchSize, len(aliases))
		batch, cancel := context.WithTimeout(ctx, latencyBatchBudget)
		_, err := probeDelays(batch, process, client, route, secret, target, aliases[start:end], results[start:end])
		cancel()
		if err != nil {
			return nil, err
		}
	}
	return results, nil
}

func failedDelays(rows []nodeLatency) []int {
	var missing []int
	for i, row := range rows {
		if !row.OK {
			missing = append(missing, i)
		}
	}
	return missing
}

func mergeDelayRetry(first, retry []nodeLatency) {
	byName := make(map[string]nodeLatency, len(retry))
	for _, row := range retry {
		byName[row.Name] = row
	}
	for i, row := range first {
		first[i].Attempts = 1
		if next, ok := byName[row.Name]; ok && !row.OK {
			next.Attempts = 2
			first[i] = next
		}
	}
}

const delayRequestBudget = 5500 * time.Millisecond

func probeDelays(ctx context.Context, process *coreProcess, client *http.Client, route, secret, target string, aliases []string, results []nodeLatency) ([]nodeLatency, error) {
	query := url.Values{"url": {target}, "timeout": {"5000"}}
	// Keep the original per-node deadline. Limit the burst for normal
	// subscriptions while fitting a 256-node first pass into 16 waves.
	workers := max(8, (len(aliases)+15)/16)
	probe := func(ctx context.Context, i int) nodeLatency {
		check, cancel := context.WithTimeout(ctx, delayRequestBudget)
		defer cancel()
		var result struct{ Delay *uint16 }
		err := controllerJSON(check, client, route+"/proxies/"+aliases[i]+"/delay?"+query.Encode(), secret, &result)
		row := nodeLatency{Name: results[i].Name, TestedAt: time.Now().UnixMilli(), Attempts: results[i].Attempts + 1}
		if err == nil && result.Delay != nil && *result.Delay > 0 && *result.Delay <= 5000 {
			row.Delay, row.OK = *result.Delay, true
		} else if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, errDelayTimeout) {
			row.Timeout = true
		}
		return row
	}
	runDelayRound(ctx, failedDelays(results), workers, results, probe)
	// Only retry failed entries within the same job and on the same route.
	// A retry cannot turn an unmeasured node into a cached success.
	retryCtx, done := context.WithTimeout(ctx, 13*time.Second)
	defer done()
	for _, retry := range []struct {
		pause   time.Duration
		workers int
	}{{350 * time.Millisecond, 4}, {850 * time.Millisecond, 2}} {
		missing := failedDelays(results)
		if len(missing) == 0 || !process.running() || retryCtx.Err() != nil {
			break
		}
		select {
		case <-retryCtx.Done():
		case <-time.After(retry.pause):
		}
		runDelayRound(retryCtx, missing, retry.workers, results, probe)
	}
	if ctx.Err() != nil {
		return nil, errors.New("节点测速已取消或超时。")
	}
	if !process.running() {
		return nil, errors.New("测速内核已退出。")
	}
	return results, nil
}

func runDelayRound(ctx context.Context, indices []int, workers int, rows []nodeLatency, probe func(context.Context, int) nodeLatency) {
	if len(indices) == 0 {
		return
	}
	// The same upstream can back many names, each with multiple A records.
	// Stagger dispatches so their concurrent TCP races do not all start at once.
	slots := make(chan struct{}, workers)
	var group sync.WaitGroup
	for n, i := range indices {
		if n > 0 {
			select {
			case <-ctx.Done():
			case <-time.After(55 * time.Millisecond):
			}
		}
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			break
		}
		if deadline, ok := ctx.Deadline(); ok && rows[i].Attempts > 0 && time.Until(deadline) < delayRequestBudget {
			break
		}
		group.Add(1)
		go func() {
			defer group.Done()
			defer func() { <-slots }()
			row := probe(ctx, i)
			if ctx.Err() == nil {
				rows[i] = row
			}
		}()
	}
	group.Wait()
}

func controllerJSON(ctx context.Context, client *http.Client, address, secret string, result any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	if secret != "" {
		request.Header.Set("Authorization", "Bearer "+secret)
	}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusGatewayTimeout {
		return errDelayTimeout
	}
	if response.StatusCode != http.StatusOK {
		return errors.New("Mihomo API rejected the request")
	}
	return json.NewDecoder(io.LimitReader(response.Body, maxDocument)).Decode(result)
}
