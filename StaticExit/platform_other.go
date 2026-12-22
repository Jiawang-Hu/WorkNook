//go:build !darwin && !windows

package main

import (
	"context"
	"errors"
)

func platformTimezone() zoneSystem {
	unsupported := errors.New("当前平台未集成系统时区设置。")
	return zoneSystem{
		read:    func(context.Context) (string, error) { return "", unsupported },
		set:     func(context.Context, string) error { return unsupported },
		convert: func(string) (string, error) { return "", unsupported },
	}
}

func chromeOnPlatform() (chromePlatform, error) {
	return chromePlatform{}, errors.New("当前平台未集成 Chrome 语言设置。")
}
