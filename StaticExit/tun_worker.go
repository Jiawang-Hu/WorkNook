package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"reflect"
	"runtime"
	"time"
)

const maxCoreSize = 96 << 20

// Pinned executable hashes. Windows amd64 is built with the WorkNook
// adapter lifecycle patch, all other targets use the upstream binaries.
var tunCoreHashes = map[string]string{
	"darwin/arm64":  "059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05",
	"windows/amd64": "a111eb918773c9eb31b61e7480520d033b4059dcb452bf42f566464746527cd6",
	"windows/arm64": "3e673a3fe151bc27648a04a48067512fc51cf2995703869d4d0ce4045b9a4d16",
}

func approvedCore(path string, destination io.Writer) error {
	expected := tunCoreHashes[runtime.GOOS+"/"+runtime.GOARCH]
	if expected == "" {
		return errors.New("当前系统架构未配置受验证的 TUN 内核。")
	}
	file, err := os.Open(path)
	if err != nil {
		return errors.New("无法读取所选 Mihomo。")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxCoreSize {
		return errors.New("所选 Mihomo 文件无效。")
	}
	digest := sha256.New()
	n, err := io.Copy(io.MultiWriter(digest, destination), io.LimitReader(file, maxCoreSize+1))
	if err != nil || n > maxCoreSize || hex.EncodeToString(digest.Sum(nil)) != expected {
		return errors.New("系统级 TUN 需要 Mihomo " + tunVersion + " 对应架构的已验证内核，请重新选择该版本。")
	}
	return nil
}

type tunnelLaunch struct {
	Address     string `json:"address"`
	Token       string `json:"token"`
	Certificate []byte `json:"certificate"`
	Core        string `json:"core"`
}

type tunnelCommand struct {
	Seq    uint64  `json:"seq,omitempty"`
	Ticket string  `json:"ticket,omitempty"`
	Action string  `json:"action"`
	Route  request `json:"route,omitempty"`
}

type tunnelReply struct {
	ZonePending bool           `json:"zonePending,omitempty"`
	Seq         uint64         `json:"seq,omitempty"`
	Version     int            `json:"version,omitempty"`
	Ticket      string         `json:"ticket,omitempty"`
	Fast        bool           `json:"fast,omitempty"`
	StopMS      int64          `json:"stopMS,omitempty"`
	ZoneError   string         `json:"zoneError,omitempty"`
	Proxy       *proxyEndpoint `json:"proxy,omitempty"`
	Rows        []nodeLatency  `json:"rows,omitempty"`
	Pending     bool           `json:"pending,omitempty"`
	Token       string         `json:"token,omitempty"`
	Device      string         `json:"device,omitempty"`
	Running     bool           `json:"running,omitempty"`
	Warm        bool           `json:"warm,omitempty"`
	Error       string         `json:"error,omitempty"`
}

type tunnelClient struct {
	conn    net.Conn
	scanner *bufio.Scanner
}

func tunnelCertificate() (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: now.Add(-time.Minute), NotAfter: now.Add(2 * time.Hour),
		IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, err
}

func newTunnel(ctx context.Context, core string) (*tunnelClient, error) {
	if err := approvedCore(core, io.Discard); err != nil {
		return nil, err
	}
	cert, err := tunnelCertificate()
	if err != nil {
		return nil, errors.New("无法建立本地网络服务通道。")
	}
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return nil, errors.New("无法建立本地网络服务通道。")
	}
	defer listener.Close()
	stopAccept := context.AfterFunc(ctx, func() { _ = listener.Close() })
	defer stopAccept()

	dir, err := os.MkdirTemp("", "worknook-tun-link-")
	if err != nil {
		return nil, errors.New("无法创建临时网络服务目录。")
	}
	defer os.RemoveAll(dir)
	token := make([]byte, 32)
	if _, err := rand.Read(token); err != nil {
		return nil, errors.New("无法建立本地网络服务通道。")
	}
	handoff := tunnelLaunch{listener.Addr().String(), hex.EncodeToString(token), cert.Certificate[0], core}
	manifest := filepath.Join(dir, "session.json")
	if err := writeSettingsFile(manifest, handoff); err != nil {
		return nil, errors.New("无法创建临时网络服务文件。")
	}
	self, err := os.Executable()
	if err != nil {
		return nil, errors.New("无法定位 WorkNook 网络服务。")
	}
	authContext, cancel := context.WithTimeout(ctx, 55*time.Second)
	defer cancel()
	endAuth := context.AfterFunc(authContext, func() { _ = listener.Close() })
	defer endAuth()
	launchResult := make(chan error, 1)
	go func() {
		launchErr := launchTunnelWorker(self, manifest)
		// The installed service acknowledges the spawn and connects independently.
		if launchErr == nil {
			return
		}
		launchResult <- launchErr
		_ = listener.Close()
	}()
	for {
		raw, err := listener.AcceptTCP()
		if err != nil {
			select {
			case launchErr := <-launchResult:
				if launchErr != nil {
					return nil, launchErr
				}
			default:
			}
			return nil, errors.New("网络服务启动超时，请检查服务安装状态后重试。")
		}
		conn := tls.Server(raw, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13})
		_ = conn.SetDeadline(time.Now().Add(4 * time.Second))
		scanner := tunnelScanner(conn)
		var hello tunnelReply
		if readTunnelLine(scanner, &hello) != nil || subtle.ConstantTimeCompare([]byte(hello.Token), []byte(handoff.Token)) != 1 {
			_ = conn.Close()
			continue
		}
		if hello.Error != "" {
			_ = conn.Close()
			return nil, errors.New(hello.Error)
		}
		_ = conn.SetDeadline(time.Time{})
		if hello.Version >= 2 {
			return &tunnelClient{&serviceSession{Conn: conn}, scanner}, nil
		}
		return &tunnelClient{conn, scanner}, nil
	}
}

func tunnelScanner(in io.Reader) *bufio.Scanner {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(nil, maxMessage)
	return scanner
}

func readTunnelLine(scanner *bufio.Scanner, output any) error {
	if !scanner.Scan() {
		return io.ErrUnexpectedEOF
	}
	return json.Unmarshal(scanner.Bytes(), output)
}

func (c *tunnelClient) send(ctx context.Context, command tunnelCommand) (tunnelReply, error) {
	var reply tunnelReply
	limit := time.Now().Add(18 * time.Second)
	if command.Action == "start" {
		// Allow validation, a failed reload, rollback, and cleanup to finish.
		limit = time.Now().Add(45 * time.Second)
	}
	if deadline, ok := ctx.Deadline(); ok && deadline.Before(limit) {
		limit = deadline
	}
	if err := c.conn.SetDeadline(limit); err != nil {
		return reply, errors.New("网络服务已退出。")
	}
	session := c.session()
	if session != nil {
		session.seq++
		command.Seq = session.seq
	}
	if ctx.Err() != nil {
		return reply, ctx.Err()
	}
	if json.NewEncoder(c.conn).Encode(command) != nil {
		c.close()
		return reply, errors.New("网络服务通信失败。")
	}
	// A single reader still owns the response stream. Interrupt has no reply,
	// is scoped to this operation ID, and is joined before another write.
	if session != nil && command.Action != "stop" {
		sent := make(chan struct{})
		stop := context.AfterFunc(ctx, func() {
			defer close(sent)
			_ = c.conn.SetWriteDeadline(time.Now().Add(200 * time.Millisecond))
			_ = json.NewEncoder(c.conn).Encode(tunnelCommand{Action: "interrupt", Seq: command.Seq})
			_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		})
		defer func() {
			if !stop() {
				<-sent
			}
		}()
	}
	if readTunnelLine(c.scanner, &reply) != nil || reply.Seq != command.Seq {
		c.close()
		return reply, errors.New("网络服务连接已中断。")
	}
	if session != nil && reply.Device != "" {
		session.device = reply.Device
	}
	if session != nil {
		switch command.Action {
		case "prepare", "start":
			if reply.Error == "" && reply.Ticket != "" {
				session.prepared = routeFingerprint(command.Route)
				session.ticket = reply.Ticket
			} else if !reply.Running {
				session.prepared, session.ticket = "", ""
			}
		case "stop":
			if !reply.Warm || reply.Ticket != session.ticket {
				session.prepared, session.ticket = "", ""
			}
		}
	}
	if reply.Error != "" {
		return reply, errors.New(reply.Error)
	}
	return reply, nil
}

func (c *tunnelClient) close() { _ = c.conn.Close() }

func runTunnelWorker(manifest string) error {
	if !tunnelWorkerPrivileged() {
		return errors.New("网络服务需要管理员授权。")
	}
	var session *tunnelLaunch
	if runtime.GOOS == "darwin" {
		if manifest != "-" || json.NewDecoder(io.LimitReader(os.Stdin, 8192)).Decode(&session) != nil {
			return errors.New("网络服务会话已失效。")
		}
	} else {
		info, err := os.Lstat(manifest)
		if !filepath.IsAbs(manifest) || err != nil || !info.Mode().IsRegular() || info.Size() > 8192 {
			return errors.New("网络服务会话已失效。")
		}
		session, err = readSettingsFile[tunnelLaunch](manifest)
		if err != nil {
			return err
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), tunnelSignals()...)
	defer stop()
	return runTunnelSession(ctx, session, nil)
}

func runTunnelSession(ctx context.Context, session *tunnelLaunch, timezone *timezoneSession) error {
	if session == nil {
		return errors.New("网络服务会话已失效。")
	}
	ip, err := netip.ParseAddrPort(session.Address)
	if err != nil || ip.Addr() != netip.MustParseAddr("127.0.0.1") || len(session.Token) != 64 || !filepath.IsAbs(session.Core) {
		return errors.New("网络服务会话无效。")
	}
	cert, err := x509.ParseCertificate(session.Certificate)
	if err != nil {
		return errors.New("网络服务会话无效。")
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	dialer := tls.Dialer{NetDialer: &net.Dialer{Timeout: 5 * time.Second}, Config: &tls.Config{ServerName: "127.0.0.1", RootCAs: pool, MinVersion: tls.VersionTLS13}}
	connection, err := dialer.DialContext(ctx, "tcp4", session.Address)
	if err != nil {
		return err
	}
	defer connection.Close()
	encoder := json.NewEncoder(connection)
	release, err := lockSystemTunnel()
	if err != nil {
		_ = encoder.Encode(tunnelReply{Token: session.Token, Error: "无法独占系统网络服务，请先断开其他 WorkNook TUN 会话。"})
		return err
	}
	defer release()
	dir, err := privateTunnelDirectory()
	if err != nil {
		_ = encoder.Encode(tunnelReply{Token: session.Token, Error: "无法创建管理员专用网络服务目录。"})
		return err
	}
	defer os.RemoveAll(dir)
	engine := filepath.Join(dir, "mihomo")
	if runtime.GOOS == "windows" {
		engine += ".exe"
	}
	file, err := os.OpenFile(engine, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0700)
	if err != nil {
		_ = encoder.Encode(tunnelReply{Token: session.Token, Error: "无法准备系统网络内核。"})
		return err
	}
	err = approvedCore(session.Core, file)
	closeErr := file.Close()
	if err != nil {
		_ = encoder.Encode(tunnelReply{Token: session.Token, Error: err.Error()})
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := prepareGeoData(session.Core, dir); err != nil {
		_ = encoder.Encode(tunnelReply{Token: session.Token, Error: err.Error()})
		return err
	}
	hello := tunnelReply{Token: session.Token}
	if runtime.GOOS == "windows" {
		hello.Version = 2
	}
	if err := encoder.Encode(hello); err != nil {
		return err
	}
	return serveTunnelSession(ctx, connection, func(ctx context.Context, config []byte) error {
		// Validate in the worker's private directory with the already pinned binary.
		check, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(check, engine, "-t", "-d", dir, "-f", "-")
		cmd.Dir, cmd.Env, cmd.Stdin = dir, tunnelEnvironment(dir), bytes.NewReader(config)
		if err := configureTunnelProcess(cmd); err != nil {
			return err
		}
		if cmd.Run() != nil {
			return errors.New("系统级配置未通过内核校验，未切换线路。")
		}
		return nil
	}, func(ctx context.Context, config []byte, device string) (*coreProcess, error) {
		var endpoint *proxyEndpoint
		if runtime.GOOS == "darwin" {
			var err error
			endpoint, err = newProxyEndpoint()
			if err != nil {
				return nil, err
			}
		}
		control, err := newCoreControl(dir, config, endpoint)
		if err != nil {
			return nil, err
		}
		process, err := startTunnelCore(engine, dir, control.config)
		if err != nil {
			return nil, err
		}
		process.control = control
		if err = control.ready(ctx, process); err != nil {
			_ = stopTunnelCore(process, device)
			return nil, err
		}
		return process, nil
	}, stopTunnelCore, timezone)
}

func serveTunnel(ctx context.Context, connection net.Conn, validate func([]byte) error, launch func([]byte, string) (*coreProcess, error), stop func(*coreProcess, string) error, timezone *timezoneSession) error {
	return serveTunnelSession(ctx, connection, func(_ context.Context, b []byte) error { return validate(b) }, func(_ context.Context, b []byte, d string) (*coreProcess, error) { return launch(b, d) }, stop, timezone)
}
func serveTunnelSession(ctx context.Context, connection net.Conn, validate func(context.Context, []byte) error, launch func(context.Context, []byte, string) (*coreProcess, error), stop func(*coreProcess, string) error, timezone *timezoneSession) error {
	var current *coreProcess
	var device string
	var prepared []byte
	var preparedRoute request
	var ticket string
	var canActivate bool
	active := false
	sessionCtx := ctx
	var zonePending chan error
	var zoneError string
	finishZone := func(err error) {
		zonePending = nil
		zoneError = ""
		if err != nil {
			zoneError = "原系统时区尚未恢复。" + err.Error()
		}
	}
	if timezone != nil {
		defer func() {
			if zonePending != nil {
				finishZone(<-zonePending)
			}
			cleanup, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = timezone.restore(cleanup)
		}()
	}
	defer func() {
		if current != nil && !active && (prepared != nil || runtime.GOOS == "windows") {
			_ = stop(current, "")
		} else {
			_ = stop(current, device)
		}
	}()
	var probes manager
	defer probes.stopLatency()
	encoder := json.NewEncoder(connection)
	type operation struct {
		command tunnelCommand
		ctx     context.Context
		cancel  context.CancelFunc
	}
	commands := make(chan operation)
	disconnected := make(chan struct{})
	go func() {
		defer close(disconnected)
		scanner := tunnelScanner(connection)
		var pending operation
		defer func() {
			if pending.cancel != nil {
				pending.cancel()
			}
		}()
		for scanner.Scan() {
			var command tunnelCommand
			if json.Unmarshal(scanner.Bytes(), &command) != nil {
				return
			}
			if command.Action == "interrupt" {
				if pending.cancel != nil && command.Seq != 0 && command.Seq == pending.command.Seq {
					pending.cancel()
				}
				continue
			}
			task, cancel := context.WithCancel(ctx)
			pending = operation{command, task, cancel}
			select {
			case commands <- pending:
			case <-ctx.Done():
				return
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-disconnected:
			return nil
		case err := <-zonePending:
			finishZone(err)
			continue
		case op := <-commands:
			command, ctx := op.command, op.ctx
			reply := tunnelReply{Seq: command.Seq}

			wasPrepared := canActivate
			canActivate = false
			switch command.Action {
			case "timezone", "restoreTimezone":
				if zonePending != nil {
					finishZone(<-zonePending)
				}
				zoneError = ""
				if timezone == nil {
					reply.Error = "当前网络服务不支持时区设置。"
					break
				}
				var err error
				if command.Action == "restoreTimezone" {
					err = timezone.restore(ctx)
				} else if !active || current == nil || !current.running() {
					err = errors.New("请先建立系统级连接。")
				} else {
					err = timezone.apply(ctx, command.Route.Text)
				}
				if err != nil {
					reply.Error = err.Error()
				}
			case "startLatency":
				if current == nil || current.control == nil || !current.running() ||
					(!active && (prepared == nil || current.info.Relay == "" || command.Route.Text != current.source)) {
					reply.Error = "当前系统连接已停止。"
					break
				}
				probes.startLatency(request{Text: current.source, Relay: command.Route.Relay}, current)
			case "cancelLatency":
				probes.stopLatency()
			case "latencyResult":
				job := probes.latency
				if job == nil {
					reply.Error = "测速已结束。"
					break
				}
				select {
				case <-job.done:
					probes.latency = nil
					if job.err != nil {
						reply.Error = job.err.Error()
					} else {
						reply.Rows = job.rows
					}
				default:
					reply.Pending = true
					reply.Rows = job.progress()
				}
			case "standby":
				if runtime.GOOS != "windows" || active {
					reply.Error = "无法准备待机内核。"
					break
				}
				if current == nil || !current.running() {
					device = tunnelDevice()
					prepared = nil
					config, err := standbyConfig(device)
					if err == nil {
						current, err = launch(ctx, config, "")
					}
					if err != nil {
						reply.Error = err.Error()
						break
					}
				}
				reply.Warm, reply.Device = true, device
			case "prepare":
				probes.stopLatency()
				if runtime.GOOS != "windows" || active {
					reply.Error = "当前连接无法预加载。"
					break
				}
				if device == "" {
					device = tunnelDevice()
				}
				// Only the outer operation differs between preload and connect.
				// Compare every route field, including credentials and bypass rules.
				command.Route.System = true
				command.Route.Action = ""
				command.Route.Seq = 0
				if prepared != nil && current != nil && current.running() && current.control != nil && reflect.DeepEqual(command.Route, preparedRoute) {
					reply.Warm, reply.Device = true, device
					break
				}
				config, err := systemConfig(command.Route, device, systemProbeHost(command.Route.Exit))
				if err == nil && !(current != nil && current.running() && bytes.Equal(prepared, config)) {
					err = validate(ctx, config)
					if err == nil {
						var idle []byte
						idle, err = withTunnelEnabled(config, false)
						if err == nil && current != nil && current.running() && current.control != nil {
							err = current.control.apply(ctx, idle)
						} else if err == nil {
							current, err = launch(ctx, idle, "")
						}
						if err == nil {
							prepared = config
						}
					}
				}
				if err != nil {
					if current != nil && current.control != nil && current.control.config == nil {
						_ = stop(current, "")
						current, prepared = nil, nil
					}
					reply.Error = err.Error()
				} else {
					preparedRoute = command.Route
					current.info.Relay = command.Route.Relay
					current.source = command.Route.Text
					reply.Warm = true
					reply.Device = device
				}
			case "start", "activate":
				probes.stopLatency()
				// Validate a replacement before tearing down the current TUN device.
				var err error
				candidate := device
				if current == nil || !current.running() || current.control == nil {
					candidate = tunnelDevice()
				}
				host := systemProbeHost(command.Route.Exit)
				command.Route.System = true
				var config []byte
				if command.Action == "activate" {
					ticketOK := ticket != "" && command.Ticket == ticket
					if (!ticketOK && (command.Seq != 0 || !wasPrepared || command.Ticket != "")) || active || prepared == nil || current == nil || !current.running() || current.control == nil {
						reply.Error = "预加载的线路已失效，请重新连接。"
						break
					}
					command.Route, config = preparedRoute, prepared
				} else {
					config, err = systemConfig(command.Route, candidate, host)
				}
				fast := runtime.GOOS == "windows" && active && err == nil && current != nil && current.running() && current.control != nil && sameRelayPolicy(preparedRoute, command.Route) && selectedAlias(config) != ""
				ready := err == nil && !active && current != nil && current.running() && current.control != nil && bytes.Equal(prepared, config)
				if command.Action == "activate" && !ready {
					reply.Error = "预加载的线路已失效，请重新连接。"
					break
				}
				if fast {
					err = current.control.switchRelay(ctx, config)
					reply.Fast = err == nil
					if current.control.config == nil {
						_ = stop(current, device)
						current = nil
						prepared = nil
					}
				} else if ready {
					err = current.control.switchTunnel(ctx, true, systemProbeHost(command.Route.Exit))
					if err != nil {
						_ = stop(current, device)
						current, prepared = nil, nil
					}
				} else if err == nil {
					err = validate(ctx, config)
				}
				if !fast && !ready && err == nil && current != nil && current.running() && current.control != nil {
					err = current.control.apply(ctx, config)
					if current.control.config == nil {
						_ = stop(current, device)
						current = nil
					}
				} else if !fast && !ready && err == nil {
					if err = stop(current, device); err == nil {
						device = candidate
						current, err = launch(ctx, config, device)
					}
				}
				if err == nil {
					active = true
					if prepared != nil {
						prepared = config
						preparedRoute = command.Route
						preparedRoute.Action = ""
						preparedRoute.Seq = 0
					}
					current.info.Relay = command.Route.Relay
					current.source = command.Route.Text
					if current.control != nil {
						reply.Proxy = current.control.proxy
					}
				}
				if err != nil {
					reply.Error = err.Error()
				}
				if active && current != nil && current.running() {
					reply.Device = device
					reply.Running = true
				}
			case "stop":
				begin := time.Now()
				if probes.latency != nil {
					probes.latency.cancel()
				}
				if timezone != nil && zonePending == nil {
					zonePending = make(chan error, 1)
					go func(result chan<- error) {
						cleanup, cancel := context.WithTimeout(sessionCtx, 10*time.Second)
						defer cancel()
						result <- timezone.restore(cleanup)
					}(zonePending)
				}
				warm := prepared != nil && current != nil && current.running() && current.control != nil
				if warm && active {
					warm = current.control.setTunnel(ctx, false) == nil
					if warm && command.Seq == 0 {
						warm = waitTunnelRelease(ctx, 3*time.Second, func() bool { return tunnelInterfaceActive(device) })
					}
				}
				if warm {
					active = false
					reply.Warm = true
				} else {
					if err := stop(current, device); err != nil {
						reply.Error = err.Error()
					}
					current = nil
					device = ""
					prepared = nil
					active = false
				}
				reply.StopMS = time.Since(begin).Milliseconds()
				if zonePending != nil && command.Seq == 0 {
					finishZone(<-zonePending)
					if reply.Error == "" {
						reply.Error = zoneError
					}
				}
			case "status":
				reply.Running = active && current != nil && current.running()
				reply.Warm = !active && prepared != nil && current != nil && current.running()
				reply.Device = device
			default:
				return errors.New("无效的网络服务命令。")
			}
			if command.Action == "prepare" && reply.Error != "" && !active {
				// Revoke the old ticket, but retain the validated config for
				// a later, explicit prepare of the original selection.
				ticket = ""
			}
			if prepared == nil {
				ticket = ""
			}
			if prepared != nil && reply.Error == "" && command.Seq != 0 {
				switch command.Action {
				case "prepare", "start":
					ticket = rand.Text()
					reply.Ticket = ticket
				case "stop":
					reply.Ticket = ticket
				}
			}
			reply.ZonePending = zonePending != nil
			reply.ZoneError = zoneError
			op.cancel()
			canActivate = command.Action == "prepare" && reply.Warm && reply.Error == ""
			if encoder.Encode(reply) != nil {
				return io.ErrClosedPipe
			}
			if command.Action == "stop" {
				// Join cancelled probes before the next command can modify the
				// core, without delaying the verified stop acknowledgement.
				probes.stopLatency()
			}
		}
	}
}

func tunnelDevice() string {
	if runtime.GOOS == "darwin" {
		return "utun"
	}
	var id [5]byte
	_, _ = rand.Read(id[:])
	return "WorkNook-" + hex.EncodeToString(id[:])
}

func startTunnelCore(engine, dir string, config []byte) (*coreProcess, error) {
	cmd := exec.Command(engine, "-d", dir, "-f", "-")
	cmd.Dir = dir
	cmd.Env = tunnelEnvironment(dir)
	if runtime.GOOS == "windows" {
		var settings struct {
			Tun struct {
				Device string
				Enable bool
			}
		}
		if json.Unmarshal(config, &settings) == nil && !settings.Tun.Enable && settings.Tun.Device != "" {
			cmd.Env = append(cmd.Env, "WORKNOOK_IDLE_ADAPTER="+settings.Tun.Device)
		}
	}
	cmd.Stdin = bytes.NewReader(config)
	if err := configureTunnelProcess(cmd); err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, errors.New("系统级 Mihomo 内核无法启动。")
	}
	if err := trackTunnelProcess(cmd.Process); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, errors.New("无法绑定系统网络内核的生命周期。")
	}
	process := &coreProcess{cmd: cmd, done: make(chan struct{})}
	go func() { _ = cmd.Wait(); close(process.done) }()
	return process, nil
}

func closeIdleTunnelCore(process *coreProcess) {
	// Let the Windows core release its device handle on orderly service exit.
	if process.running() && signalTunnelProcess(process.cmd.Process) == nil {
		select {
		case <-process.done:
			return
		case <-time.After(4 * time.Second):
		}
	}
	process.stop()
}

func stopTunnelCore(process *coreProcess, device string) error {
	if process == nil {
		return nil
	}
	if runtime.GOOS == "windows" && device == "" {
		// A prepared process has never activated TUN, or already released it.
		closeIdleTunnelCore(process)
		return nil
	}
	forced := false
	if process.running() {
		if runtime.GOOS == "windows" && process.control != nil {
			task, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			released := process.control.setTunnel(task, false) == nil &&
				waitTunnelRelease(task, time.Second, func() bool { return tunnelInterfaceActive(device) })
			cancel()
			if released {
				closeIdleTunnelCore(process)
				return nil
			}
		}
		if err := signalTunnelProcess(process.cmd.Process); err != nil {
			process.stop()
			forced = true
		}
		select {
		case <-process.done:
		case <-time.After(10 * time.Second):
			process.stop()
			forced = true
		}
	}
	if !waitTunnelRelease(context.Background(), 3*time.Second, func() bool { return tunnelInterfaceActive(device) }) {
		return errors.New("系统仍检测到 WorkNook 虚拟网卡，请检查网络设置后重试。")
	}
	if forced {
		return errors.New("网络内核未响应退出信号，已停止并核对虚拟网卡。请检查系统 DNS。")
	}
	return nil
}

func waitTunnelRelease(ctx context.Context, budget time.Duration, active func() bool) bool {
	wait, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	for pause := 20 * time.Millisecond; ; pause = min(pause*2, 200*time.Millisecond) {
		signal := networkSignal()
		if !active() {
			return true
		}
		select {
		case <-wait.Done():
			return false
		case <-signal:
		case <-time.After(pause):
		}
	}
}
