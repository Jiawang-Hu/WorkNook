package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"os/exec"
	"slices"
	"strconv"
	"time"
)

// Use the same macOS resolver and HTTPS path as the standalone client, even
// when the Go binary was built without cgo. Only fixed public probes can run.
type macProbeTransport struct{}

func systemProbeClient() *http.Client {
	return &http.Client{Transport: macProbeTransport{}, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func systemProbeCommand(ctx context.Context, address string) (*exec.Cmd, error) {
	if address != systemWebURL && address != "https://api6.ipify.org/" && !slices.Contains(probeTargets(ipv4Probe, true), address) {
		return nil, errors.New("未知的系统出口检测地址。")
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/curl", "-q", "--silent", "--show-error",
		"--noproxy", "*", "--proxy", "", "--proto", "=https", "--connect-timeout", "10", "--max-time", "10",
		"--write-out", "\n%{http_code}")
	if address == systemWebURL {
		cmd.Args = append(cmd.Args, "--output", "/dev/null")
	} else {
		cmd.Args = append(cmd.Args, "--max-filesize", "1024")
	}
	cmd.Args = append(cmd.Args, address)
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	return cmd, nil
}

func (macProbeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	cmd, err := systemProbeCommand(req.Context(), req.URL.String())
	if err != nil {
		return nil, err
	}
	out, err := cmd.Output()
	if err != nil {
		if req.Context().Err() != nil {
			return nil, req.Context().Err()
		}
		var exit *exec.ExitError
		if !errors.As(err, &exit) {
			return nil, &siteFailure{"本机 curl 组件不可用。"}
		}
		switch exit.ExitCode() {
		case 60, 51, 58, 77, 83, 90, 91:
			return nil, errProbeTLS
		case 28:
			return nil, context.DeadlineExceeded
		case 5, 6:
			return nil, &siteFailure{"查询域名解析失败，请检查系统 DNS。"}
		case 35, 52, 55, 56:
			return nil, &siteFailure{"代理链路的 TLS 连接中断，请检查中转或静态代理。"}
		case 63:
			return nil, &siteFailure{"公网 IP 查询服务返回的数据超出预期。"}
		default:
			return nil, &siteFailure{"无法完成公网出口检测（连接错误 " + strconv.Itoa(exit.ExitCode()) + "）。"}
		}
	}
	return systemProbeResponse(out)
}

func systemProbeResponse(out []byte) (*http.Response, error) {
	i := bytes.LastIndexByte(out, '\n')
	if i < 0 || i > 1024 || len(out)-i != 4 {
		return nil, &siteFailure{"出口查询响应格式无效。"}
	}
	code, err := strconv.Atoi(string(out[i+1:]))
	if err != nil || code < 100 || code > 599 {
		return nil, &siteFailure{"出口查询 HTTP 状态无效。"}
	}
	return &http.Response{StatusCode: code, Body: io.NopCloser(bytes.NewReader(out[:i]))}, nil
}
