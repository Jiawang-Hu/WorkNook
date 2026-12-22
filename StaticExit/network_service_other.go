//go:build !windows

package main

import (
	"context"
	"errors"
	"os"
)

func runPlatformServiceCommand() bool      { return false }
func trackTunnelProcess(*os.Process) error { return nil }

func networkServiceState() (*bool, bool) { return nil, false }

func installNetworkService(context.Context) error {
	return errors.New("请从 WorkNook 安装网络服务。")
}

func (m *manager) applyPlatformTimezone(ctx context.Context, zone string) error {
	return m.timezoneSession().apply(ctx, zone)
}

func (m *manager) restorePlatformTimezone(context.Context) error { return nil }
