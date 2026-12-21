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
	"runtime"
	"strings"
	"time"
)

const maxCoreSize = 96 << 20

// SHA-256 digests of the executable bytes from the official, checksum-verified release archives.
var tunCoreHashes = map[string]string{
	"darwin/arm64":  "059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05",
	"windows/amd64": "91252a65f22b21fe9185872f38b58e793c994bd2a3749df2327612c827eef292",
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
		return errors.New("系统级 TUN 需要 Mihomo " + tunVersion + " 对应架构的官方内核，请重新选择该版本。")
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
	Action string  `json:"action"`
	Route  request `json:"route,omitempty"`
}

type tunnelReply struct {
	Proxy   *proxyEndpoint `json:"proxy,omitempty"`
	Rows    []nodeLatency  `json:"rows,omitempty"`
	Pending bool           `json:"pending,omitempty"`
	Token   string         `json:"token,omitempty"`
	Device  string         `json:"device,omitempty"`
	Running bool           `json:"running,omitempty"`
	Error   string         `json:"error,omitempty"`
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
		// macOS launchd acknowledges the spawn. The worker then connects
		// independently, whereas Windows waits for the worker to exit.
		if runtime.GOOS == "darwin" && launchErr == nil {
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
			return nil, errors.New("网络服务启动超时，请完成系统授权后重试。")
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
		limit = limit.Add(10 * time.Second)
	}
	if deadline, ok := ctx.Deadline(); ok && deadline.Before(limit) {
		limit = deadline
	}
	if err := c.conn.SetDeadline(limit); err != nil {
		return reply, errors.New("网络服务已退出。")
	}
	if json.NewEncoder(c.conn).Encode(command) != nil || readTunnelLine(c.scanner, &reply) != nil {
		c.close()
		return reply, errors.New("网络服务连接已中断。")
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
	connection, err := dialer.DialContext(context.Background(), "tcp4", session.Address)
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
	if err := encoder.Encode(tunnelReply{Token: session.Token}); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), tunnelSignals()...)
	defer stop()
	return serveTunnel(ctx, connection, func(config []byte) error {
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
	}, func(config []byte) (*coreProcess, error) {
		if runtime.GOOS != "darwin" {
			return startTunnelCore(engine, dir, config)
		}
		endpoint, err := newProxyEndpoint()
		if err != nil {
			return nil, err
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
			_ = stopTunnelCore(process, tunnelDevice())
			return nil, err
		}
		return process, nil
	}, stopTunnelCore)
}

func serveTunnel(ctx context.Context, connection net.Conn, validate func([]byte) error, launch func([]byte) (*coreProcess, error), stop func(*coreProcess, string) error) error {
	var current *coreProcess
	var device string
	defer func() { _ = stop(current, device) }()
	var probes manager
	defer probes.stopLatency()
	encoder := json.NewEncoder(connection)
	commands := make(chan tunnelCommand)
	disconnected := make(chan struct{})
	go func() {
		defer close(disconnected)
		scanner := tunnelScanner(connection)
		for scanner.Scan() {
			var command tunnelCommand
			if json.Unmarshal(scanner.Bytes(), &command) != nil {
				return
			}
			select {
			case commands <- command:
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
		case command := <-commands:
			var reply tunnelReply
			switch command.Action {
			case "startLatency":
				if current == nil || current.control == nil || !current.running() {
					reply.Error = "当前系统连接已停止。"
					break
				}
				probes.current = current
				probes.startLatency(request{Text: current.source, Relay: command.Route.Relay})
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
				}
			case "start":
				probes.stopLatency()
				// Validate a replacement before tearing down the current TUN device.
				var err error
				candidate := tunnelDevice()
				host := systemProbeHost(command.Route.Exit)
				command.Route.System = true
				var config []byte
				config, err = systemConfig(command.Route, candidate, host)
				if err == nil {
					err = validate(config)
				}
				if err == nil && current != nil && current.running() && current.control != nil {
					err = current.control.apply(ctx, config)
					if current.control.config == nil {
						_ = stop(current, device)
						current = nil
					}
				} else if err == nil {
					if err = stop(current, device); err == nil {
						device = candidate
						current, err = launch(config)
					}
				}
				if err == nil {
					current.info.Relay = command.Route.Relay
					current.source = command.Route.Text
					if current.control != nil {
						reply.Proxy = current.control.proxy
					}
				}
				if err != nil {
					reply.Error = err.Error()
				}
				if current != nil && current.running() {
					reply.Device = device
					reply.Running = true
				}
			case "stop":
				probes.stopLatency()
				if err := stop(current, device); err != nil {
					reply.Error = err.Error()
				} else {
					current = nil
					device = ""
				}
			case "status":
				reply.Running = current != nil && current.running()
				reply.Device = device
			default:
				return errors.New("无效的网络服务命令。")
			}
			if encoder.Encode(reply) != nil {
				return io.ErrClosedPipe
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
	cmd.Stdin = bytes.NewReader(config)
	if err := configureTunnelProcess(cmd); err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, errors.New("系统级 Mihomo 内核无法启动。")
	}
	process := &coreProcess{cmd: cmd, done: make(chan struct{})}
	go func() { _ = cmd.Wait(); close(process.done) }()
	return process, nil
}

func stopTunnelCore(process *coreProcess, device string) error {
	if process == nil {
		return nil
	}
	forced := false
	if process.running() {
		_ = signalTunnelProcess(process.cmd.Process)
		select {
		case <-process.done:
		case <-time.After(10 * time.Second):
			process.stop()
			forced = true
		}
	}
	for i := 0; i < 15; i++ {
		if !tunnelInterfaceActive(device) {
			if forced {
				return errors.New("网络内核未响应退出信号，已停止并核对虚拟网卡。请检查系统 DNS。")
			}
			return nil
		}
		time.Sleep(200 * time.Millisecond)
	}
	return errors.New("系统仍检测到 WorkNook 虚拟网卡，请检查网络设置后重试。")
}

func tunnelInterfaceActive(device string) bool {
	interfaces, _ := net.Interfaces()
	for _, item := range interfaces {
		if device == "utun" {
			if !strings.HasPrefix(item.Name, "utun") {
				continue
			}
		} else if device != "*" && item.Name != device {
			continue
		}
		addrs, _ := item.Addrs()
		for _, address := range addrs {
			ip, err := netip.ParsePrefix(address.String())
			if err == nil && tunNetwork.Contains(ip.Addr()) {
				return true
			}
		}
	}
	return false
}
