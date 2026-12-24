package main

import (
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// One callback per process. IP Helper owns the rows and supplies only a
// partial view. Wake waiters and let them re-read authoritative OS state.
var netEvents struct {
	once sync.Once
	sync.Mutex
	changed chan struct{}
	handles []windows.Handle
}

func networkSignal() <-chan struct{} {
	netEvents.once.Do(func() {
		netEvents.changed = make(chan struct{})
		callback := windows.NewCallback(func(_ uintptr, _ uintptr, _ uintptr) uintptr {
			netEvents.Lock()
			close(netEvents.changed)
			netEvents.changed = make(chan struct{})
			netEvents.Unlock()
			return 0
		})
		for _, subscribe := range []func(uint16, uintptr, unsafe.Pointer, bool, *windows.Handle) error{
			windows.NotifyRouteChange2, windows.NotifyIpInterfaceChange, windows.NotifyUnicastIpAddressChange,
		} {
			var handle windows.Handle
			if subscribe(windows.AF_UNSPEC, callback, nil, false, &handle) == nil {
				netEvents.handles = append(netEvents.handles, handle)
			}
		}
	})
	netEvents.Lock()
	defer netEvents.Unlock()
	if len(netEvents.handles) != 3 {
		return nil
	}
	return netEvents.changed
}

func closeNetworkSignals() {
	// Do not hold the callback mutex while cancelling a registration.
	netEvents.once.Do(func() {})
	for _, h := range netEvents.handles {
		_ = windows.CancelMibChangeNotify2(h)
	}
}
