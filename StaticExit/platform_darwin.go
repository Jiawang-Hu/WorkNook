package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

func platformTimezone() zoneSystem {
	return zoneSystem{readDarwinTimezone, setDarwinTimezone, func(value string) (string, error) {
		path, err := filepath.EvalSymlinks(filepath.Join("/var/db/timezone/zoneinfo", value))
		if err == nil {
			if _, zone, ok := strings.Cut(path, "/zoneinfo/"); ok && validZone(zone) {
				return zone, nil
			}
		}
		return value, nil
	}}
}

func readDarwinTimezone(context.Context) (string, error) {
	link, err := os.Readlink("/etc/localtime")
	if err == nil {
		if _, zone, ok := strings.Cut(link, "/zoneinfo/"); ok && validZone(zone) {
			return zone, nil
		}
	}
	return "", errors.New("无法读取 macOS 系统时区。")
}

func setDarwinTimezone(ctx context.Context, zone string) error {
	if !validZone(zone) {
		return errors.New("macOS 时区名称无效。")
	}
	if err := serviceRequest(map[string]string{"operation": "timezone", "zone": zone}); err != nil {
		return err
	}
	if current, err := readDarwinTimezone(ctx); err != nil || current != zone {
		return errors.New("macOS 未保留所选时区，请检查系统的自动时区设置。")
	}
	return nil
}

func chromeOnPlatform() (chromePlatform, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return chromePlatform{}, err
	}
	return chromePlatform{
		root: filepath.Join(home, "Library", "Application Support", "Google", "Chrome"),
		running: func(ctx context.Context) (bool, error) {
			err := exec.CommandContext(ctx, "/usr/bin/pgrep", "-x", "-u", strconv.Itoa(os.Getuid()), "Google Chrome").Run()
			var exit *exec.ExitError
			if errors.As(err, &exit) && exit.ExitCode() == 1 {
				return false, nil
			}
			return err == nil, err
		},
		readLocale: func(ctx context.Context) (json.RawMessage, error) {
			domain, err := exec.CommandContext(ctx, "/usr/bin/defaults", "export", "com.google.Chrome", "-").CombinedOutput()
			if err != nil {
				if bytes.Contains(domain, []byte("does not exist")) {
					return nil, nil
				}
				return nil, errors.New("无法读取 Chrome 的 macOS 界面语言。")
			}
			cmd := exec.CommandContext(ctx, "/usr/bin/plutil", "-extract", "AppleLanguages", "json", "-o", "-", "-")
			cmd.Stdin = bytes.NewReader(domain)
			value, err := cmd.CombinedOutput()
			if err != nil {
				if bytes.Contains(value, []byte("No value at that key path")) {
					return nil, nil
				}
				return nil, errors.New("无法读取 Chrome 的 macOS 界面语言。")
			}
			var languages []string
			if json.Unmarshal(value, &languages) != nil || languages == nil {
				return nil, errors.New("Chrome 的 macOS 界面语言格式无效。")
			}
			return json.Marshal(languages)
		},
		writeLocale: func(ctx context.Context, value json.RawMessage) error {
			args := []string{"delete", "com.google.Chrome", "AppleLanguages"}
			if value != nil {
				var languages []string
				if json.Unmarshal(value, &languages) != nil || languages == nil {
					return errors.New("Chrome 界面语言备份无效。")
				}
				args = append([]string{"write", "com.google.Chrome", "AppleLanguages", "-array"}, languages...)
			}
			if err := exec.CommandContext(ctx, "/usr/bin/defaults", args...).Run(); err != nil {
				return errors.New("无法写入 Chrome 的 macOS 界面语言。")
			}
			return nil
		},
	}, nil
}
