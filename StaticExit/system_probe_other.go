//go:build !darwin

package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"
)

func systemProbeClient() *http.Client {
	transport := &http.Transport{TLSHandshakeTimeout: 4 * time.Second, DialContext: func(ctx context.Context, network, target string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(target)
		if err != nil {
			return nil, err
		}
		addresses, err := systemDNSLookup(ctx, host)
		if err != nil {
			return nil, err
		}
		if allTunnelAddresses(addresses) {
			return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, network, net.JoinHostPort(addresses[0].String(), port))
		}
		return nil, errors.New("出口检测未经过系统 TUN DNS。")
	}}
	return &http.Client{Transport: transport, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}
