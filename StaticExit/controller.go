package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"time"
)

// Only the process that launched the core can reach its private control socket.
// The elevated worker never forwards arbitrary controller requests to the UI.
type coreControl struct {
	socket string
	config []byte
	proxy  *proxyEndpoint
}

func (c *coreControl) configure(base []byte) ([]byte, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(base, &fields); err != nil {
		return nil, err
	}
	delete(fields, "external-controller")
	fields["external-controller-unix"], _ = json.Marshal(c.socket)
	if c.proxy != nil {
		fields["mixed-port"], _ = json.Marshal(c.proxy.Port)
		fields["authentication"], _ = json.Marshal([]string{c.proxy.Username + ":" + c.proxy.Password})
	}
	return json.Marshal(fields)
}

func (c *coreControl) client() *http.Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", c.socket)
		},
	}
	return &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func (c *coreControl) ready(ctx context.Context, process *coreProcess) error {
	check, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	client := c.client()
	defer client.CloseIdleConnections()
	for {
		var info struct{ Version string }
		if controllerJSON(check, client, "http://localhost/version", "", &info) == nil && info.Version != "" {
			return nil
		}
		select {
		case <-check.Done():
			return errors.New("内核控制接口启动超时。")
		case <-process.done:
			return errors.New("内核未能加载连接配置。")
		case <-time.After(60 * time.Millisecond):
		}
	}
}

func (c *coreControl) update(ctx context.Context, config []byte) error {
	client := c.client()
	defer client.CloseIdleConnections()
	task, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	send := func(method, path string, body []byte) error {
		req, err := http.NewRequestWithContext(task, method, "http://localhost"+path, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			return errors.New("未能联系运行中的内核。")
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusNoContent && resp.StatusCode != http.StatusOK {
			return errors.New("内核拒绝热切换配置。")
		}
		return nil
	}
	payload, err := json.Marshal(map[string]string{"payload": string(config)})
	if err != nil {
		return err
	}
	if err = send(http.MethodPut, "/configs?force=true", payload); err != nil {
		return err
	}
	var previous, next struct{ Rules json.RawMessage }
	if json.Unmarshal(c.config, &previous) != nil || json.Unmarshal(config, &next) != nil {
		return errors.New("无法确认分流规则。")
	}
	c.config = config
	if !bytes.Equal(previous.Rules, next.Rules) {
		// Existing connections may still use the old outbound. Treat a failed
		// reset as a failed switch so apply can restore the previous policy.
		if err := send(http.MethodDelete, "/connections", nil); err != nil {
			return errors.New("未能关闭使用旧分流规则的连接。")
		}
	}
	return nil
}

func (c *coreControl) apply(ctx context.Context, base []byte) error {
	config, err := c.configure(base)
	if err != nil {
		return err
	}
	old := c.config
	if err = c.update(ctx, config); err != nil {
		if rollback := c.update(context.Background(), old); rollback != nil {
			c.config = nil
			return errors.New("热切换和回退均失败，请恢复上次配置。")
		}
		return err
	}
	return nil
}

func newCoreControl(dir string, base []byte, proxy *proxyEndpoint) (*coreControl, error) {
	control := &coreControl{socket: filepath.Join(dir, "api.sock"), proxy: proxy}
	config, err := control.configure(base)
	if err != nil {
		return nil, err
	}
	control.config = config
	return control, nil
}
