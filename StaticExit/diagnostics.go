package main

import (
	"path/filepath"
	"sync"
	"time"
)

// Only fixed categories and counters reach disk. Neither Mihomo messages nor
// proxy addresses, names, URLs or authentication fields belong in diagnostics.
type networkCheck struct {
	TCPMS       int64 `json:",omitempty"`
	TLSMS       int64 `json:",omitempty"`
	FirstByteMS int64 `json:",omitempty"`
	WarmHit     bool  `json:",omitempty"`
	FastRelay   bool  `json:",omitempty"`
	StopMS      int64 `json:",omitempty"`
	RouteMS     int64 `json:",omitempty"`
	DNSMS       int64 `json:",omitempty"`
	ExitMS      int64 `json:",omitempty"`

	At        time.Time
	ElapsedMS int64 `json:",omitempty"`
	PrepareMS int64 `json:",omitempty"`
	SwitchMS  int64 `json:",omitempty"`
	VerifyMS  int64 `json:",omitempty"`
	RestoreMS int64 `json:",omitempty"`
	Phase     string
	Result    string
	Nodes     map[string]nodeCounts `json:",omitempty"`
}
type nodeCounts struct {
	Total, Passed, TimedOut, SkipCertVerify    int
	Retried, Recovered, Unconfirmed, Alternate int
}

var checkLock sync.Mutex

func (m *manager) recordCheck(check networkCheck) {
	if !filepath.IsAbs(m.cache) {
		return
	}
	checkLock.Lock()
	defer checkLock.Unlock()
	path := filepath.Join(m.cache, "network-checks.json")
	saved, _ := readSettingsFile[[]networkCheck](path)
	var checks []networkCheck
	if saved != nil {
		checks = (*saved)[max(0, len(*saved)-63):]
	}
	check.At = time.Now().UTC()
	_ = writeSettingsFile(path, append(checks, check))
}

func (m *manager) saveMeasurements(req request, rows []nodeLatency, live bool, elapsed time.Duration) {
	nodes, err := parseProxies([]byte(req.Text))
	if err != nil {
		return
	}
	phase := "offline"
	if live {
		phase = "connected"
	}
	check := networkCheck{Phase: phase, ElapsedMS: elapsed.Milliseconds(), Result: "ok", Nodes: map[string]nodeCounts{}}
	byName := map[string]nodeLatency{}
	for _, row := range rows {
		byName[row.Name] = row
	}
	for _, node := range nodes {
		row, found := byName[node["name"].(string)]
		if !found {
			continue
		}
		kind := node["type"].(string)
		count := check.Nodes[kind]
		count.Total++
		if row.Attempts > 1 {
			count.Retried++
			if row.OK {
				count.Recovered++
			}
		}
		if node["skip-cert-verify"] == true {
			count.SkipCertVerify++
		}
		if row.OK {
			count.Passed++
		} else {
			check.Result = "errors"
		}
		if row.Unconfirmed {
			count.Unconfirmed++
		}
		if row.Site == 2 {
			count.Alternate++
		}
		if row.Timeout {
			count.TimedOut++
		}
		check.Nodes[kind] = count
	}
	m.recordCheck(check)
	delayCache(m.cache, req, rows)
}
