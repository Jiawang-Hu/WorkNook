package main

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var publicRouteTargets = [...]netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("208.67.222.222")}

func bestWindowsInterface(target netip.Addr) (int, error) {
	var index uint32
	err := windows.GetBestInterfaceEx(&windows.SockaddrInet4{Addr: target.As4()}, &index)
	return int(index), err
}

func windowsAdapterText(value *uint16) string {
	return windows.UTF16PtrToString(value)
}

type networkAdapter struct {
	name         string
	up, vpn, tun bool
	metric       uint32
	luid         uint64
	dns          []string
}

// Copy fields out of the IP Helper buffer. Never cache this across a TUN change.
func windowsAdapters() (map[int]networkAdapter, error) {
	return readWindowsAdapters(0)
}

// Route polling needs addresses and link state only. DNS stays mandatory
// for both full snapshots used to compare the network after disconnect.
func readWindowsAdapters(skip uint32) (map[int]networkAdapter, error) {
	flags := uint32(windows.GAA_FLAG_SKIP_ANYCAST|windows.GAA_FLAG_SKIP_MULTICAST|windows.GAA_FLAG_INCLUDE_ALL_INTERFACES) | skip
	// Avoid enumerating twice on hosts with virtual and physical adapters.
	size := uint32(64 << 10)
	for range 3 {
		buffer := make([]byte, size)
		first := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buffer[0]))
		err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, flags, 0, first, &size)
		if err == windows.ERROR_BUFFER_OVERFLOW {
			continue
		}
		if err != nil {
			return nil, err
		}
		adapters := map[int]networkAdapter{}
		for a := first; a != nil; a = a.Next {
			name := windowsAdapterText(a.FriendlyName)
			adapter := networkAdapter{
				name: name, up: a.OperStatus == windows.IfOperStatusUp,
				vpn:    windowsVPNAdapter(a.IfType, windowsAdapterText(a.Description)+" "+name),
				metric: a.Ipv4Metric, luid: a.Luid,
			}
			for addr := a.FirstUnicastAddress; addr != nil; addr = addr.Next {
				ip, ok := netip.AddrFromSlice(addr.Address.IP())
				if ok && (tunNetwork.Contains(ip.Unmap()) || ip == netip.MustParseAddr("fd3e:2a7c:8b12::1")) {
					adapter.tun = true
					break
				}
			}
			for server := a.FirstDnsServerAddress; server != nil; server = server.Next {
				if ip := server.Address.IP(); ip != nil {
					adapter.dns = append(adapter.dns, ip.String())
				}
			}
			index := a.IfIndex
			if index == 0 {
				index = a.Ipv6IfIndex
			}
			adapters[int(index)] = adapter
		}
		return adapters, nil
	}
	return nil, windows.ERROR_BUFFER_OVERFLOW
}

type defaultRoute struct {
	index  int
	hop    netip.Addr
	metric uint32
}

func windowsDefaultRoutes() ([]defaultRoute, error) { return checkedRoutes(0) }
func checkedRoutes(retired uint64) ([]defaultRoute, error) {
	const routeProtocolNetMgmt = 3 // MIB_IPPROTO_NETMGMT
	var table *windows.MibIpForwardTable2
	if err := windows.GetIpForwardTable2(windows.AF_UNSPEC, &table); err != nil {
		return nil, err
	}
	defer windows.FreeMibTable(unsafe.Pointer(table))
	var routes []defaultRoute
	for _, row := range table.Rows() {
		if retired != 0 && row.InterfaceLuid == retired && row.Protocol == routeProtocolNetMgmt {
			return nil, errors.New("TUN 路由尚未释放。")
		}
		if row.DestinationPrefix.PrefixLength != 0 {
			continue
		}
		var hop netip.Addr
		switch row.NextHop.Family {
		case windows.AF_INET:
			hop = netip.AddrFrom4((*windows.RawSockaddrInet4)(unsafe.Pointer(&row.NextHop)).Addr)
		case windows.AF_INET6:
			hop = netip.AddrFrom16((*windows.RawSockaddrInet6)(unsafe.Pointer(&row.NextHop)).Addr)
		default:
			continue
		}
		routes = append(routes, defaultRoute{int(row.InterfaceIndex), hop, row.Metric})
	}
	return routes, nil
}

// The down Wintun adapter may advertise these three Windows defaults.
func placeholderDNS(addresses []string) bool {
	for _, dns := range addresses {
		if dns != "fec0:0:0:ffff::1" && dns != "fec0:0:0:ffff::2" && dns != "fec0:0:0:ffff::3" {
			return false
		}
	}
	return true
}

func networkSnapshot(adapters map[int]networkAdapter, routes []defaultRoute) string {
	// Enumeration order may vary. DNS priority within each adapter matters.
	lines := []string{"windows"}
	for index, a := range adapters {
		if !a.up && !a.tun && strings.HasPrefix(a.name, "WorkNook-") && placeholderDNS(a.dns) {
			continue
		}
		if len(a.dns) > 0 {
			lines = append(lines, fmt.Sprintf("dns %d %s", index, strings.Join(a.dns, ",")))
		}
	}
	for _, route := range routes {
		lines = append(lines, fmt.Sprintf("route %d %s", route.index, route.hop))
	}
	slices.Sort(lines)
	return strings.Join(lines, "\n")
}

func snapshotWithAdapters(ctx context.Context, adapters map[int]networkAdapter) string {
	routes, err := windowsDefaultRoutes()
	if err != nil || ctx.Err() != nil {
		return ""
	}
	return networkSnapshot(adapters, routes)
}

// Usually the worker has already released the interface. Verify removal and
// DNS restoration from the same fresh enumeration in that common case.
func afterTunnel(ctx context.Context, device string) (string, bool) {
	var snapshot string
	released := waitTunnelRelease(ctx, 3200*time.Millisecond, func() bool {
		adapters, err := windowsAdapters()
		if err != nil || windowsTunnelBusy(adapters, device) {
			return true
		}
		var retired uint64
		for _, a := range adapters {
			if a.name != device {
				continue
			}
			retired = a.luid
			if !placeholderDNS(a.dns) {
				return true
			}
		}
		routes, err := checkedRoutes(retired)
		if err != nil || ctx.Err() != nil {
			return true
		}
		snapshot = networkSnapshot(adapters, routes)
		return false
	})
	return snapshot, released
}

func beforeTunnel(ctx context.Context) (string, error) {
	adapters, err := windowsAdapters()
	if err != nil {
		return "", errors.New("无法读取系统网卡信息，请检查网络后重试。")
	}
	for _, target := range publicRouteTargets {
		if index, err := bestWindowsInterface(target); err == nil && adapters[index].vpn {
			return "", errOtherVPN
		}
	}
	if tunnelIndex(adapters, "*") != 0 {
		return "", errTunnelInUse
	}
	snapshot := snapshotWithAdapters(ctx, adapters)
	if snapshot == "" {
		return "", errors.New("无法读取连接前的系统路由和 DNS，请检查网络后重试。")
	}
	return snapshot, nil
}

func tunnelIndex(adapters map[int]networkAdapter, device string) int {
	for index, a := range adapters {
		if a.tun && (device == "*" || a.name == device) {
			return index
		}
	}
	return 0
}

// A parked adapter can still be enumerated. Its link must be down and
// the assigned tunnel address must be gone before disconnect completes.
func windowsTunnelBusy(adapters map[int]networkAdapter, device string) bool {
	for _, a := range adapters {
		if a.name == device && (a.tun || a.up) {
			return true
		}
	}
	return false
}

func tunnelInterfaceActive(device string) bool {
	adapters, err := readWindowsAdapters(windows.GAA_FLAG_SKIP_DNS_SERVER)
	// A failed enumeration cannot confirm that cleanup succeeded.
	return err != nil || windowsTunnelBusy(adapters, device)
}

func systemRouteActive(ctx context.Context, device string) bool {
	// Query just the winning interface and the address assigned by Mihomo.
	// A full adapter enumeration can stall during Windows network updates.
	index, err := bestWindowsInterface(publicRouteTargets[0])
	if err != nil || index == 0 || ctx.Err() != nil {
		return false
	}
	for _, target := range publicRouteTargets[1:] {
		if best, err := bestWindowsInterface(target); err != nil || best != index {
			return false
		}
	}
	row := windows.MibIfRow2{InterfaceIndex: uint32(index)}
	if windows.GetIfEntry2Ex(windows.MibIfEntryNormalWithoutStatistics, &row) != nil ||
		row.OperStatus != windows.IfOperStatusUp || windows.UTF16ToString(row.Alias[:]) != device {
		return false
	}
	address := windows.MibUnicastIpAddressRow{InterfaceLuid: row.InterfaceLuid}
	v4 := (*windows.RawSockaddrInet4)(unsafe.Pointer(&address.Address))
	v4.Family = windows.AF_INET
	v4.Addr = netip.MustParsePrefix(tunRange).Addr().As4()
	return windows.GetUnicastIpAddressEntry(&address) == nil && ctx.Err() == nil
}

func delayUplink(adapters map[int]networkAdapter, routes []defaultRoute, tunnel int) string {
	var best string
	var metric uint64
	for _, route := range routes {
		a := adapters[route.index]
		if !route.hop.Is4() || route.index == tunnel || !a.up || a.vpn || a.name == "" {
			continue
		}
		total := uint64(route.metric) + uint64(a.metric)
		if best == "" || total < metric {
			best, metric = a.name, total
		}
	}
	return best
}

func delayInterface(ctx context.Context, tunnel string) (string, error) {
	if tunnel == "" {
		return "", nil
	}
	adapters, err := windowsAdapters()
	index := tunnelIndex(adapters, tunnel)
	if err != nil || index == 0 {
		return "", errors.New("当前系统虚拟网卡不可用，请重新连接。")
	}
	routes, routeErr := windowsDefaultRoutes()
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if routeErr == nil {
		if name := delayUplink(adapters, routes, index); name != "" {
			return name, nil
		}
	}
	return "", errors.New("无法确认测速所用的外网网卡，请检查 Wi-Fi、以太网或 VPN 的默认路由。")
}

// Scope delay caches to the physical uplink. A parked WorkNook adapter must
// not split caches just because Windows assigned it placeholder DNS entries.
func delayNetwork() string {
	adapters, err := windowsAdapters()
	if err != nil {
		return unknownNetwork
	}
	routes, err := windowsDefaultRoutes()
	if err != nil {
		return unknownNetwork
	}
	for index, a := range adapters {
		if a.tun || strings.HasPrefix(a.name, "WorkNook-") {
			delete(adapters, index)
		}
	}
	routes = slices.DeleteFunc(routes, func(r defaultRoute) bool { _, ok := adapters[r.index]; return !ok })
	return "win9|" + delayUplink(adapters, routes, -1) + "|" + networkSnapshot(adapters, routes)
}
