package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"reflect"
	"time"
)

// The ticket belongs to one authenticated connection only. Neither the
// renderer nor a subsequent service instance can present an old selection.
type serviceSession struct {
	net.Conn
	seq      uint64
	ticket   string // opaque capability issued by this worker
	prepared string // local fingerprint never sent to the worker
	device   string
}

func (c *tunnelClient) session() *serviceSession {
	if c == nil {
		return nil
	}
	s, _ := c.conn.(*serviceSession)
	return s
}
func routeFingerprint(route request) string {
	if route.Exit != nil {
		profile := *route.Exit
		if profile.validate() != nil {
			return ""
		}
		route.Exit = &profile
	}
	route.Seq = 0
	route.Action = ""
	raw, _ := json.Marshal(route)
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:])
}

func sameRelayPolicy(old, next request) bool {
	if old.Text == "" || old.Relay == "" || next.Relay == "" || old.Relay == next.Relay {
		return false
	}
	old.Relay = next.Relay
	old.Action, next.Action = "", ""
	old.Seq, next.Seq = 0, 0
	return reflect.DeepEqual(old, next)
}

func selectedAlias(config []byte) string {
	var v struct {
		Groups []struct {
			Name    string
			Proxies []string
		} `json:"proxy-groups"`
	}
	if json.Unmarshal(config, &v) != nil || len(v.Groups) != 1 || v.Groups[0].Name != relayName || len(v.Groups[0].Proxies) == 0 {
		return ""
	}
	return v.Groups[0].Proxies[0]
}

func (c *coreControl) selectAlias(ctx context.Context, alias string) error {
	task, done := context.WithTimeout(ctx, 2*time.Second)
	defer done()
	client := c.client()
	defer client.CloseIdleConnections()
	send := func(method, path string, data []byte) error {
		req, err := http.NewRequestWithContext(task, method, "http://localhost"+path, bytes.NewReader(data))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		response, err := client.Do(req)
		if err != nil {
			return err
		}
		response.Body.Close()
		if response.StatusCode != 204 && response.StatusCode != 200 {
			return errors.New("内核拒绝快速切换。")
		}
		return nil
	}
	path := "/proxies/" + relayName
	body, _ := json.Marshal(map[string]string{"name": alias})
	if err := send(http.MethodPut, path, body); err != nil {
		return err
	}
	var state struct{ Now string }
	if controllerJSON(task, client, "http://localhost"+path, "", &state) != nil || state.Now != alias {
		return errors.New("无法核实内核已切换到所选中转。")
	}
	return send(http.MethodDelete, "/connections", nil)
}

// Both configurations have already passed the privileged field whitelist.
// On any ambiguous result restore the previous selector or retire the core.
func (c *coreControl) switchRelay(ctx context.Context, config []byte) error {
	old, next := selectedAlias(c.config), selectedAlias(config)
	if old == "" || next == "" {
		return errors.New("没有可切换的中转组。")
	}
	updated, err := c.configure(config)
	if err != nil {
		return err
	}
	if err = c.selectAlias(ctx, next); err != nil {
		if ctx.Err() != nil || c.selectAlias(context.Background(), old) != nil {
			c.config = nil
		}
		return err
	}
	c.config = updated
	return nil
}

func standbyConfig(device string) ([]byte, error) {
	// Standby has no user endpoints, DNS listener, exposed port or packet route.
	return json.Marshal(map[string]any{
		"allow-lan": false, "log-level": "silent", "mode": "rule", "geo-auto-update": false,
		"profile": map[string]bool{"store-selected": false, "store-fake-ip": false},
		"tun":     map[string]any{"enable": false, "device": device, "stack": "gvisor"},
		"dns":     map[string]bool{"enable": false},
		"rules":   []string{"GEOSITE,cn,REJECT", "GEOIP,CN,REJECT,no-resolve", "MATCH,REJECT"},
	})
}
