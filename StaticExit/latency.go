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
	"sync"
	"time"
)

const unknownNetwork = "unavailable"
const delayTarget = "http://cp.cloudflare.com/generate_204"
const delayBackup = "https://www.google.com/generate_204"
const selectionDelayAge = 10 * time.Minute

// Windows now measures the first usable response, including setup.
const delayCacheVersion = "v8:"

var errDelayTimeout = errors.New("节点测速超时。")

type nodeLatency struct {
	Rank uint16 `json:"rank,omitempty"` // same-site tie-breaker only

	Unconfirmed bool `json:"unconfirmed,omitempty"`
	Site        int  `json:"site,omitempty"`

	Attempts int    `json:"attempts,omitempty"`
	TestedAt int64  `json:"testedAt,omitempty"`
	Name     string `json:"name"`
	Delay    uint16 `json:"delay,omitempty"`
	OK       bool   `json:"ok"`
	Timeout  bool   `json:"timeout,omitempty"`
}

// Keep measurements off the command loop so disconnect and route changes can preempt them.
type latencyJob struct {
	stream     uint64
	delivered  []nodeLatency
	source     request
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
	Rank        uint16
	Site        int
	Unconfirmed bool
	Delay       uint16
	OK          bool
	Timeout     bool
	Tested      time.Time
}

func delayCache(path string, req request, results []nodeLatency) []nodeLatency {
	return delayCacheFile(path, req, results, false)
}
func delayCacheFile(path string, req request, results []nodeLatency, full bool) []nodeLatency {
	if req.network == unknownNetwork || req.SubscriptionID == "" || !filepath.IsAbs(path) {
		return nil
	}
	scope := req.SubscriptionID
	if req.network != "" {
		scope += "\x00" + req.network
	}
	key := sha256.Sum256([]byte(scope))
	if full {
		path = filepath.Join(path, "complete")
	}
	file := filepath.Join(path, "node-delays", hex.EncodeToString(key[:])+".json")
	saved, _ := readSettingsFile[map[string]delayRecord](file)
	if saved == nil && results == nil {
		return nil
	}
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil
	}
	if full && saved != nil && len(*saved) != len(nodes) {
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
			records[id] = delayRecord{Rank: row.Rank, Site: row.Site, Unconfirmed: row.Unconfirmed, Delay: row.Delay, OK: row.OK, Timeout: row.Timeout, Tested: now}
		} else if saved != nil {
			row, ok := (*saved)[id]
			if !ok || row.Tested.IsZero() || row.Tested.After(now) || row.Delay > 5000 || row.OK != (row.Delay > 0) {
				continue
			}
			records[id] = row
			cached = append(cached, nodeLatency{TestedAt: row.Tested.UnixMilli(), Name: name, Delay: row.Delay, OK: row.OK, Timeout: row.Timeout, Rank: row.Rank, Site: row.Site, Unconfirmed: row.Unconfirmed})
		}
	}
	if results != nil {
		_ = writeSettingsFile(file, records)
		if !full && req.network != "" && req.Relay == "" && len(results) == len(nodes) && len(nodes) == len(records) {
			for _, r := range results {
				if r.Unconfirmed {
					return cached
				}
			}
			_ = writeSettingsFile(filepath.Join(path, "complete", "node-delays", filepath.Base(file)), records)
		}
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
	if req.network == "" {
		req.network = delayNetwork()
	}
	if m.sameBatch(req) {
		m.latency.stream = 0
		return map[string]any{"joined": true, "updates": m.latency.delivered}, nil
	}
	m.stopLatency()
	job := &latencyJob{source: req, started: time.Now(), remote: &req}
	command := tunnelCommand{Action: "startLatency", Route: request{Relay: req.Relay}}
	if m.tunnel == nil {
		// Do not wait for preloading. Fall back to a separate unprivileged
		// controller if it isn't ready or the requested source differs.
		m.collectWarm()
		if m.idle == nil || m.current != nil || (m.idle.session() != nil && m.idle.session().prepared == "") {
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

func (m *manager) sameBatch(req request) bool {
	j := m.latency
	return req.network != "" && req.network != unknownNetwork && j != nil && req.SubscriptionID != "" && req.Relay == "" && j.source.Relay == "" && j.source.SubscriptionID == req.SubscriptionID && j.source.Text == req.Text && j.source.network == req.network
}
func (m *manager) beginSelectionLatency(ctx context.Context, req request) (any, error) {
	req.Relay = ""
	req.network = delayNetwork()
	if m.sameBatch(req) {
		m.latency.stream = 0
		return map[string]any{"joined": true, "updates": m.latency.delivered}, nil
	}
	m.stopLatency()
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return nil, err
	}
	cached := delayCacheFile(m.cache, req, nil, req.network != "")
	if len(cached) == len(nodes) && len(cached) > 0 {
		testedAt := cached[0].TestedAt
		complete := testedAt >= time.Now().Add(-selectionDelayAge).UnixMilli()
		passed := false
		for _, row := range cached {
			complete = complete && row.TestedAt == testedAt && !row.Unconfirmed
			passed = passed || row.OK
		}
		if complete && passed {
			return map[string]any{"rows": cached}, nil
		}
	}
	if len(nodes) > 256 {
		return nil, errors.New("单次最多可测速 256 个节点。请手动选择节点。")
	}
	if runtime.GOOS == "windows" && (m.tunnel == nil || m.current != nil && m.current.source == req.Text) {
		return m.beginLatency(ctx, req)
	}
	return m.startLatency(req, nil), nil
}

func (m *manager) startLatency(req request, active *coreProcess) any {
	m.stopLatency()
	ctx, cancel := context.WithTimeout(context.Background(), 96*time.Second)
	// At most one provisional notice and one success per node. Completion
	// and cancellation must never wait for the UI to read progress.
	job := &latencyJob{source: req, started: time.Now(), cancel: cancel, done: make(chan struct{}), updates: make(chan nodeLatency, 512)}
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
		if job.err == nil && req.network != "" && req.network != delayNetwork() {
			job.err = errors.New("网络已变化，请重新测速。")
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

// Only successful progress rows are final. The cache is updated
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

func (m *manager) latencyResult() (any, error) { return m.latencyResultContext(context.Background()) }
func (m *manager) latencyResultContext(ctx context.Context) (any, error) {
	job := m.latency
	if job == nil {
		return nil, errors.New("测速已结束。")
	}
	if job.remote != nil {
		reply, err := m.latencyClient(job).send(ctx, tunnelCommand{Action: "latencyResult"})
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
		if err == nil && job.source.network != "" && job.source.network != delayNetwork() {
			return nil, errors.New("网络已变化，请重新测速。")
		}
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
		if name == p.info.Relay && !(runtime.GOOS == "windows" && len(nodes) > 1) {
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
const delayPrimaryHeadStart = 950 * time.Millisecond
const delayRequestBudget = 5500 * time.Millisecond

func probeDelays(ctx context.Context, process *coreProcess, client *http.Client, route, secret, target string, nodes []delayNode, updates chan<- nodeLatency) ([]nodeLatency, error) {
	if runtime.GOOS == "windows" {
		return adaptiveDelays(ctx, process, client, route, secret, target, nodes, updates)
	}
	suffix := "/delay?url=" + url.QueryEscape(target) + "&timeout=5000"
	results := make([]nodeLatency, len(nodes))
	workers := max(8, (len(nodes)+15)/16)
	attempt := func(ctx context.Context, i, number int) nodeLatency {
		check, cancel := context.WithTimeout(ctx, delayRequestBudget)
		defer cancel()
		var result struct{ Delay *uint16 }
		address := route + "/proxies/" + nodes[i].alias + suffix
		err := controllerJSON(check, client, address, secret, &result)
		row := nodeLatency{Name: nodes[i].name, TestedAt: time.Now().UnixMilli(), Attempts: number}
		if err == nil && result.Delay != nil && *result.Delay > 0 && *result.Delay <= 5000 {
			row.Delay, row.OK = *result.Delay, true
		} else if errors.Is(err, errDelayTimeout) || errors.Is(err, context.DeadlineExceeded) {
			row.Timeout = true
		}
		return row
	}
	probe := func(ctx context.Context, i int) nodeLatency {
		row := attempt(ctx, i, results[i].Attempts+1)
		if row.OK && updates != nil && ctx.Err() == nil {
			select {
			case updates <- row:
			default: // The complete result always includes every row.
			}
		}
		return row
	}
	runDelayRound(ctx, failedDelays(results), workers, nodes, results, probe)
	{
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

func runDelayRound(ctx context.Context, indices []int, workers int, nodes []delayNode, rows []nodeLatency, probe func(context.Context, int) nodeLatency) {
	if len(indices) == 0 {
		return
	}
	if runtime.GOOS == "windows" {
		adaptiveRound(ctx, indices, workers, nodes, rows, func(task context.Context, i int, _ delaySlots) nodeLatency { return probe(task, i) })
		return
	}
	slots := make(chan struct{}, workers)
	var group sync.WaitGroup
	for n, i := range indices {
		if ctx.Err() != nil {
			break
		}
		if n > 0 {
			select {
			case <-ctx.Done():
				continue
			case <-time.After(55 * time.Millisecond):
			}
		}
		group.Add(1)
		go func() {
			defer group.Done()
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
		return errControllerRejected
	}
	return json.NewDecoder(io.LimitReader(response.Body, maxDocument)).Decode(result)
}

var errControllerRejected = errors.New("Mihomo API rejected the request")
