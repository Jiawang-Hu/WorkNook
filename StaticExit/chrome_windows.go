package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var chromeUser32 = syscall.NewLazyDLL("user32.dll")
var chromeKernel = syscall.NewLazyDLL("kernel32.dll")
var chromeRestartManager = syscall.NewLazyDLL("rstrtmgr.dll")

func windowsChromePlatform(root string) chromePlatform {
	return chromePlatform{
		root: root, localState: true,
		running: func(context.Context) (bool, error) {
			return windowsChromeRunning(root)
		},
		closeForEdit: func(ctx context.Context) (func() error, error) {
			return closeWindowsChrome(ctx, root)
		},
	}
}

func windowsChromePID(root string) uint32 {
	// Chrome's message-only window is named after the user data directory.
	class, _ := syscall.UTF16PtrFromString("Chrome_MessageWindow")
	title, _ := syscall.UTF16PtrFromString(root)
	const hwndMessage = ^uintptr(2) // HWND_MESSAGE = -3
	window, _, _ := chromeUser32.NewProc("FindWindowExW").Call(hwndMessage, 0,
		uintptr(unsafe.Pointer(class)), uintptr(unsafe.Pointer(title)))
	if window == 0 {
		return 0
	}
	var pid uint32
	chromeUser32.NewProc("GetWindowThreadProcessId").Call(window, uintptr(unsafe.Pointer(&pid)))
	return pid
}

func windowsChromeRunning(root string) (bool, error) {
	if windowsChromePID(root) != 0 {
		return true, nil
	}
	// Chrome holds this lock while starting and shutting down as well.
	lock, err := syscall.UTF16PtrFromString(filepath.Join(root, "lockfile"))
	if err != nil {
		return false, err
	}
	handle, err := syscall.CreateFile(lock, syscall.GENERIC_READ, syscall.FILE_SHARE_READ,
		nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	switch {
	case err == nil:
		syscall.CloseHandle(handle)
		return false, nil
	case errors.Is(err, syscall.Errno(32)), errors.Is(err, syscall.Errno(303)): // sharing violation or delete pending
		return true, nil
	case errors.Is(err, os.ErrNotExist):
		return false, nil
	default:
		return false, err
	}
}

func closeWindowsChrome(ctx context.Context, root string) (func() error, error) {
	pid := windowsChromePID(root)
	if pid == 0 {
		return nil, chromeReadyForEdit(ctx, windowsChromePlatform(root))
	}
	const queryLimitedInformation = 0x1000
	process, err := syscall.OpenProcess(queryLimitedInformation|syscall.SYNCHRONIZE, false, pid)
	if err != nil {
		return nil, errors.New("无法访问正在运行的 Chrome。")
	}
	defer syscall.CloseHandle(process)

	var started, exited, kernel, user syscall.Filetime
	if err := syscall.GetProcessTimes(process, &started, &exited, &kernel, &user); err != nil {
		return nil, errors.New("无法识别正在运行的 Chrome。")
	}
	exe, err := windowsChromeExecutable(process)
	if err != nil || windowsChromePID(root) != pid {
		return nil, errors.New("无法识别正在运行的 Chrome，请重试。")
	}
	shutdownErr := shutdownWindowsChrome(ctx, pid, started)
	if state, err := syscall.WaitForSingleObject(process, 0); err != nil || state != syscall.WAIT_OBJECT_0 {
		if shutdownErr != nil {
			return nil, errors.New("Chrome 未能正常退出。请处理 Chrome 中的提示后重试。")
		}
		if err := waitForChrome(ctx, func() (bool, error) {
			state, err := syscall.WaitForSingleObject(process, 0)
			return state == syscall.WAIT_OBJECT_0, err
		}); err != nil {
			return nil, errors.New("等待 Chrome 退出超时。")
		}
	}
	return func() error { return reopenWindowsChrome(exe, root) }, nil
}

func windowsChromeExecutable(process syscall.Handle) (string, error) {
	path := make([]uint16, 32768)
	size := uint32(len(path))
	ok, _, err := chromeKernel.NewProc("QueryFullProcessImageNameW").Call(uintptr(process), 0,
		uintptr(unsafe.Pointer(&path[0])), uintptr(unsafe.Pointer(&size)))
	if ok == 0 {
		return "", err
	}
	exe := syscall.UTF16ToString(path[:size])
	if !filepath.IsAbs(exe) || !strings.EqualFold(filepath.Base(exe), "chrome.exe") {
		return "", errors.New("Chrome 程序路径无效。")
	}
	return exe, nil
}

func shutdownWindowsChrome(ctx context.Context, pid uint32, started syscall.Filetime) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	var session uint32
	var key [33]uint16
	result, _, _ := chromeRestartManager.NewProc("RmStartSession").Call(
		uintptr(unsafe.Pointer(&session)), 0, uintptr(unsafe.Pointer(&key[0])))
	if result != 0 {
		return syscall.Errno(result)
	}
	defer chromeRestartManager.NewProc("RmEndSession").Call(uintptr(session))
	app := struct {
		pid     uint32
		started syscall.Filetime
	}{pid, started}
	result, _, _ = chromeRestartManager.NewProc("RmRegisterResources").Call(uintptr(session),
		0, 0, 1, uintptr(unsafe.Pointer(&app)), 0, 0)
	if result != 0 {
		return syscall.Errno(result)
	}
	cancelled := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		chromeRestartManager.NewProc("RmCancelCurrentTask").Call(uintptr(session))
		close(cancelled)
	})
	defer func() {
		if !stop() {
			<-cancelled
		}
	}()
	// Register only this process and allow Restart Manager to request a normal exit.
	result, _, _ = chromeRestartManager.NewProc("RmShutdown").Call(uintptr(session), 0, 0)
	if result != 0 {
		return syscall.Errno(result)
	}
	return nil
}

func reopenWindowsChrome(exe, root string) error {
	if windowsChromePID(root) != 0 {
		return nil
	}
	cmd := exec.Command(exe, "--user-data-dir="+root, "--restore-last-session")
	if err := cmd.Start(); err != nil {
		return err
	}
	_ = cmd.Process.Release()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	return waitForChrome(ctx, func() (bool, error) { return windowsChromePID(root) != 0, nil })
}

func waitForChrome(ctx context.Context, check func() (bool, error)) error {
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		if done, err := check(); done || err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}
