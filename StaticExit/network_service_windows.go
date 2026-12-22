package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	serviceName         = "WorkNook.StaticExit.NetworkService"
	serviceQueryConfig  = 0x0001
	serviceQueryStatus  = 0x0004
	serviceStart        = 0x0010
	serviceAllAccess    = 0x000f01ff
	serviceOwnProcess   = 0x10
	serviceDemandStart  = 3
	serviceStopped      = 1
	serviceStartPending = 2
	serviceStopPending  = 3
	serviceRunning      = 4
	serviceDoesNotExist = syscall.Errno(1060)
)

var serviceAPI = systemDLL("advapi32.dll")
var tunnelJob uintptr

type serviceJobLimits struct {
	basic struct {
		processTime, jobTime         int64
		flags                        uint32
		minWorkingSet, maxWorkingSet uintptr
		activeLimit                  uint32
		affinity                     uintptr
		priority, scheduling         uint32
	}
	io                                             [6]uint64
	processMemory, jobMemory, peakProcess, peakJob uintptr
}

func serviceTunnelJob() (func(), error) {
	job, _, err := tunKernel.NewProc("CreateJobObjectW").Call(0, 0)
	if job == 0 {
		return nil, err
	}
	var limits serviceJobLimits
	limits.basic.flags = 0x2000 // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	ok, _, err := tunKernel.NewProc("SetInformationJobObject").Call(job, 9, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits))
	if ok == 0 {
		_ = syscall.CloseHandle(syscall.Handle(job))
		return nil, err
	}
	tunnelJob = job
	return func() { tunnelJob = 0; _ = syscall.CloseHandle(syscall.Handle(job)) }, nil
}

func trackTunnelProcess(process *os.Process) error {
	if tunnelJob == 0 {
		return nil
	}
	handle, err := syscall.OpenProcess(0x101, false, uint32(process.Pid)) // SET_QUOTA | TERMINATE
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(handle)
	ok, _, err := tunKernel.NewProc("AssignProcessToJobObject").Call(tunnelJob, uintptr(handle))
	if ok == 0 {
		return err
	}
	return nil
}

func utf16Service(value string) *uint16 {
	ptr, _ := syscall.UTF16PtrFromString(value)
	return ptr
}

func openServiceManager(create bool) (uintptr, error) {
	access := uintptr(1) // SC_MANAGER_CONNECT
	if create {
		access |= 2
	}
	handle, _, err := serviceAPI.NewProc("OpenSCManagerW").Call(0, 0, access)
	if handle == 0 {
		return 0, err
	}
	return handle, nil
}

func closeServiceHandle(handle uintptr) { serviceAPI.NewProc("CloseServiceHandle").Call(handle) }

func openWindowsService(manager, access uintptr) (uintptr, error) {
	handle, _, err := serviceAPI.NewProc("OpenServiceW").Call(manager, uintptr(unsafe.Pointer(utf16Service(serviceName))), access)
	if handle == 0 {
		return 0, err
	}
	return handle, nil
}

type serviceConfig struct {
	serviceType, startType, errorControl uint32
	binaryPath, loadOrderGroup           *uint16
	tagID                                uint32
	dependencies, account, displayName   *uint16
}

func queryServiceConfig(handle uintptr) (string, string, uint32, uint32, error) {
	buffer := make([]byte, 8192)
	var needed uint32
	ok, _, err := serviceAPI.NewProc("QueryServiceConfigW").Call(handle, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)), uintptr(unsafe.Pointer(&needed)))
	if ok == 0 {
		return "", "", 0, 0, err
	}
	config := (*serviceConfig)(unsafe.Pointer(&buffer[0]))
	return windowsAdapterText(config.binaryPath), windowsAdapterText(config.account), config.startType, config.serviceType, nil
}

type windowsServiceStatus struct {
	serviceType, state, accepted, exitCode, specificCode, checkpoint, waitHint uint32
}

func queryWindowsService(handle uintptr) (windowsServiceStatus, error) {
	var status windowsServiceStatus
	ok, _, err := serviceAPI.NewProc("QueryServiceStatus").Call(handle, uintptr(unsafe.Pointer(&status)))
	if ok == 0 {
		return status, err
	}
	return status, nil
}

func serviceRoot() (string, error) {
	programFiles, err := windowsKnownFolder(tunnelGUID{0x905e63b6, 0xc1bf, 0x494e, [8]byte{0xb2, 0x9c, 0x65, 0xb7, 0x32, 0xd3, 0xd2, 0x1a}})
	if err != nil {
		return "", err
	}
	return filepath.Join(programFiles, "WorkNook Network Service"), nil
}

// The approved installer owns this directory as Administrators. Ordinary
// users can read the installed version, but neither replace files nor change
// their DACL (including when an elevated installer created the files).
const serviceDirectorySDDL = "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)(A;OICI;RC;;;OW)"

func securityDescriptor(sddl string) (unsafe.Pointer, error) {
	var descriptor unsafe.Pointer
	ok, _, err := serviceAPI.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW").Call(uintptr(unsafe.Pointer(utf16Service(sddl))), 1, uintptr(unsafe.Pointer(&descriptor)), 0)
	if ok == 0 {
		return nil, err
	}
	return descriptor, nil
}

func protectedServiceDirectory(dir string, create bool) error {
	return verifyServiceDirectory(dir, serviceDirectorySDDL, create)
}

func verifyServiceDirectory(dir, sddl string, create bool) error {
	expected, err := securityDescriptor(sddl)
	if err != nil {
		return err
	}
	defer tunKernel.NewProc("LocalFree").Call(uintptr(expected))
	path := utf16Service(dir)
	if create {
		attributes := syscall.SecurityAttributes{Length: uint32(unsafe.Sizeof(syscall.SecurityAttributes{})), SecurityDescriptor: uintptr(expected)}
		if err := syscall.CreateDirectory(path, &attributes); err != nil && err != syscall.ERROR_ALREADY_EXISTS {
			return err
		}
	}
	attributes, err := syscall.GetFileAttributes(path)
	if err != nil {
		return err
	}
	if attributes&syscall.FILE_ATTRIBUTE_DIRECTORY == 0 || attributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return errors.New("网络服务目录不是受保护的普通目录。")
	}
	buffer := make([]byte, 8192)
	var needed uint32
	ok, _, err := serviceAPI.NewProc("GetFileSecurityW").Call(uintptr(unsafe.Pointer(path)), 5, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)), uintptr(unsafe.Pointer(&needed)))
	if ok == 0 {
		return err
	}
	actual := unsafe.Pointer(&buffer[0])
	owner := func(sd unsafe.Pointer) unsafe.Pointer {
		var value unsafe.Pointer
		var defaulted int32
		serviceAPI.NewProc("GetSecurityDescriptorOwner").Call(uintptr(sd), uintptr(unsafe.Pointer(&value)), uintptr(unsafe.Pointer(&defaulted)))
		return value
	}
	acl := func(sd unsafe.Pointer) []byte {
		var value unsafe.Pointer
		var present, defaulted int32
		ok, _, _ := serviceAPI.NewProc("GetSecurityDescriptorDacl").Call(uintptr(sd), uintptr(unsafe.Pointer(&present)), uintptr(unsafe.Pointer(&value)), uintptr(unsafe.Pointer(&defaulted)))
		if ok == 0 || present == 0 || value == nil {
			return nil
		}
		return unsafe.Slice((*byte)(value), *(*uint16)(unsafe.Add(value, 2)))
	}
	var control uint16
	var revision uint32
	serviceAPI.NewProc("GetSecurityDescriptorControl").Call(uintptr(actual), uintptr(unsafe.Pointer(&control)), uintptr(unsafe.Pointer(&revision)))
	actualOwner, expectedOwner := owner(actual), owner(expected)
	if actualOwner == nil || expectedOwner == nil {
		return errors.New("无法核对网络服务目录所有者。")
	}
	matched, _, _ := serviceAPI.NewProc("EqualSid").Call(uintptr(actualOwner), uintptr(expectedOwner))
	expectedACL := acl(expected)
	if matched == 0 || control&0x1000 == 0 || len(expectedACL) == 0 || !bytes.Equal(acl(actual), expectedACL) {
		return errors.New("网络服务目录权限异常，请由管理员检查目录。")
	}
	return nil
}

func hashServiceFile(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	digest := sha256.New()
	if _, err := io.Copy(digest, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

var selfVersion = sync.OnceValues(func() (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	return hashServiceFile(self)
})

type serviceFileCheck struct {
	size     int64
	modified time.Time
	hash     string
}

var serviceFileChecks sync.Map

func serviceFileReady(path, expected string) bool {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxCoreSize {
		return false
	}
	if saved, ok := serviceFileChecks.Load(path); ok {
		check := saved.(serviceFileCheck)
		if check.size == info.Size() && check.modified.Equal(info.ModTime()) {
			return check.hash == expected
		}
	}
	actual, err := hashServiceFile(path)
	if err != nil {
		return false
	}
	serviceFileChecks.Store(path, serviceFileCheck{info.Size(), info.ModTime(), actual})
	return actual == expected
}

func serviceVersionPath(root string) (string, error) {
	version, err := selfVersion()
	if err != nil {
		return "", err
	}
	return filepath.Join(root, version, "WorkNookStaticExit.exe"), nil
}

func serviceCommand(executable string) string {
	return `"` + executable + `" -network-service`
}

func networkServiceState() (*bool, bool) {
	installed := false
	manager, err := openServiceManager(false)
	if err != nil {
		return nil, false
	}
	defer closeServiceHandle(manager)
	service, err := openWindowsService(manager, serviceQueryConfig|serviceQueryStatus)
	if errors.Is(err, serviceDoesNotExist) {
		return &installed, false
	}
	if err != nil {
		return &installed, true
	}
	defer closeServiceHandle(service)
	root, err := serviceRoot()
	if err != nil {
		return nil, false
	}
	exe, err := serviceVersionPath(root)
	if err != nil {
		return nil, false
	}
	configured, account, startType, serviceType, err := queryServiceConfig(service)
	if err != nil {
		return nil, false
	}
	dir := filepath.Dir(exe)
	if configured != serviceCommand(exe) || !strings.EqualFold(account, "LocalSystem") || startType != serviceDemandStart || serviceType != serviceOwnProcess || protectedServiceDirectory(root, false) != nil || protectedServiceDirectory(dir, false) != nil || protectedServiceDirectory(filepath.Join(dir, "geodata"), false) != nil {
		return &installed, true
	}
	files := map[string]string{exe: filepath.Base(dir), filepath.Join(dir, "mihomo.exe"): tunCoreHashes["windows/"+runtime.GOARCH]}
	for name, hash := range geoHashes {
		files[filepath.Join(dir, "geodata", name)] = hash
	}
	for file, hash := range files {
		if !serviceFileReady(file, hash) {
			return &installed, true
		}
	}
	startHandle, err := openWindowsService(manager, serviceStart)
	if err != nil {
		return &installed, true
	}
	closeServiceHandle(startHandle)
	installed = true
	return &installed, false
}

func installNetworkService(ctx context.Context) error {
	if current, _ := networkServiceState(); current != nil && *current {
		return nil
	}
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		return err
	}
	var token syscall.Token
	if err := syscall.OpenProcessToken(process, syscall.TOKEN_QUERY, &token); err != nil {
		return err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return err
	}
	sid, err := user.User.Sid.String()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if err := runElevatedServiceInstaller(ctx, self, sid); err != nil {
		return err
	}
	if current, _ := networkServiceState(); current == nil || !*current {
		return errors.New("网络服务已安装，但未能核对当前版本或启动权限。")
	}
	return nil
}

func installWindowsService(sid string) error {
	if !tunnelWorkerPrivileged() {
		return errors.New("需要管理员权限。")
	}
	identity, err := syscall.StringToSid(sid)
	if err != nil {
		return err
	}
	canonical, err := identity.String()
	if err != nil || canonical != sid {
		return errors.New("无效的 Windows 用户 SID。")
	}
	// Ensure newly created SCM objects are owned by the elevated administrators
	// group, including before the service-specific DACL has been written.
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		return err
	}
	var token syscall.Token
	if err := syscall.OpenProcessToken(process, syscall.TOKEN_ADJUST_DEFAULT|syscall.TOKEN_QUERY, &token); err != nil {
		return err
	}
	defer token.Close()
	owner, err := syscall.StringToSid("S-1-5-32-544")
	if err != nil {
		return err
	}
	ok, _, err := serviceAPI.NewProc("SetTokenInformation").Call(uintptr(token), syscall.TokenOwner, uintptr(unsafe.Pointer(&owner)), unsafe.Sizeof(owner))
	if ok == 0 {
		return err
	}
	manager, err := openServiceManager(true)
	if err != nil {
		return err
	}
	defer closeServiceHandle(manager)
	service, err := openWindowsService(manager, serviceAllAccess)
	if err != nil && !errors.Is(err, serviceDoesNotExist) {
		return err
	}
	if service != 0 {
		defer closeServiceHandle(service)
		status, err := queryWindowsService(service)
		if err != nil || status.state != serviceStopped {
			return errors.New("请先断开网络服务再更新。")
		}
	}
	root, err := serviceRoot()
	if err != nil {
		return err
	}
	if err := protectedServiceDirectory(root, true); err != nil {
		return err
	}
	if service != 0 {
		command, _, _, _, err := queryServiceConfig(service)
		if err != nil || !strings.HasPrefix(strings.ToLower(command), strings.ToLower(`"`+root+`\`)) || !strings.HasSuffix(command, `\WorkNookStaticExit.exe" -network-service`) {
			return errors.New("现有同名服务不属于 WorkNook，无法更新。")
		}
	}
	destination, err := serviceVersionPath(root)
	if err != nil {
		return err
	}
	dir := filepath.Dir(destination)
	if err := protectedServiceDirectory(dir, true); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	helper, err := os.ReadFile(self)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(helper)
	if hex.EncodeToString(digest[:]) != filepath.Base(dir) {
		return errors.New("网络服务程序校验失败。")
	}
	if err := replaceLocalFile(destination, helper, 0700); err != nil {
		return err
	}
	var core bytes.Buffer
	if err := approvedCore(filepath.Join(filepath.Dir(self), "mihomo.exe"), &core); err != nil {
		return err
	}
	if err := replaceLocalFile(filepath.Join(dir, "mihomo.exe"), core.Bytes(), 0700); err != nil {
		return err
	}
	geo := filepath.Join(dir, "geodata")
	if err := protectedServiceDirectory(geo, true); err != nil {
		return err
	}
	for name, hash := range geoHashes {
		if err := copyGeoAsset(filepath.Join(filepath.Dir(self), "geodata", name), filepath.Join(geo, name), hash); err != nil {
			return err
		}
	}
	command := utf16Service(serviceCommand(destination))
	if service == 0 {
		service, _, err = serviceAPI.NewProc("CreateServiceW").Call(manager, uintptr(unsafe.Pointer(utf16Service(serviceName))), uintptr(unsafe.Pointer(utf16Service("WorkNook 网络服务"))), serviceAllAccess, serviceOwnProcess, serviceDemandStart, 1, uintptr(unsafe.Pointer(command)), 0, 0, 0, 0, 0)
		if service == 0 {
			return err
		}
		defer closeServiceHandle(service)
	} else {
		ok, _, err := serviceAPI.NewProc("ChangeServiceConfigW").Call(service, serviceOwnProcess, serviceDemandStart, 1, uintptr(unsafe.Pointer(command)), 0, 0, 0, uintptr(unsafe.Pointer(utf16Service("LocalSystem"))), 0, 0)
		if ok == 0 {
			return err
		}
	}
	// Only the authorizing Windows account can start the service. Other
	// interactive accounts can inspect its status; they cannot change it.
	descriptor, err := securityDescriptor("O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;RC;;;OW)(A;;0x5;;;IU)(A;;0x15;;;" + sid + ")")
	if err != nil {
		return err
	}
	defer tunKernel.NewProc("LocalFree").Call(uintptr(descriptor))
	ok, _, err = serviceAPI.NewProc("SetServiceObjectSecurity").Call(service, 5, uintptr(descriptor))
	if ok == 0 {
		return err
	}
	return nil
}

func startNetworkService(ctx context.Context, args ...string) (uintptr, error) {
	manager, err := openServiceManager(false)
	if err != nil {
		return 0, err
	}
	defer closeServiceHandle(manager)
	service, err := openWindowsService(manager, serviceStart|serviceQueryStatus)
	if err != nil {
		return 0, errors.New("请先安装或更新网络服务。")
	}
	started := false
	defer func() {
		if !started {
			closeServiceHandle(service)
		}
	}()
	wait, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	for {
		status, err := queryWindowsService(service)
		if err != nil {
			return 0, err
		}
		if status.state == serviceStopped {
			break
		}
		select {
		case <-wait.Done():
			return 0, errors.New("网络服务正在处理另一连接，请先断开或稍后重试。")
		case <-time.After(100 * time.Millisecond):
		}
	}
	parameters := make([]*uint16, 0, len(args))
	for _, arg := range args {
		parameters = append(parameters, utf16Service(arg))
	}
	ok, _, err := serviceAPI.NewProc("StartServiceW").Call(service, uintptr(len(parameters)), uintptr(unsafe.Pointer(&parameters[0])))
	if ok == 0 {
		return 0, err
	}
	started = true
	return service, nil
}

func waitNetworkService(ctx context.Context, service uintptr) error {
	for {
		status, err := queryWindowsService(service)
		if err != nil {
			return err
		}
		if status.state == serviceStopped {
			if status.exitCode != 0 {
				return errors.New("网络服务未能完成请求。")
			}
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
}

func launchTunnelWorker(_, manifest string) error {
	if current, _ := networkServiceState(); current == nil || !*current {
		return errors.New("请先安装或更新网络服务。")
	}
	session, err := readSettingsFile[tunnelLaunch](manifest)
	if err != nil || session == nil {
		return errors.New("网络服务会话无效。")
	}
	// The service receives only a local session address, certificate and token.
	// It never opens a client-supplied manifest or executable as LocalSystem.
	session.Core = ""
	payload, err := json.Marshal(session)
	if err != nil {
		return err
	}
	service, err := startNetworkService(context.Background(), "tunnel", base64.RawStdEncoding.EncodeToString(payload))
	if err != nil {
		return err
	}
	defer closeServiceHandle(service)
	if err := waitNetworkService(context.Background(), service); err != nil {
		return err
	}
	return errors.New("网络服务已退出。")
}

func serviceTimezone(root string) timezoneSession {
	return timezoneSession{filepath.Join(root, "timezone.json"), platformTimezone()}
}

func (m *manager) applyPlatformTimezone(ctx context.Context, zone string) error {
	if m.tunnel == nil {
		return m.timezoneSession().apply(ctx, zone)
	}
	_, err := m.tunnel.send(ctx, tunnelCommand{Action: "timezone", Route: request{Text: zone}})
	return err
}

func (m *manager) restorePlatformTimezone(ctx context.Context) error {
	if m.tunnel != nil {
		_, err := m.tunnel.send(ctx, tunnelCommand{Action: "restoreTimezone"})
		return err
	}
	root, err := serviceRoot()
	if err != nil {
		return err
	}
	journal := serviceTimezone(root).path
	if _, err := os.Stat(journal); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	service, err := startNetworkService(ctx, "recover")
	if err != nil {
		return err
	}
	defer closeServiceHandle(service)
	recovery, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := waitNetworkService(recovery, service); err != nil {
		return errors.New("网络服务尚未恢复系统时区。")
	}
	if _, err := os.Stat(journal); !errors.Is(err, os.ErrNotExist) {
		return errors.New("网络服务尚未恢复系统时区。")
	}
	return nil
}

func executeWindowsService(ctx context.Context, args []string) error {
	root, err := serviceRoot()
	if err != nil {
		return err
	}
	if err := protectedServiceDirectory(root, false); err != nil {
		return err
	}
	timezone := serviceTimezone(root)
	if err := timezone.restore(ctx); err != nil {
		return err
	}
	if len(args) == 1 && args[0] == "recover" {
		return nil
	}
	session, err := decodeServiceTunnel(args)
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	dir := filepath.Dir(self)
	if err := protectedServiceDirectory(dir, false); err != nil {
		return err
	}
	session.Core = filepath.Join(dir, "mihomo.exe")
	release, err := serviceTunnelJob()
	if err != nil {
		return err
	}
	defer release()
	return runTunnelSession(ctx, &session, &timezone)
}

func decodeServiceTunnel(args []string) (tunnelLaunch, error) {
	var session tunnelLaunch
	if len(args) != 2 || args[0] != "tunnel" || len(args[1]) > 8192 {
		return session, errors.New("无效的网络服务请求。")
	}
	data, err := base64.RawStdEncoding.DecodeString(args[1])
	if err != nil {
		return session, err
	}
	if err := json.Unmarshal(data, &session); err != nil || session.Core != "" {
		return session, errors.New("无效的网络服务会话。")
	}
	return session, nil
}

func runWindowsService() error {
	main := syscall.NewCallback(func(argc uintptr, argv **uint16) uintptr {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		var handle uintptr
		setStatus := func(state, accepted, code, wait uint32) {
			status := windowsServiceStatus{serviceType: serviceOwnProcess, state: state, accepted: accepted, exitCode: code, waitHint: wait}
			serviceAPI.NewProc("SetServiceStatus").Call(handle, uintptr(unsafe.Pointer(&status)))
		}
		handler := syscall.NewCallback(func(control, _, _, _ uintptr) uintptr {
			if control == 1 || control == 5 { // STOP and SHUTDOWN
				setStatus(serviceStopPending, 0, 0, 20000)
				cancel()
			}
			return 0
		})
		handle, _, _ = serviceAPI.NewProc("RegisterServiceCtrlHandlerExW").Call(uintptr(unsafe.Pointer(utf16Service(serviceName))), handler, 0)
		if handle == 0 {
			return 0
		}
		setStatus(serviceStartPending, 0, 0, 10000)
		var args []string
		if argc > 0 && argc <= 3 {
			for _, arg := range unsafe.Slice(argv, argc)[1:] {
				args = append(args, windowsAdapterText(arg))
			}
		}
		setStatus(serviceRunning, 1|4, 0, 0) // ACCEPT_STOP and ACCEPT_SHUTDOWN
		code := uint32(0)
		if err := executeWindowsService(ctx, args); err != nil {
			code = 31 // ERROR_GEN_FAILURE
		}
		setStatus(serviceStopped, 0, code, 0)
		return 0
	})
	table := [...]struct {
		name     *uint16
		callback uintptr
	}{{utf16Service(serviceName), main}, {nil, 0}}
	ok, _, err := serviceAPI.NewProc("StartServiceCtrlDispatcherW").Call(uintptr(unsafe.Pointer(&table[0])))
	if ok == 0 {
		return err
	}
	return nil
}

func runPlatformServiceCommand() bool {
	if len(os.Args) == 2 && os.Args[1] == "-network-service" {
		if err := runWindowsService(); err != nil {
			os.Exit(1)
		}
		return true
	}
	if len(os.Args) == 3 && os.Args[1] == "-install-network-service" {
		if err := installWindowsService(os.Args[2]); err != nil {
			os.Exit(1)
		}
		return true
	}
	return false
}
