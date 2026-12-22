package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestTimezoneRestoresOriginalAfterSwitchAndRecovery(t *testing.T) {
	ctx := context.Background()
	current := "Asia/Shanghai"
	var denied bool
	system := zoneSystem{
		read: func(context.Context) (string, error) { return current, nil },
		set: func(_ context.Context, zone string) error {
			if denied {
				return errors.New("test authorization declined")
			}
			current = zone
			return nil
		},
		convert: func(zone string) (string, error) { return zone, nil },
	}
	path := filepath.Join(t.TempDir(), "timezone.json")
	session := timezoneSession{path, system}
	if err := session.apply(ctx, "America/Los_Angeles"); err != nil || current != "America/Los_Angeles" {
		t.Fatalf("initial switch failed: %v", err)
	}
	denied = true
	if err := session.apply(ctx, "Asia/Tokyo"); err == nil || current != "America/Los_Angeles" {
		t.Fatal("failed change lost the active zone")
	}
	denied = false
	if err := session.apply(ctx, "Asia/Tokyo"); err != nil || current != "Asia/Tokyo" {
		t.Fatalf("second switch did not take effect: %v", err)
	}
	recovered := timezoneSession{path, system}
	if err := recovered.restore(ctx); err != nil || current != "Asia/Shanghai" {
		t.Fatalf("session did not restore pre-connection zone: %v", err)
	}
	if err := recovered.apply(ctx, "Asia/Tokyo"); err != nil {
		t.Fatal(err)
	}
	current = "Europe/London"
	if err := recovered.restore(ctx); err != nil || current != "Europe/London" {
		t.Fatalf("restoration overwrote a manual zone change: %v", err)
	}
}

func TestChromeLanguageRevertsOnlyManagedFields(t *testing.T) {
	for _, windows := range []bool{false, true} {
		ctx := context.Background()
		root := t.TempDir()
		defaultPrefs := filepath.Join(root, "Default", "Preferences")
		otherPrefs := filepath.Join(root, "Profile 1", "Preferences")
		localState := filepath.Join(root, "Local State")
		journal := filepath.Join(t.TempDir(), "chrome-language.json")
		for path, data := range map[string]string{
			defaultPrefs: `{"intl":{"selected_languages":"zh-CN,zh","accept_languages":"zh-CN,zh"},"account_values":{"intl":{"selected_languages":"ja"}},"untouched":1234567890123456789}`,
			otherPrefs:   `{"other":true}`, localState: `{"intl":{"app_locale":"zh-CN"}}`,
		} {
			if err := replaceLocalFile(path, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
		}
		nativeLocale := json.RawMessage(`["fr"]`)
		running := true
		platform := chromePlatform{root: root, localState: windows, running: func(context.Context) (bool, error) { return running, nil }}
		if !windows {
			platform.readLocale = func(context.Context) (json.RawMessage, error) { return nativeLocale, nil }
			platform.writeLocale = func(_ context.Context, value json.RawMessage) error {
				nativeLocale = value
				return nil
			}
		}
		if _, err := setChromeLanguage(ctx, platform, journal, true); err == nil {
			t.Fatal("changed preferences while Chrome was running")
		}
		if _, err := os.Stat(journal); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("created backup while Chrome was running")
		}
		running = false
		if reopened, err := setChromeLanguage(ctx, platform, journal, true); err != nil || reopened != nil {
			t.Fatal(err)
		}
		assertChromeField(t, defaultPrefs, `"en-US,en"`, "intl", "selected_languages")
		assertChromeField(t, defaultPrefs, `"en-US,en"`, "account_values", "intl", "selected_languages")
		assertChromeField(t, otherPrefs, `"en-US,en"`, "intl", "selected_languages")
		assertChromeField(t, defaultPrefs, `1234567890123456789`, "untouched")
		if windows {
			assertChromeField(t, localState, `"en-US"`, "intl", "app_locale")
		} else if string(nativeLocale) != `["en-US"]` {
			t.Fatal("macOS locale was not applied")
		}
		object, mode, err := chromeFile(defaultPrefs)
		if err != nil {
			t.Fatal(err)
		}
		if err := setJSONField(object, []string{"intl", "selected_languages"}, json.RawMessage(`"de"`)); err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(object)
		if err := replaceLocalFile(defaultPrefs, data, mode); err != nil {
			t.Fatal(err)
		}
		if reopened, err := setChromeLanguage(ctx, platform, journal, false); err != nil || reopened != nil {
			t.Fatal(err)
		}
		assertChromeField(t, defaultPrefs, `"de"`, "intl", "selected_languages")
		assertChromeField(t, defaultPrefs, `"zh-CN,zh"`, "intl", "accept_languages")
		assertChromeField(t, defaultPrefs, `"ja"`, "account_values", "intl", "selected_languages")
		assertChromeField(t, otherPrefs, ``, "intl", "selected_languages")
		if windows {
			assertChromeField(t, localState, `"zh-CN"`, "intl", "app_locale")
		} else if string(nativeLocale) != `["fr"]` {
			t.Fatal("macOS locale was not restored")
		}
	}
}

func TestChromeLanguageReopensAfterEditOrFailure(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	journal := filepath.Join(t.TempDir(), "chrome-language.json")
	path := filepath.Join(root, "Default", "Preferences")
	running, reopenFails := true, false
	closed, reopened := 0, 0
	platform := chromePlatform{
		root: root,
		running: func(context.Context) (bool, error) {
			return running, nil
		},
		closeForEdit: func(context.Context) (func() error, error) {
			if !running {
				t.Fatal("Chrome was not running before the switch")
			}
			running = false
			closed++
			return func() error {
				reopened++
				if reopenFails {
					return errors.New("simulated launch failure")
				}
				running = true
				return nil
			}, nil
		},
	}

	if state, err := setChromeLanguage(ctx, platform, journal, true); err == nil || state == nil || !*state {
		t.Fatalf("failed edit did not reopen Chrome: %v", err)
	}
	if err := replaceLocalFile(path, []byte(`{"intl":{"selected_languages":"de"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if state, err := setChromeLanguage(ctx, platform, journal, true); err != nil || state == nil || !*state {
		t.Fatalf("successful edit did not reopen Chrome: %v", err)
	}
	assertChromeField(t, path, `"en-US,en"`, "intl", "selected_languages")

	reopenFails = true
	if state, err := setChromeLanguage(ctx, platform, journal, false); err != nil || state == nil || *state {
		t.Fatalf("launch failure did not preserve the successful edit: %v", err)
	}
	assertChromeField(t, path, `"de"`, "intl", "selected_languages")
	if closed != 3 || reopened != 3 {
		t.Fatalf("expected three matching closes and reopens, got %d and %d", closed, reopened)
	}
}

func assertChromeField(t *testing.T, path, expected string, keys ...string) {
	t.Helper()
	object, _, err := chromeFile(path)
	if err != nil {
		t.Fatal(err)
	}
	value, err := jsonField(object, keys)
	if err != nil || string(value) != expected {
		t.Fatalf("unexpected Chrome language value %s: %s (%v)", keys, value, err)
	}
}

func TestVergeMigrationUsesOnlyCachedNodesAndStaticExit(t *testing.T) {
	files := map[string]string{
		"profiles.yaml": `current: sample
items:
- {uid: sample, type: remote, name: Example, url: "https://example.test/sub", file: sample.yaml}
- {uid: skip, type: script, file: ignored.js}`,
		"profiles/sample.yaml": `proxies: [{name: relay, type: socks5, server: relay.example, port: 1080}]
external-controller: 0.0.0.0:9090`,
		"clash-verge.yaml": `proxies: [{name: 静态IP出口, type: socks5, server: exit.example, port: 1080, username: example, password: fixture}]`,
	}
	result, err := importVerge(context.Background(), files)
	if err != nil || len(result.Subscriptions) != 1 || result.Current != "sample" || result.Subscriptions[0].Relay != "relay" || result.Exit == nil || result.Exit.Password != "fixture" {
		t.Fatalf("migration did not produce the expected records: %v", err)
	}
	files["profiles.yaml"] = `items: [{uid: bad, type: local, file: ../not-a-profile.yaml}]`
	if _, err := importVerge(context.Background(), files); err == nil {
		t.Fatal("migration accepted a file outside the selected profiles directory")
	}
}
