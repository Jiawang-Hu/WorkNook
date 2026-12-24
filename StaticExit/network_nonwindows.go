//go:build !windows

package main

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"time"
)

func beforeTunnel(ctx context.Context) (string, error) {
	if otherTunnel(ctx) {
		return "", errOtherVPN
	}
	if tunnelInterfaceActive("*") {
		return "", errTunnelInUse
	}
	return platformNetworkSnapshot(ctx), nil
}

func afterTunnel(ctx context.Context, device string) (string, bool) {
	if device != "" && !waitTunnelRelease(ctx, 3200*time.Millisecond, func() bool { return tunnelInterfaceActive(device) }) {
		return "", false
	}
	return platformNetworkSnapshot(ctx), true
}

func tunnelInterfaceActive(device string) bool {
	interfaces, _ := net.Interfaces()
	for _, item := range interfaces {
		if device == "utun" {
			if !strings.HasPrefix(item.Name, "utun") {
				continue
			}
		} else if device != "*" && item.Name != device {
			continue
		}
		addrs, _ := item.Addrs()
		for _, address := range addrs {
			ip, err := netip.ParsePrefix(address.String())
			if err == nil && tunNetwork.Contains(ip.Addr()) {
				return true
			}
		}
	}
	return false
}

func delayNetwork() string { return "" }

func networkSignal() <-chan struct{} { return nil }
func closeNetworkSignals()           {}
