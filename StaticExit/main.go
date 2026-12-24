package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

const maxDocument = 16 << 20
const maxMessage = 64 << 20
const ipv4Probe = "https://api.ipify.org/"

type request struct {
	Stream         bool              `json:"stream,omitempty"`
	Seq            uint64            `json:"seq,omitempty"`
	network        string            // local cache scope, never supplied by IPC
	SubscriptionID string            `json:"subscriptionID,omitempty"`
	Action         string            `json:"action"`
	URL            string            `json:"url"`
	Filename       string            `json:"filename"`
	Text           string            `json:"text"`
	Relay          string            `json:"relay"`
	Exit           *exit             `json:"exit"`
	ChinaDirect    bool              `json:"chinaDirect"`
	Bypass         string            `json:"bypass"`
	FollowTimezone bool              `json:"followTimezone"`
	Enabled        bool              `json:"enabled"`
	Files          map[string]string `json:"files"`
	System         bool              `json:"system"`
	Apps           []string          `json:"apps"`
}

type response struct {
	Stream uint64 `json:"stream,omitempty"`
	Seq    uint64 `json:"seq,omitempty"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

var networkBridge bool
var errUserStop = errors.New("已请求断开连接。")

func main() {
	defer closeNetworkSignals()
	if runPlatformServiceCommand() {
		return
	}
	flag.BoolVar(&networkBridge, "network-bridge", false, "native service socket on fd 2")
	core := flag.String("core", "", "absolute path to Mihomo")
	cache := flag.String("cache", "", "directory for Mihomo data")
	state := flag.String("state", "", "private directory for reversible system settings")
	worker := flag.String("system-worker", "", "one-shot elevated tunnel session")
	flag.Parse()
	if *worker != "" {
		if err := runTunnelWorker(*worker); err != nil {
			os.Exit(1)
		}
		return
	}
	manager := manager{core: *core, cache: *cache, probeURL: ipv4Probe, location: locationCache(*cache, lookupLocation)}
	if filepath.IsAbs(*state) {
		manager.stateDir = *state
	}
	defer func() {
		manager.stopLatency()
		defer manager.closeWarm()
		cleanup, done := context.WithTimeout(context.Background(), 45*time.Second)
		defer done()
		if manager.tunnel != nil || manager.tunnelDevice != "" {
			_ = manager.disconnectSystem(cleanup)
		} else {
			manager.stop()
		}
		manager.restoreTimezone(cleanup)
	}()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// The reader can also interrupt a periodic status check or an
	// asynchronous timezone apply between ordinary requests.
	background, stopBackground := context.WithCancel(ctx)
	manager.background = background
	type operation struct {
		nextBackground context.Context
		release        context.CancelFunc
		req            request
		ctx            context.Context
	}
	requests := make(chan operation)
	go func() {
		defer cancel()
		defer func() { stopBackground() }()
		defer close(requests)
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(nil, maxMessage)
		var interrupt context.CancelCauseFunc
		var connecting bool
		for scanner.Scan() {
			var req request
			if json.Unmarshal(scanner.Bytes(), &req) != nil {
				req.Action = ""
			}
			// The bridge serializes normal commands. A cancellation signal has
			// no separate reply and only targets the current system connection.
			if req.Action == "cancelConnect" {
				if interrupt != nil && connecting {
					interrupt(context.Canceled)
				}
				continue
			}
			if req.Action == "disconnect" && interrupt != nil {
				interrupt(errUserStop)
			}
			interrupt = nil
			connecting = req.Action == "connect" && req.System
			op := operation{req: req, ctx: ctx}
			if runtime.GOOS == "windows" && req.Action == "disconnect" {
				stopBackground()
				op.nextBackground, stopBackground = context.WithCancel(ctx)
			}
			if runtime.GOOS == "windows" && req.Action != "disconnect" && req.Action != "installNetworkService" {
				task, stop := context.WithCancelCause(ctx)
				interrupt = stop
				op.ctx = task
				op.release = func() { stop(nil) }
			}
			select {
			case requests <- op:
			case <-ctx.Done():
				if op.release != nil {
					op.release()
				}
				return
			}
		}
	}()
	encoder := json.NewEncoder(os.Stdout)
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	var updates <-chan time.Time
	for {
		if manager.latency != nil && manager.latency.stream != 0 {
			if updates == nil {
				updates = time.After(60 * time.Millisecond)
			}
		} else {
			updates = nil
		}
		var req request
		var requestCtx context.Context
		var release context.CancelFunc
		var location <-chan *exitLocation
		if manager.locating != nil {
			location = manager.locating.done
		}
		var warmed <-chan struct{}
		if manager.warming != nil {
			warmed = manager.warming.done
		}
		if manager.warming == nil && manager.nextWarm != nil && manager.latency == nil {
			latest := manager.nextWarm
			manager.nextWarm = nil
			manager.prewarmSystem(*latest)
			continue
		}
		select {
		case <-warmed:
			manager.collectWarm()
			continue
		case <-updates:
			updates = nil
			id := manager.latency.stream
			batch, err := manager.latencyResultContext(manager.background)
			if fields, ok := batch.(map[string]any); ok && manager.latency != nil {
				// The renderer can adopt the job while an update is still in
				// transit. Keep its successes available for quick selection.
				rows, _ := fields["updates"].([]nodeLatency)
				for _, row := range rows {
					if row.OK {
						manager.latency.delivered = append(manager.latency.delivered, row)
					}
				}
			}
			message := response{Stream: id, Result: batch}
			if err != nil {
				message.Error = err.Error()
				message.Result = nil
			}
			if pending, ok := batch.(map[string]bool); ok && pending["pending"] && err == nil {
				continue
			}
			if encoder.Encode(message) != nil {
				return
			}
			continue
		case result := <-location:
			manager.finishLocation(result)
			continue
		case <-ctx.Done():
			return
		case <-ticker.C:
			if manager.latency == nil && (manager.warming != nil || manager.idle != nil) && time.Now().After(manager.warmUntil) {
				manager.closeWarm()
			}
			if manager.zonePending && manager.idle != nil && manager.latency == nil {
				poll, finish := context.WithTimeout(ctx, time.Second)
				result, err := manager.idle.send(poll, tunnelCommand{Action: "status"})
				finish()
				if err != nil {
					manager.zonePending = false
					manager.timezoneWarning = "暂时无法确认原系统时区是否恢复。"
					manager.closeWarm()
				} else {
					manager.zonePending = result.ZonePending
					manager.timezoneWarning = result.ZoneError
				}
			}
			if manager.tunnel != nil {
				inspect, done := context.WithTimeout(manager.background, 3*time.Second)
				manager.inspectSystem(inspect)
				done()
			}
			if current := manager.current; current != nil && !current.running() && !current.restoreAttempted {
				current.restoreAttempted = true
				restore, done := context.WithTimeout(ctx, 35*time.Second)
				manager.restoreTimezone(restore)
				done()
			}
			continue
		case next, open := <-requests:
			if !open || ctx.Err() != nil {
				return
			}
			if next.nextBackground != nil {
				manager.background = next.nextBackground
			}
			req, requestCtx, release = next.req, next.ctx, next.release
		}
		limit := 40 * time.Second
		if req.Action == "latency" || (req.Action == "connect" && req.System) || req.Action == "installNetworkService" {
			limit = 105 * time.Second
		}
		task, done := context.WithTimeout(requestCtx, limit)
		started := time.Now()
		manager.timing = networkCheck{Phase: req.Action}
		if req.Action == "disconnect" && req.Seq != 0 && runtime.GOOS == "windows" {
			manager.stopNotice = func() { _ = encoder.Encode(response{Seq: req.Seq, Result: map[string]bool{"forwardingStopped": true}}) }
		}
		result, err := manager.handle(task, req)
		manager.stopNotice = nil
		if release != nil {
			release()
		}
		manager.timing.ElapsedMS = time.Since(started).Milliseconds()
		done()
		reply := response{Result: result}
		if err != nil {
			reply = response{Error: err.Error()}
		}
		reply.Seq = req.Seq
		if encoder.Encode(reply) != nil {
			return
		}
		// Diagnostic file synchronization is not part of route activation.
		switch req.Action {
		case "verify", "connect", "disconnect":
			manager.timing.Result = "ok"
			if err != nil {
				manager.timing.Result = "error"
			}
			manager.recordCheck(manager.timing)
		}
	}
}

func (m *manager) handle(ctx context.Context, req request) (any, error) {
	switch req.Action {
	case "installNetworkService":
		m.closeWarm()
		if m.current != nil && m.current.running() || m.tunnel != nil {
			return nil, errors.New("请先断开连接再安装或更新网络服务。")
		}
		if err := installNetworkService(ctx); err != nil {
			return nil, err
		}
		m.restoreTimezone(ctx)
		return m.status(), nil
	case "status":
		return m.status(), nil
	case "recoverSettings":
		if m.current == nil {
			m.restoreTimezone(ctx)
		}
		return m.status(), nil
	case "timezone":
		if m.stateDir == "" {
			return nil, errors.New("系统设置目录不可用。")
		}
		m.followTimezone = req.Enabled
		if !req.Enabled {
			m.restoreTimezone(ctx)
		} else if m.current != nil && m.current.running() && m.current.info.State == "connected" {
			m.updateLocation(ctx, m.current)
		}
		return m.status(), nil
	case "chromeLanguage":
		if m.stateDir == "" {
			return nil, errors.New("系统设置目录不可用。")
		}
		platform, err := chromeOnPlatform()
		if err != nil {
			return nil, err
		}
		reopened, err := setChromeLanguage(ctx, platform, m.chromeJournal(), req.Enabled)
		if err != nil {
			return nil, err
		}
		return struct {
			connection
			ChromeReopened *bool `json:"chromeReopened,omitempty"`
		}{m.status(), reopened}, nil
	case "subscription":
		data, err := readSubscription(ctx, req)
		if err == nil {
			err = m.validateSubscription(ctx, data.Text)
		}
		return data, err
	case "subscriptionUsage":
		_, quota, _, err := downloadSubscription(ctx, req.URL, true)
		return struct {
			Usage *usage `json:"usage"`
		}{quota}, err
	case "importVerge":
		m.closeWarm()
		if m.tunnel != nil || m.current != nil && m.current.running() {
			return nil, errors.New("请先断开连接再迁移 Clash Verge。")
		}
		data, err := importVerge(ctx, req.Files)
		if err != nil {
			return nil, err
		}
		for _, sub := range data.Subscriptions {
			if err := m.validateSubscription(ctx, sub.Text); err != nil {
				return nil, err
			}
		}
		return data, nil
	case "csv":
		return readCSV(req.Text)
	case "validateExit":
		if req.Exit == nil {
			return nil, errors.New("请填写静态出口。")
		}
		return req.Exit, req.Exit.validate()
	case "validateBypass":
		_, err := normalizedBypass(req, runtime.GOOS)
		return true, err
	case "normalizeBypass":
		return normalizedBypass(req, runtime.GOOS)
	case "prewarm":
		if runtime.GOOS == "windows" && req.System {
			m.prewarmSystem(req)
			return m.warming != nil || m.idle != nil, nil
		}
		return m.validateRoute(ctx, req) == nil, nil
	case "connect":
		m.nextWarm = nil
		if req.System && runtime.GOOS == "windows" && m.latency != nil && m.latency.remote != nil && m.latencyClient(m.latency).session() != nil {
			// activate/start/prepare cancels in-service probes on the same connection.
			m.latency = nil
		} else {
			m.stopLatency()
		}
		if runtime.GOOS == "windows" && req.System {
			// The pinned worker validates every new route before applying it.
			if !filepath.IsAbs(m.core) || !filepath.IsAbs(m.cache) {
				return nil, errors.New("内核尚未就绪。")
			}
			return m.connectSystem(ctx, req)
		}
		if err := m.validateRoute(ctx, req); err != nil {
			return nil, err
		}
		if req.System {
			return m.connectSystem(ctx, req)
		}
		if m.tunnel != nil || m.tunnelDevice != "" {
			return nil, errors.New("请先断开系统级 TUN，再切换为内置浏览器。")
		}
		m.closeWarm()
		return m.connect(ctx, req)
	case "startLatency":
		result, err := m.beginLatency(ctx, req)
		if err == nil && runtime.GOOS == "windows" && req.Stream && req.Seq != 0 && m.latency != nil {
			m.latency.stream = req.Seq
			fields, ok := result.(map[string]any)
			if !ok {
				fields = map[string]any{}
			}
			fields["stream"] = req.Seq
			return fields, nil
		}
		return result, err
	case "startSelectionLatency":
		return m.beginSelectionLatency(ctx, req)
	case "cancelLatency":
		m.stopLatency()
		return true, nil
	case "latencyResult":
		return m.latencyResultContext(ctx)
	case "latency":
		return m.measureNow(ctx, req)
	case "verify":
		if m.tunnel != nil {
			return m.verifySystem(ctx)
		}
		return m.verify(ctx)
	case "disconnect":
		m.nextWarm = nil
		if m.warming != nil {
			m.warming.cancel()
		}
		if m.tunnel != nil || m.tunnelDevice != "" {
			if err := m.disconnectSystem(ctx); err != nil {
				return nil, err
			}
			return m.routeStatus(), nil
		}
		m.stopLatency()
		m.stop()
		if runtime.GOOS == "windows" && (m.zonePending || m.idle != nil) {
			return m.routeStatus(), nil
		}
		m.restoreTimezone(ctx)
		return m.status(), nil
	default:
		return nil, errors.New("无效的静态出口操作。")
	}
}

func limitError(kind string) error {
	return fmt.Errorf("%s超过 16 MB。", kind)
}
