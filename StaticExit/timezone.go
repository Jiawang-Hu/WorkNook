package main

import (
	"context"
	"errors"
	"path/filepath"
	"regexp"
	"time"
	_ "time/tzdata"
)

var zonePattern = regexp.MustCompile(`^(UTC|GMT|[A-Za-z_]+(/[A-Za-z0-9_+\-]+){1,3})$`)

func validZone(zone string) bool {
	if len(zone) > 100 || !zonePattern.MatchString(zone) {
		return false
	}
	_, err := time.LoadLocation(zone)
	return err == nil
}

type zoneSystem struct {
	read    func(context.Context) (string, error)
	set     func(context.Context, string) error
	convert func(string) (string, error)
}

type timezoneBackup struct {
	Original string `json:"original"`
	Applied  string `json:"applied"`
	Pending  string `json:"pending,omitempty"`
}

type timezoneSession struct {
	path string
	os   zoneSystem
}

func (t timezoneSession) apply(ctx context.Context, iana string) error {
	if !validZone(iana) {
		return errors.New("无法确定出口时区。")
	}
	target, err := t.os.convert(iana)
	if err != nil {
		return err
	}
	current, err := t.os.read(ctx)
	if err != nil {
		return err
	}
	if current == target {
		return nil
	}
	saved, err := readSettingsFile[timezoneBackup](t.path)
	if err != nil {
		return err
	}
	pending := timezoneBackup{Original: current, Pending: target}
	if saved != nil && (current == saved.Applied || current == saved.Pending) {
		pending.Original = saved.Original
		pending.Applied = current
	}
	if err := writeSettingsFile(t.path, pending); err != nil {
		return err
	}
	if err := t.os.set(ctx, target); err != nil {
		// If the command failed before changing the clock, restore the previous journal.
		if actual, readErr := t.os.read(ctx); readErr == nil && actual == current {
			if saved != nil {
				_ = writeSettingsFile(t.path, saved)
			} else {
				_ = removeSettingsFile(t.path)
			}
		}
		return err
	}
	pending.Applied, pending.Pending = target, ""
	return writeSettingsFile(t.path, pending)
}

func (t timezoneSession) restore(ctx context.Context) error {
	saved, err := readSettingsFile[timezoneBackup](t.path)
	if err != nil || saved == nil {
		return err
	}
	current, err := t.os.read(ctx)
	if err != nil {
		return err
	}
	if current != saved.Original && (current == saved.Applied || current == saved.Pending) {
		if err := t.os.set(ctx, saved.Original); err != nil {
			return err
		}
	}
	return removeSettingsFile(t.path)
}

func (m *manager) timezoneSession() timezoneSession {
	return timezoneSession{filepath.Join(m.stateDir, "timezone.json"), platformTimezone()}
}

func (m *manager) restoreTimezone(ctx context.Context) {
	if m.stateDir == "" {
		return
	}
	m.timezoneWarning = ""
	if err := m.restorePlatformTimezone(ctx); err != nil {
		m.timezoneWarning = "原系统时区尚未恢复。" + err.Error()
	}
	if err := m.timezoneSession().restore(ctx); err != nil {
		m.timezoneWarning = "原系统时区尚未恢复。" + err.Error()
	}
}

func (m *manager) updateLocation(ctx context.Context, process *coreProcess) {
	if m.location == nil || process.info.IP == "" {
		return
	}
	m.cancelLocation()
	process.info.Location = nil
	if !m.followTimezone {
		m.restoreTimezone(ctx)
		m.startLocation(process.info.IP)
		return
	}
	location, err := m.location(ctx, process.info.IP)
	if err == nil {
		process.info.Location = &location
	}
	m.applyLocationTimezone(ctx, process)
}

func (m *manager) applyLocationTimezone(ctx context.Context, process *coreProcess) {
	if process.info.Location == nil || process.info.Location.Timezone == "" {
		m.restoreTimezone(ctx)
		m.timezoneWarning += "未能查询出口时区。"
		return
	}
	m.timezoneWarning = ""
	if err := m.applyPlatformTimezone(ctx, process.info.Location.Timezone); err != nil {
		m.timezoneWarning = "时区未能跟随出口。" + err.Error()
	}
}
