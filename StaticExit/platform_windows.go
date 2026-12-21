package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"unsafe"
)

func windowsSystemDirectory() string {
	var path [1024]uint16
	kernel := syscall.NewLazyDLL("kernel32.dll")
	size, _, _ := kernel.NewProc("GetSystemDirectoryW").Call(uintptr(unsafe.Pointer(&path[0])), uintptr(len(path)))
	if size == 0 || size >= uintptr(len(path)) {
		return ""
	}
	return syscall.UTF16ToString(path[:size])
}

func windowsCommand(ctx context.Context, executable string, args ...string) ([]byte, error) {
	directory := windowsSystemDirectory()
	if directory == "" {
		return nil, errors.New("找不到 Windows 系统目录。")
	}
	cmd := exec.CommandContext(ctx, filepath.Join(directory, executable), args...)
	configureProcess(cmd)
	return cmd.Output()
}

func platformTimezone() zoneSystem {
	return zoneSystem{
		read: func(context.Context) (string, error) { return readWindowsTimezone() },
		set: func(ctx context.Context, zone string) error {
			if zone == "" || len(zone) > 128 || strings.ContainsAny(zone, "\r\n\x00") {
				return errors.New("Windows 时区名称无效。")
			}
			if _, err := windowsCommand(ctx, "tzutil.exe", "/s", zone); err != nil {
				return errors.New("Windows 未能更改时区，请检查当前账户的时区权限。")
			}
			if actual, err := readWindowsTimezone(); err != nil || actual != zone {
				return errors.New("Windows 未保留所选时区，请检查时区设置。")
			}
			return nil
		},
		convert: windowsTimezoneID,
	}
}

func readWindowsTimezone() (string, error) {
	var data struct {
		syscall.Timezoneinformation
		KeyName                 [128]uint16
		DynamicDaylightDisabled uint8
		_                       [3]uint8
	}
	kernel := syscall.NewLazyDLL("kernel32.dll")
	result, _, _ := kernel.NewProc("GetDynamicTimeZoneInformation").Call(uintptr(unsafe.Pointer(&data)))
	zone := syscall.UTF16ToString(data.KeyName[:])
	if uint32(result) == 0xffffffff || zone == "" {
		return "", errors.New("无法读取 Windows 系统时区。")
	}
	if data.DynamicDaylightDisabled != 0 && data.DaylightDate.Month != 0 {
		zone += "_dstoff"
	}
	return zone, nil
}

func windowsTimezoneID(iana string) (string, error) {
	directory := windowsSystemDirectory()
	if directory == "" || !validZone(iana) {
		return "", errors.New("无法转换 Windows 时区。")
	}
	// Windows 10 1903+ ships the CLDR mapping in the combined system ICU DLL.
	icu := syscall.NewLazyDLL(filepath.Join(directory, "icu.dll"))
	lookup := icu.NewProc("ucal_getWindowsTimeZoneID")
	if err := lookup.Find(); err != nil {
		return "", errors.New("当前 Windows 缺少系统时区映射组件。")
	}
	source, err := syscall.UTF16FromString(iana)
	if err != nil {
		return "", errors.New("出口时区名称无效。")
	}
	var target [128]uint16
	var status int32
	size, _, _ := lookup.Call(uintptr(unsafe.Pointer(&source[0])), uintptr(len(source)-1),
		uintptr(unsafe.Pointer(&target[0])), uintptr(len(target)), uintptr(unsafe.Pointer(&status)))
	if status > 0 || size == 0 || size >= uintptr(len(target)) {
		return "", errors.New("出口时区没有对应的 Windows 时区。")
	}
	return syscall.UTF16ToString(target[:size]), nil
}

func chromeOnPlatform() (chromePlatform, error) {
	local := os.Getenv("LOCALAPPDATA")
	if !filepath.IsAbs(local) {
		return chromePlatform{}, errors.New("无法定位 Windows 的 Chrome 用户资料目录。")
	}
	return chromePlatform{
		root: filepath.Join(local, "Google", "Chrome", "User Data"), localState: true,
		running: func(ctx context.Context) (bool, error) {
			var session uint32
			kernel := syscall.NewLazyDLL("kernel32.dll")
			ok, _, _ := kernel.NewProc("ProcessIdToSessionId").Call(uintptr(os.Getpid()), uintptr(unsafe.Pointer(&session)))
			if ok == 0 {
				return false, errors.New("无法读取当前 Windows 会话。")
			}
			output, err := windowsCommand(ctx, "tasklist.exe", "/FO", "CSV", "/NH", "/FI", "IMAGENAME eq chrome.exe", "/FI", "SESSION eq "+strconv.Itoa(int(session)))
			return strings.Contains(strings.ToLower(string(output)), `"chrome.exe"`), err
		},
	}, nil
}
