package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

var tunKernel = syscall.NewLazyDLL("kernel32.dll")

func systemDLL(name string) *syscall.LazyDLL {
	return syscall.NewLazyDLL(filepath.Join(windowsSystemDirectory(), name))
}

func runElevatedServiceInstaller(ctx context.Context, executable, sid string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ole := systemDLL("ole32.dll")
	initialized, _, _ := ole.NewProc("CoInitializeEx").Call(0, 2|4)
	if initialized == 0 || initialized == 1 {
		defer ole.NewProc("CoUninitialize").Call()
	}
	verb, _ := syscall.UTF16PtrFromString("runas")
	path, err := syscall.UTF16PtrFromString(executable)
	if err != nil {
		return err
	}
	arguments, err := syscall.UTF16PtrFromString("-install-network-service " + syscall.EscapeArg(sid))
	if err != nil {
		return err
	}
	var options struct {
		size, mask                        uint32
		window                            uintptr
		verb, file, parameters, directory *uint16
		show                              int32
		instance                          uintptr
		idList                            uintptr
		class                             *uint16
		classKey                          uintptr
		hotKey                            uint32
		icon, process                     uintptr
	}
	options.size = uint32(unsafe.Sizeof(options))
	options.mask = 0x00000040 | 0x00000100 // SEE_MASK_NOCLOSEPROCESS, SEE_MASK_NOASYNC
	options.verb = verb
	options.file = path
	options.parameters = arguments
	result, _, _ := systemDLL("shell32.dll").NewProc("ShellExecuteExW").Call(uintptr(unsafe.Pointer(&options)))
	if result == 0 || options.process == 0 {
		return errors.New("未能安装网络服务，请完成 Windows UAC 授权。")
	}
	defer syscall.CloseHandle(syscall.Handle(options.process))
	for ctx.Err() == nil {
		state, err := syscall.WaitForSingleObject(syscall.Handle(options.process), 250)
		if err != nil {
			return err
		}
		if state == syscall.WAIT_OBJECT_0 {
			var code uint32
			if syscall.GetExitCodeProcess(syscall.Handle(options.process), &code) == nil && code == 0 {
				return nil
			}
			return errors.New("网络服务安装失败，请检查管理员权限及现有服务状态。")
		}
	}
	return errors.New("等待网络服务安装超时，请稍后刷新安装状态。")
}

func tunnelWorkerPrivileged() bool {
	var token syscall.Token
	process, err := syscall.GetCurrentProcess()
	if err != nil || syscall.OpenProcessToken(process, syscall.TOKEN_QUERY, &token) != nil {
		return false
	}
	defer token.Close()
	var elevated, length uint32
	return syscall.GetTokenInformation(token, 20, (*byte)(unsafe.Pointer(&elevated)), 4, &length) == nil && elevated != 0
}

type tunnelGUID struct {
	d1     uint32
	d2, d3 uint16
	d4     [8]byte
}

func lockSystemTunnel() (func(), error) {
	name, _ := syscall.UTF16PtrFromString(`Global\WorkNook.StaticExit.TUN`)
	handle, _, err := tunKernel.NewProc("CreateMutexW").Call(0, 0, uintptr(unsafe.Pointer(name)))
	if handle == 0 {
		return nil, err
	}
	if err == syscall.ERROR_ALREADY_EXISTS {
		_ = syscall.CloseHandle(syscall.Handle(handle))
		return nil, err
	}
	return func() { _ = syscall.CloseHandle(syscall.Handle(handle)) }, nil
}

func windowsKnownFolder(id tunnelGUID) (string, error) {
	var programData *uint16
	status, _, _ := systemDLL("shell32.dll").NewProc("SHGetKnownFolderPath").Call(uintptr(unsafe.Pointer(&id)), 0, 0, uintptr(unsafe.Pointer(&programData)))
	if status != 0 || programData == nil {
		return "", errors.New("无法定位 Windows 网络服务目录。")
	}
	defer systemDLL("ole32.dll").NewProc("CoTaskMemFree").Call(uintptr(unsafe.Pointer(programData)))
	storage := unsafe.Slice(programData, 32768)
	length := 0
	for length < len(storage) && storage[length] != 0 {
		length++
	}
	return syscall.UTF16ToString(storage[:length]), nil
}

func privateTunnelDirectory() (string, error) {
	// Use ProgramData, not an inherited user-writable TEMP. The directory is
	// created with a protected Administrator/SYSTEM ACL before a core is copied.
	root, err := windowsKnownFolder(tunnelGUID{0x62ab5d82, 0xfdc1, 0x4dc3, [8]byte{0xa9, 0xdd, 0x07, 0x0d, 0x1d, 0x49, 0x5d, 0x97}})
	if err != nil {
		return "", err
	}
	dir := filepath.Join(root, tunnelDevice())
	name, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return "", err
	}
	// OWNER RIGHTS suppresses the creator's implicit WRITE_DAC at medium integrity.
	sddl, _ := syscall.UTF16PtrFromString("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;RC;;;OW)")
	var descriptor uintptr
	ok, _, err := systemDLL("advapi32.dll").NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW").Call(uintptr(unsafe.Pointer(sddl)), 1, uintptr(unsafe.Pointer(&descriptor)), 0)
	if ok == 0 {
		return "", err
	}
	defer tunKernel.NewProc("LocalFree").Call(descriptor)
	attributes := struct {
		length     uint32
		descriptor uintptr
		inherit    uint32
	}{descriptor: descriptor}
	attributes.length = uint32(unsafe.Sizeof(attributes))
	ok, _, err = tunKernel.NewProc("CreateDirectoryW").Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&attributes)))
	if ok == 0 {
		return "", err
	}
	return dir, nil
}

func configureTunnelProcess(cmd *exec.Cmd) error {
	console, _, _ := tunKernel.NewProc("GetConsoleCP").Call()
	if console == 0 {
		allocated, _, err := tunKernel.NewProc("AllocConsole").Call()
		if allocated == 0 {
			return err
		}
	}
	window, _, _ := tunKernel.NewProc("GetConsoleWindow").Call()
	if window != 0 {
		_, _, _ = systemDLL("user32.dll").NewProc("ShowWindow").Call(window, 0)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000200} // CREATE_NEW_PROCESS_GROUP
	return nil
}
func signalTunnelProcess(process *os.Process) error {
	ok, _, err := tunKernel.NewProc("GenerateConsoleCtrlEvent").Call(1, uintptr(process.Pid)) // CTRL_BREAK_EVENT
	if ok == 0 {
		return err
	}
	return nil
}
func tunnelSignals() []os.Signal { return []os.Signal{os.Interrupt, syscall.SIGTERM} }
func tunnelEnvironment(dir string) []string {
	system := windowsSystemDirectory()
	root := filepath.Dir(system)
	return []string{"SystemRoot=" + root, "WINDIR=" + root, "PATH=" + system, "TEMP=" + dir, "TMP=" + dir, "SKIP_SYSTEM_IPV6_CHECK=1"}
}
func systemDNSLookup(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

func windowsVPNAdapter(ifType uint32, name string) bool {
	// PPPoE can be the physical uplink even though it uses the PPP type.
	name = strings.ToLower(name)
	if ifType == 131 || (ifType == 23 && !strings.Contains(name, "pppoe")) {
		return true
	}
	for _, marker := range []string{"wintun", "wireguard", "tap-windows", "openvpn", "tailscale", "sing-box", "mihomo", "clash", "vpn"} {
		if strings.Contains(name, marker) {
			return true
		}
	}
	return false
}
