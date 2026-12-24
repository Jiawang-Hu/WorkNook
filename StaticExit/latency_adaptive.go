package main

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A pending alternate must never displace the original handshake. Ordinary
// probes leave a small emergency allowance, and alternates may also borrow
// any unused ordinary capacity. Both limits are acquired atomically.
type delayPool struct {
	sync.Mutex
	active, primary, limit, fast, congested int
	ordinary                                map[string]int
	byHost                                  map[string]int
	slow                                    map[string]bool
	wake                                    chan struct{}
}
type delaySlots struct {
	pool *delayPool
	host string
}

func (s delaySlots) acquire(ctx context.Context, extra bool) func() {
	p := s.pool
	for ctx.Err() == nil {
		p.Lock()
		total, local := p.limit, delayPerHost
		if p.slow[s.host] {
			local /= 2
		}
		if p.active < total+8 && p.byHost[s.host] < local+3 &&
			(extra || (p.primary < total && p.ordinary[s.host] < local)) {
			if !extra {
				p.primary++
				p.ordinary[s.host]++
			}
			p.active++
			p.byHost[s.host]++
			p.Unlock()
			return func() {
				p.Lock()
				if !extra {
					p.primary--
					p.ordinary[s.host]--
				}
				p.active--
				p.byHost[s.host]--
				close(p.wake)
				p.wake = make(chan struct{})
				p.Unlock()
			}
		}
		ch := p.wake
		p.Unlock()
		select {
		case <-ctx.Done():
			return nil
		case <-ch:
		}
	}
	return nil
}

func (s delaySlots) observe(row nodeLatency) {
	p := s.pool
	p.Lock()
	defer p.Unlock()
	switch {
	case row.OK && row.Attempts == 1 && row.Delay <= 300:
		p.fast++
		if p.fast >= 32 && p.limit >= 32 {
			if p.congested == 0 {
				p.limit = min(96, p.limit+32)
			}
			p.congested = 0
			delete(p.slow, s.host)
			p.fast = 0
		}
	case row.Unconfirmed:
		// Local controller failures are a pressure signal. A silent test site
		// alone is not evidence that the relay host is congested.
		p.congested++
		if p.congested >= 4 {
			p.slow[s.host] = true
			p.limit = min(p.limit, max(32, p.limit-16))
			p.fast = 0
			p.congested = 0
		}
	}
}

func delayHost(n delayNode) string { return strings.ToLower(strings.TrimSuffix(n.host, ".")) }

func adaptiveRound(ctx context.Context, indices []int, workers int, nodes []delayNode, rows []nodeLatency, probe func(context.Context, int, delaySlots) nodeLatency) {
	pool := &delayPool{limit: workers, ordinary: map[string]int{}, byHost: map[string]int{}, slow: map[string]bool{}, wake: make(chan struct{})}
	var group sync.WaitGroup
	for _, i := range indices {
		if ctx.Err() != nil {
			break
		}
		group.Add(1)
		go func() {
			defer group.Done()
			slots := delaySlots{pool, delayHost(nodes[i])}
			release := slots.acquire(ctx, false)
			if release == nil {
				return
			}
			defer release()
			if ctx.Err() != nil {
				return
			}
			row := probe(ctx, i, slots)
			if ctx.Err() == nil {
				rows[i] = row
				slots.observe(row)
			}
		}()
	}
	group.Wait()
}

// Each node freezes its site order at dispatch. A primary outage confined
// to one host only changes the order for that host.
type siteHistory struct {
	sync.Mutex
	primary, backup int
	hosts           map[string]int
}

func (h *siteHistory) first(host string) int {
	h.Lock()
	defer h.Unlock()
	if h.hosts[host] >= 4 || (h.primary == 0 && h.backup >= 4 && len(h.hosts) >= 2) {
		return 2
	}
	return 1
}
func (h *siteHistory) record(host string, site int) {
	h.Lock()
	defer h.Unlock()
	if site == 1 {
		h.primary++
		delete(h.hosts, host)
	} else {
		h.backup++
		h.hosts[host]++
	}
}

func windowsDelay(ctx context.Context, process *coreProcess, slots delaySlots, attempt func(context.Context, int) nodeLatency) nodeLatency {
	task, cancel := context.WithTimeout(ctx, windowsNodeBudget)
	defer cancel()
	deadline, _ := task.Deadline()
	replies := make(chan nodeLatency, 2)
	go func() { replies <- attempt(task, 1) }()
	timer := time.NewTimer(950 * time.Millisecond)
	defer timer.Stop()
	var row nodeLatency
	select {
	case row = <-replies:
	case <-timer.C:
		wait, end := context.WithDeadline(task, deadline.Add(-250*time.Millisecond))
		slot := make(chan func(), 1)
		go func() { slot <- slots.acquire(wait, true) }()
		select {
		case row = <-replies:
			end()
			if release := <-slot; release != nil {
				release()
			}
		case release := <-slot:
			end()
			if release != nil && time.Until(deadline) >= 250*time.Millisecond && task.Err() == nil && process.running() {
				go func() { replies <- attempt(task, 2) }()
				row = <-replies
				if row.OK {
					cancel()
				}
				other := <-replies
				if !row.OK {
					row = other
				}
				row.Attempts = 2
			} else {
				row = <-replies
			}
			if release != nil {
				release()
			}
		}
	}
	for !row.OK && row.Attempts < 3 && process.running() && task.Err() == nil {
		pause := 70 * time.Millisecond
		if row.Attempts == 2 {
			pause = 180 * time.Millisecond
		}
		if time.Until(deadline) < pause+200*time.Millisecond {
			break
		}
		select {
		case <-task.Done():
			return row
		case <-time.After(pause):
		}
		row = attempt(task, row.Attempts+1)
	}
	return row
}

func adaptiveDelays(ctx context.Context, process *coreProcess, client *http.Client, route, secret, target string, nodes []delayNode, updates chan<- nodeLatency) ([]nodeLatency, error) {
	rows := make([]nodeLatency, len(nodes))
	history := siteHistory{hosts: make(map[string]int)}
	sites := [3]string{"", target, target}
	if target == delayTarget {
		sites[2] = delayBackup
	}
	// Record actual attempts separately from time spent waiting for a slot.
	type evidence struct {
		tested [3]bool
		timed  [3]bool
	}
	evidenceByNode := make([]evidence, len(nodes))
	requestDelay := func(task context.Context, i, site, number int) nodeLatency {
		row := nodeLatency{Name: nodes[i].name, Attempts: number, Site: site}
		deadline, _ := task.Deadline()
		ms := max(1, (time.Until(deadline) + time.Millisecond - 1).Milliseconds())
		address := route + "/proxies/" + nodes[i].alias + "/delay?url=" + url.QueryEscape(sites[site]) + "&timeout=" + strconv.FormatInt(ms, 10) + "&expected=204"
		var result struct{ Delay *uint16 }
		err := controllerJSON(task, client, address, secret, &result)
		row.TestedAt = time.Now().UnixMilli()
		ev := &evidenceByNode[i]
		ev.tested[site] = ev.tested[site] || ms >= 250
		switch {
		case err == nil && result.Delay != nil && *result.Delay > 0 && *result.Delay <= 5000:
			row.OK = true
			row.Delay = *result.Delay
			history.record(delayHost(nodes[i]), site)
		case errors.Is(err, errDelayTimeout) || errors.Is(task.Err(), context.DeadlineExceeded):
			row.Timeout = true
			// An immediate 504 is not proof that the node exhausted its
			// handshake window. A local controller may also be saturated.
			ev.timed[site] = time.Until(deadline) <= 25*time.Millisecond
		case err != nil && !errors.Is(err, errControllerRejected):
			row.Unconfirmed = true
		}
		return row
	}
	publish := func(row nodeLatency) {
		if updates != nil && ctx.Err() == nil {
			select {
			case updates <- row:
			default:
			}
		}
	}
	adaptiveRound(ctx, failedDelays(rows), delayParallelism, nodes, rows, func(task context.Context, i int, s delaySlots) nodeLatency {
		first := history.first(s.host)
		row := windowsDelay(task, process, s, func(c context.Context, n int) nodeLatency {
			site := first
			if n == 2 {
				site = 3 - first
			}
			return requestDelay(c, i, site, n)
		})
		if row.OK {
			publish(row)
		} else {
			// Never publish a timeout before we have batch-wide evidence.
			publish(nodeLatency{Name: row.Name, Unconfirmed: true})
		}
		return row
	})
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !process.running() {
		return nil, errors.New("测速内核已退出。")
	}
	// If a full pool denied a second site, allow a single bounded verification
	// pass only where there is evidence of a working test site. Never give a
	// short or cancelled recheck the authority to declare a timeout.
	var unresolved []int
	for i, row := range rows {
		if row.OK {
			continue
		}
		ev := evidenceByNode[i]
		if row.Timeout && (sites[1] == sites[2] || !ev.tested[1] || !ev.tested[2] || history.primary+history.backup == 0 || !ev.timed[1] || !ev.timed[2]) {
			row.Timeout = false
			row.Unconfirmed = true
		}
		if row.Unconfirmed && history.primary+history.backup > 0 && row.Attempts < 3 {
			unresolved = append(unresolved, i)
		}
		rows[i] = row
	}
	if len(unresolved) > 0 {
		check, done := context.WithTimeout(ctx, 1800*time.Millisecond)
		adaptiveRound(check, unresolved, 8, nodes, rows, func(t context.Context, i int, s delaySlots) nodeLatency {
			old := rows[i]
			site := 3 - old.Site
			if candidate := requestDelay(t, i, site, old.Attempts+1); candidate.OK {
				return candidate
			}
			old.Attempts++
			return old
		})
		done()
	}
	if history.primary > 0 && history.backup > 0 {
		compareSites(ctx, rows, requestDelay)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !process.running() {
		return nil, errors.New("测速内核已退出。")
	}
	for _, i := range unresolved {
		if rows[i].OK {
			publish(rows[i])
		}
	}
	return rows, nil
}

// Compare the leading relays on one working site. Never overwrite a measured
// success with a short recheck or rank HTTP and HTTPS handshakes as identical.
func compareSites(ctx context.Context, rows []nodeLatency, probe func(context.Context, int, int, int) nodeLatency) {
	var leaders [3][]int
	for i, r := range rows {
		if r.OK && (r.Site == 1 || r.Site == 2) {
			leaders[r.Site] = append(leaders[r.Site], i)
		}
	}
	for _, indices := range leaders[1:] {
		if len(indices) == 0 {
			return
		}
		sort.SliceStable(indices, func(a, b int) bool { return rows[indices[a]].Delay < rows[indices[b]].Delay })
	}
	a, b := rows[leaders[1][0]], rows[leaders[2][0]]
	if a.Delay == b.Delay {
		return
	}
	target := 1
	if len(leaders[2]) > len(leaders[1]) {
		target = 2
	}
	check, stop := context.WithTimeout(ctx, 450*time.Millisecond)
	defer stop()
	var wg sync.WaitGroup
	candidates := leaders[3-target]
	for _, i := range candidates[:min(3, len(candidates))] {
		if rows[i].Attempts >= 3 {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if measured := probe(check, i, target, rows[i].Attempts+1); measured.OK {
				rows[i].Rank = measured.Delay
			}
		}()
	}
	wg.Wait()
	for _, i := range leaders[target] {
		rows[i].Rank = rows[i].Delay
	}
}
