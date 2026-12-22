//go:build !darwin && !windows

package main

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"os/exec"
)

var unsupportedTunnel = errors.New("当前平台不支持系统级 TUN。")

func lockSystemTunnel() (func(), error) { return nil, unsupportedTunnel }

func launchTunnelWorker(string, string) error                       { return unsupportedTunnel }
func tunnelWorkerPrivileged() bool                                  { return false }
func privateTunnelDirectory() (string, error)                       { return "", unsupportedTunnel }
func configureTunnelProcess(*exec.Cmd) error                        { return unsupportedTunnel }
func signalTunnelProcess(*os.Process) error                         { return unsupportedTunnel }
func tunnelSignals() []os.Signal                                    { return []os.Signal{os.Interrupt} }
func tunnelEnvironment(string) []string                             { return nil }
func systemDNSLookup(context.Context, string) ([]netip.Addr, error) { return nil, unsupportedTunnel }
func platformNetworkSnapshot(context.Context) string                { return "" }

func otherTunnel(context.Context) bool                        { return false }
func systemRouteActive(_ context.Context, device string) bool { return tunnelInterfaceActive(device) }
func delayInterface(context.Context, string) (string, error)  { return "", nil }
