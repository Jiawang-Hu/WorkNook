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
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

var networkBridge bool

func main() {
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
	type operation struct {
		release context.CancelFunc
		req     request
		ctx     context.Context
	}
	requests := make(chan operation)
	go func() {
		defer cancel()
		defer close(requests)
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(nil, maxMessage)
		var interrupt context.CancelFunc
		for scanner.Scan() {
			var req request
			if json.Unmarshal(scanner.Bytes(), &req) != nil {
				req.Action = ""
			}
			// The bridge serializes normal commands. A cancellation signal has
			// no separate reply and only targets the current system connection.
			if req.Action == "cancelConnect" {
				if interrupt != nil {
					interrupt()
				}
				continue
			}
			interrupt = nil
			op := operation{req: req, ctx: ctx}
			if req.Action == "connect" && req.System && runtime.GOOS == "windows" {
				op.ctx, op.release = context.WithCancel(ctx)
				interrupt = op.release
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
	for {
		var req request
		var requestCtx context.Context
		var release context.CancelFunc
		var location <-chan *exitLocation
		if manager.locating != nil {
			location = manager.locating.done
		}
		select {
		case result := <-location:
			manager.finishLocation(result)
			continue
		case <-ctx.Done():
			return
		case <-ticker.C:
			if manager.latency == nil && (manager.warming != nil || manager.idle != nil) && time.Now().After(manager.warmUntil) {
				manager.closeWarm()
			}
			if manager.tunnel != nil {
				inspect, done := context.WithTimeout(ctx, 3*time.Second)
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
			req, requestCtx, release = next.req, next.ctx, next.release
		}
		limit := 40 * time.Second
		if req.Action == "latency" || (req.Action == "connect" && req.System) || req.Action == "installNetworkService" {
			limit = 105 * time.Second
		}
		task, done := context.WithTimeout(requestCtx, limit)
		started := time.Now()
		manager.timing = networkCheck{Phase: req.Action}
		result, err := manager.handle(task, req)
		if release != nil {
			release()
		}
		manager.timing.ElapsedMS = time.Since(started).Milliseconds()
		done()
		reply := response{Result: result}
		if err != nil {
			reply = response{Error: err.Error()}
		}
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
		m.stopLatency()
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
		return m.beginLatency(ctx, req)
	case "startSelectionLatency":
		return m.beginSelectionLatency(req)
	case "cancelLatency":
		m.stopLatency()
		return true, nil
	case "latencyResult":
		return m.latencyResult()
	case "latency":
		return m.measureNow(ctx, req)
	case "verify":
		if m.tunnel != nil {
			return m.verifySystem(ctx)
		}
		return m.verify(ctx)
	case "disconnect":
		m.stopLatency()
		if m.tunnel != nil || m.tunnelDevice != "" {
			if err := m.disconnectSystem(ctx); err != nil {
				return nil, err
			}
			return m.status(), nil
		}
		m.stop()
		m.restoreTimezone(ctx)
		return m.status(), nil
	default:
		return nil, errors.New("无效的静态出口操作。")
	}
}

func limitError(kind string) error {
	return fmt.Errorf("%s超过 16 MB。", kind)
}
