package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"time"
)

// Only cache successful non-privileged checks. Key on the actual executable
// bytes and normalized nodes, including credentials, without storing either.
func (m *manager) validationKey(config []byte) string {
	if !filepath.IsAbs(m.cache) {
		return ""
	}
	file, err := os.Open(m.core)
	if err != nil {
		return ""
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxCoreSize {
		return ""
	}
	h := sha256.New()
	sum := sha256.Sum256(config)
	h.Write(sum[:])
	if _, err = io.Copy(h, io.LimitReader(file, maxCoreSize+1)); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (m *manager) validateSubscription(ctx context.Context, text string) error {
	// Hosts without a configured core can still store and parse subscriptions.
	if !filepath.IsAbs(m.core) {
		return nil
	}
	proxies, err := parseProxies([]byte(text))
	if err != nil {
		return err
	}
	config, err := json.Marshal(map[string]any{"proxies": proxies, "rules": []string{"MATCH,DIRECT"}, "mode": "rule"})
	if err != nil {
		return errors.New("无法准备订阅校验。")
	}
	return m.validateCoreConfig(ctx, config, false)
}

// Use placeholders for session-only listener details. The elevated worker
// always validates its own final configuration independently.
func (m *manager) validateRoute(ctx context.Context, req request) error {
	if !filepath.IsAbs(m.core) || !filepath.IsAbs(m.cache) {
		return errors.New("内核尚未就绪。")
	}
	host := systemProbeHost(req.Exit)
	var config []byte
	var err error
	if req.System {
		config, err = systemConfig(req, "utun", host)
	} else {
		config, err = makeConfig(req, &proxyEndpoint{Username: "worknook", Password: "validation"}, host)
	}
	if err != nil {
		return err
	}
	// The system worker uses a private, verified copy. Only a browser core
	// can use the manager's cache as its working directory.
	if req.ChinaDirect && !req.System {
		if err = prepareGeoData(m.core, m.cache); err != nil {
			return err
		}
	}
	return m.validateCoreConfig(ctx, config, req.ChinaDirect)
}

func (m *manager) validateCoreConfig(ctx context.Context, config []byte, geo bool) error {
	key := m.validationKey(config)
	file := filepath.Join(m.cache, "subscription-validation-v1.json")
	var entries []string
	if key != "" {
		if saved, err := readSettingsFile[[]string](file); err == nil && saved != nil && len(*saved) <= 16 {
			for _, value := range *saved {
				if raw, err := hex.DecodeString(value); err == nil && len(raw) == sha256.Size {
					entries = append(entries, value)
				}
			}
			if slices.Contains(entries, key) {
				return nil
			}
		}
	}
	dir, err := os.MkdirTemp("", "worknook-subscription-check-")
	if err != nil {
		return errors.New("无法创建订阅校验目录。")
	}
	defer os.RemoveAll(dir)
	if geo {
		if err := prepareGeoData(m.core, dir); err != nil {
			return err
		}
	}
	check, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(check, m.core, "-t", "-d", dir, "-f", "-")
	cmd.Stdin = bytes.NewReader(config)
	cmd.Env = coreEnvironment()
	configureProcess(cmd)
	if err := cmd.Run(); err != nil {
		return errors.New("订阅未通过 Mihomo 内核校验，原订阅保持不变。")
	}
	if key != "" && m.validationKey(config) == key {
		entries = append(entries, key)
		_ = writeSettingsFile(file, entries[max(0, len(entries)-16):])
	}
	return nil
}
