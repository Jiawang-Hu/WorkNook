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
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const delayTarget = "http://cp.cloudflare.com/generate_204"
const delayBackup = "https://www.google.com/generate_204"
const selectionDelayAge = 10 * time.Minute

// Windows now measures the first usable response, including setup.
const delayCacheVersion = "v8:"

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
	started    time.Time
	remote     *request
	idleClient *tunnelClient
	first      []nodeLatency
	updates    chan nodeLatency
	cancel     context.CancelFunc
	done       chan struct{}
	rows       []nodeLatency
	err        error
}

func (m *manager) latencyClient(job *latencyJob) *tunnelClient {
	if job.idleClient != nil {
		return job.idleClient
	}
	return m.tunnel
}

func (m *manager) stopLatency() {
	if job := m.latency; job != nil {
		if job.remote != nil {
			if client := m.latencyClient(job); client != nil {
				_, _ = client.send(context.Background(), tunnelCommand{Action: "cancelLatency"})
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
		sum := sha256.Sum256(append([]byte(delayCacheVersion+delayTarget+"\n"), encoded...))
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
		if complete, ok := result.(map[string]any); ok && complete["rows"] != nil {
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
	m.stopLatency()
	job := &latencyJob{started: time.Now(), remote: &req}
	command := tunnelCommand{Action: "startLatency", Route: request{Relay: req.Relay}}
	if m.tunnel == nil {
		// Do not wait for preloading. Fall back to a separate unprivileged
		// controller if it isn't ready or the requested source differs.
		m.collectWarm()
		if m.idle == nil || m.current != nil {
			return m.startLatency(req, m.current), nil
		}
		job.idleClient = m.idle
		command.Route.Text = req.Text
	}
	if _, err := m.latencyClient(job).send(ctx, command); err != nil {
		if job.idleClient != nil && ctx.Err() == nil {
			return m.startLatency(req, nil), nil
		}
		return nil, err
	}
	m.latency = job
	return map[string]any{"cached": delayCache(m.cache, req, nil)}, nil
}

func (m *manager) beginSelectionLatency(req request) (any, error) {
	m.stopLatency()
	req.Relay = ""
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil, err
	}
	cached := delayCache(m.cache, req, nil)
	if len(cached) == len(nodes) && len(cached) > 0 {
		testedAt := cached[0].TestedAt
		complete := testedAt >= time.Now().Add(-selectionDelayAge).UnixMilli()
		passed := false
		for _, row := range cached {
			complete = complete && row.TestedAt == testedAt
			passed = passed || row.OK
		}
		if complete && passed {
			return map[string]any{"rows": cached}, nil
		}
	}
	if len(nodes) > 256 {
		return nil, errors.New("单次最多可测速 256 个节点。请手动选择节点。")
	}
	return m.startLatency(req, nil), nil
}

func (m *manager) startLatency(req request, active *coreProcess) any {
	m.stopLatency()
	ctx, cancel := context.WithTimeout(context.Background(), 96*time.Second)
	// Each of at most 256 nodes publishes at most one success. Completion
	// and cancellation must never wait for the UI to read progress.
	job := &latencyJob{started: time.Now(), cancel: cancel, done: make(chan struct{}), updates: make(chan nodeLatency, 256)}
	m.latency = job
	cached := delayCache(m.cache, req, nil)
	device := m.tunnelDevice
	go func() {
		defer close(job.done)
		defer cancel()
		live := active != nil && active.control != nil && active.running()
		if live {
			job.rows, job.err = active.measure(ctx, req, job.updates)
		} else {
			job.rows, job.err = m.measureNodes(ctx, req, delayTarget, device, job.updates)
		}
		if job.err == nil && ctx.Err() == nil && m.cache != "" {
			m.saveMeasurements(req, job.rows, live, time.Since(job.started))
		}
	}()
	if len(cached) > 0 {
		return map[string]any{"cached": cached}
	}
	return true
}

// Only successful rows are final before retries finish. The cache is updated
// once, from the complete batch. Only the command loop consumes these deltas.
func (job *latencyJob) progress() []nodeLatency {
	rows := make([]nodeLatency, len(job.updates))
	for i := range rows {
		rows[i] = <-job.updates
	}
	return rows
}

func pendingDelays(rows []nodeLatency) any {
	if len(rows) == 0 {
		return map[string]bool{"pending": true}
	}
	return map[string]any{"pending": true, "updates": rows}
}

func (m *manager) latencyResult() (any, error) {
	job := m.latency
	if job == nil {
		return nil, errors.New("测速已结束。")
	}
	if job.remote != nil {
		reply, err := m.latencyClient(job).send(context.Background(), tunnelCommand{Action: "latencyResult"})
		if err == nil && reply.Pending {
			return pendingDelays(reply.Rows), nil
		}
		// A previously installed worker supports only one pass and returns no
		// attempt count. Reuse its live controller, never a second TUN.
		// It only supports one or all. Limit a repeat to two 16-node waves.
		if job.idleClient == nil && err == nil && len(job.first) == 0 && len(reply.Rows) > 0 && len(reply.Rows) <= 32 && reply.Rows[0].Attempts == 0 {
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
			m.saveMeasurements(*job.remote, reply.Rows, job.idleClient == nil, time.Since(job.started))
		}
		return map[string]any{"rows": reply.Rows}, err
	}
	select {
	case <-job.done:
		m.latency = nil
		return map[string]any{"rows": job.rows}, job.err
	default:
		return pendingDelays(job.progress()), nil
	}
}

// The temporary core must reach relay hosts directly, even when another core
// owns the system DNS resolver and routes traffic through its fake-IP space.
func delayConfig(selected []map[string]any, address, secret, device string) ([]byte, error) {
	config := map[string]any{
		"external-controller": address, "secret": secret, "allow-lan": false,
		"log-level": "silent", "mode": "rule", "proxies": selected, "rules": []string{"MATCH,REJECT"},
		"profile":       map[string]bool{"store-selected": false, "store-fake-ip": false},
		"unified-delay": runtime.GOOS != "windows", "tcp-concurrent": true, "geo-auto-update": false,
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

func nodeAlias(index int) string { return "WorkNook-Node-" + strconv.Itoa(index) }

type delayNode struct {
	name, alias, host string
}

func (p *coreProcess) measure(ctx context.Context, req request, updates chan<- nodeLatency) ([]nodeLatency, error) {
	if req.Text == "" || req.Text != p.source {
		return nil, errors.New("当前内核尚未加载所选订阅。")
	}
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil, err
	}
	var probes []delayNode
	for i, node := range nodes {
		name := node["name"].(string)
		if req.Relay != "" && name != req.Relay {
			continue
		}
		alias := nodeAlias(i)
		if name == p.info.Relay {
			alias = relayName
		}
		probes = append(probes, delayNode{name, alias, node["server"].(string)})
	}
	if len(probes) == 0 || len(probes) > 256 {
		return nil, errors.New("请选择 1 至 256 个订阅节点。")
	}
	client := p.control.client()
	defer client.CloseIdleConnections()
	return probeDelays(ctx, p, client, "http://localhost", "", delayTarget, probes, updates)
}

func (m *manager) measureNodes(ctx context.Context, req request, target, tunnel string, updates chan<- nodeLatency) ([]nodeLatency, error) {
	if !filepath.IsAbs(m.core) {
		return nil, errors.New("请先选择 Mihomo 可执行文件。")
	}
	proxies, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil, err
	}
	var selected []map[string]any
	var probes []delayNode
	for _, proxy := range proxies {
		name := proxy["name"].(string)
		if req.Relay != "" && name != req.Relay {
			continue
		}
		alias := nodeAlias(len(probes))
		probes = append(probes, delayNode{name, alias, proxy["server"].(string)})
		proxy["name"] = alias
		selected = append(selected, proxy)
	}
	if len(selected) > 256 {
		return nil, errors.New("单次最多可测速 256 个节点。")
	}
	if len(selected) == 0 {
		return nil, errors.New("所选中转节点已不在订阅中。")
	}
	device, err := delayInterface(ctx, tunnel)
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
		return probeDelays(ctx, process, client, "http://localhost", "", target, probes, updates)
	}
	transport := &http.Transport{MaxIdleConnsPerHost: delayParallelism}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	route := "http://" + address
	startup, end := context.WithTimeout(ctx, 3*time.Second)
	defer end()
	// A refused loopback dial on Windows can outlast core startup.
	for budget := 25 * time.Millisecond; ; budget = min(budget*2, 500*time.Millisecond) {
		start, cancel := context.WithTimeout(startup, budget)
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
		case <-time.After(10 * time.Millisecond):
		}
	}
	return probeDelays(ctx, process, client, route, secret, target, probes, updates)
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

const delayParallelism = 64
const delayPerHost = 24
const windowsNodeBudget = 5 * time.Second
const delayRequestBudget = 5500 * time.Millisecond

// A second connection is allowed only when both pools have spare capacity.
// Never cut short the original handshake to make room for a retry.
type delaySlots struct{ all, host chan struct{} }

func (s delaySlots) tryExtra() bool {
	select {
	case s.host <- struct{}{}:
	default:
		return false
	}
	select {
	case s.all <- struct{}{}:
		return true
	default:
		<-s.host
		return false
	}
}

func windowsDelay(ctx context.Context, process *coreProcess, slots delaySlots, attempt func(context.Context, int) nodeLatency) nodeLatency {
	task, cancel := context.WithTimeout(ctx, windowsNodeBudget)
	defer cancel()
	deadline, _ := task.Deadline()
	replies := make(chan nodeLatency, 2)
	go func() { replies <- attempt(task, 1) }()
	timer := time.NewTimer(950 * time.Millisecond)
	defer timer.Stop()
	var row nodeLatency
	select {
	case row = <-replies:
	case <-timer.C:
		if task.Err() == nil && process.running() && slots.tryExtra() {
			go func() { replies <- attempt(task, 2) }()
			row = <-replies
			if row.OK {
				cancel()
			}
			other := <-replies
			<-slots.all
			<-slots.host
			if !row.OK {
				row = other
			}
			row.Attempts = 2
		} else {
			row = <-replies
		}
	}
	for !row.OK && row.Attempts < 3 && process.running() {
		pause := 70 * time.Millisecond
		if row.Attempts == 2 {
			pause = 180 * time.Millisecond
		}
		if time.Until(deadline) < pause+200*time.Millisecond {
			break
		}
		select {
		case <-task.Done():
			return row
		case <-time.After(pause):
		}
		row = attempt(task, row.Attempts+1)
	}
	return row
}

func probeDelays(ctx context.Context, process *coreProcess, client *http.Client, route, secret, target string, nodes []delayNode, updates chan<- nodeLatency) ([]nodeLatency, error) {
	suffix := "/delay?url=" + url.QueryEscape(target) + "&timeout="
	backup := suffix
	if runtime.GOOS == "windows" && target == delayTarget {
		backup = "/delay?url=" + url.QueryEscape(delayBackup) + "&timeout="
	}
	results := make([]nodeLatency, len(nodes))
	workers := max(8, (len(nodes)+15)/16)
	if runtime.GOOS == "windows" {
		workers = delayParallelism
	}
	attempt := func(ctx context.Context, i, number int) nodeLatency {
		check, cancel := context.WithTimeout(ctx, delayRequestBudget)
		defer cancel()
		var result struct{ Delay *uint16 }
		timeout := int64(5000)
		if runtime.GOOS == "windows" {
			// Round up to whole milliseconds for Mihomo. The parent context
			// enforces the precise limit even during retries.
			deadline, _ := check.Deadline()
			timeout = max(1, (time.Until(deadline) + time.Millisecond - 1).Milliseconds())
		}
		query := suffix
		if number == 2 {
			query = backup
		}
		address := route + "/proxies/" + nodes[i].alias + query + strconv.FormatInt(timeout, 10)
		if runtime.GOOS == "windows" {
			address += "&expected=204"
		}
		err := controllerJSON(check, client, address, secret, &result)
		row := nodeLatency{Name: nodes[i].name, TestedAt: time.Now().UnixMilli(), Attempts: number}
		if err == nil && result.Delay != nil && *result.Delay > 0 && *result.Delay <= 5000 {
			row.Delay, row.OK = *result.Delay, true
		} else if errors.Is(err, errDelayTimeout) || (errors.Is(err, context.DeadlineExceeded) && (runtime.GOOS != "windows" || check.Err() == context.DeadlineExceeded)) {
			row.Timeout = true
		}
		return row
	}
	probe := func(ctx context.Context, i int, slots delaySlots) nodeLatency {
		var row nodeLatency
		if runtime.GOOS == "windows" {
			row = windowsDelay(ctx, process, slots, func(task context.Context, n int) nodeLatency {
				return attempt(task, i, n)
			})
		} else {
			row = attempt(ctx, i, results[i].Attempts+1)
		}
		if row.OK && updates != nil && ctx.Err() == nil {
			select {
			case updates <- row:
			default: // The complete result always includes every row.
			}
		}
		return row
	}
	runDelayRound(ctx, failedDelays(results), workers, nodes, results, probe)
	if runtime.GOOS != "windows" {
		// Only retry failed entries within the same job and on the same route.
		// A retry cannot turn an unmeasured node into a cached success.
		retryCtx, done := context.WithTimeout(ctx, 13*time.Second)
		defer done()
		retries := []struct {
			pause   time.Duration
			workers int
		}{{350 * time.Millisecond, 4}, {850 * time.Millisecond, 2}}
		for _, retry := range retries {
			missing := failedDelays(results)
			if len(missing) == 0 || !process.running() || retryCtx.Err() != nil {
				break
			}
			select {
			case <-retryCtx.Done():
			case <-time.After(retry.pause):
			}
			runDelayRound(retryCtx, missing, retry.workers, nodes, results, probe)
		}
	}
	if ctx.Err() != nil {
		return nil, errors.New("节点测速已取消或超时。")
	}
	if !process.running() {
		return nil, errors.New("测速内核已退出。")
	}
	return results, nil
}

func runDelayRound(ctx context.Context, indices []int, workers int, nodes []delayNode, rows []nodeLatency, probe func(context.Context, int, delaySlots) nodeLatency) {
	if len(indices) == 0 {
		return
	}
	// Acquire the host slot first so one busy upstream cannot block unrelated
	// relays. There are at most 256 entries, and each writes its own row.
	slots := make(chan struct{}, workers)
	hosts := make(map[string]chan struct{})
	var group sync.WaitGroup
	for n, i := range indices {
		if ctx.Err() != nil {
			break
		}
		var gate chan struct{}
		if runtime.GOOS == "windows" {
			host := strings.ToLower(strings.TrimSuffix(nodes[i].host, "."))
			gate = hosts[host]
			if gate == nil {
				gate = make(chan struct{}, min(delayPerHost, workers))
				hosts[host] = gate
			}
		} else if n > 0 {
			select {
			case <-ctx.Done():
				continue
			case <-time.After(55 * time.Millisecond):
			}
		}
		group.Add(1)
		go func() {
			defer group.Done()
			if gate != nil {
				select {
				case gate <- struct{}{}:
					defer func() { <-gate }()
				case <-ctx.Done():
					return
				}
			}
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			case <-ctx.Done():
				return
			}
			if ctx.Err() != nil {
				return
			}
			if deadline, ok := ctx.Deadline(); ok && rows[i].Attempts > 0 && time.Until(deadline) < delayRequestBudget {
				return
			}
			row := probe(ctx, i, delaySlots{slots, gate})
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
