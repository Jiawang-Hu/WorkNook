package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

var englishRequestLanguages = json.RawMessage(`"en-US,en"`)
var englishChromeLocale = json.RawMessage(`"en-US"`)
var englishAppleLanguages = json.RawMessage(`["en-US"]`)

type chromePlatform struct {
	root         string
	localState   bool
	running      func(context.Context) (bool, error)
	closeForEdit func(context.Context) (reopen func() error, err error)
	readLocale   func(context.Context) (json.RawMessage, error)
	writeLocale  func(context.Context, json.RawMessage) error
}

type chromeLanguageBackup struct {
	Enabled bool                 `json:"enabled"`
	Files   []chromeLanguageFile `json:"files"`
	Locale  json.RawMessage      `json:"locale,omitempty"`
}

type chromeLanguageFile struct {
	Folder   string                     `json:"folder,omitempty"`
	Original map[string]json.RawMessage `json:"original"`
}

type jsonObject map[string]json.RawMessage

func chromePreferencePath(root, folder string) (string, error) {
	if folder == "" {
		return filepath.Join(root, "Local State"), nil
	}
	if folder != "Default" && (!strings.HasPrefix(folder, "Profile ") || filepath.Base(folder) != folder) {
		return "", errors.New("Chrome 资料路径无效。")
	}
	parent := filepath.Join(root, folder)
	if info, err := os.Lstat(parent); err != nil || !info.IsDir() {
		if err != nil {
			return "", err
		}
		return "", errors.New("Chrome 资料目录类型无效。")
	}
	return filepath.Join(parent, "Preferences"), nil
}

func chromeFile(path string) (jsonObject, os.FileMode, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, 0, err
	}
	if !info.Mode().IsRegular() || info.Size() > 32<<20 {
		return nil, 0, errors.New("Chrome 配置文件类型或大小不受支持。")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	defer file.Close()
	var object jsonObject
	decoder := json.NewDecoder(io.LimitReader(file, 32<<20))
	if decoder.Decode(&object) != nil || object == nil || decoder.Decode(new(any)) != io.EOF {
		return nil, 0, errors.New("无法读取 Chrome 的语言偏好。")
	}
	return object, info.Mode().Perm(), nil
}

func jsonField(object jsonObject, keys []string) (json.RawMessage, error) {
	if len(keys) == 1 {
		return object[keys[0]], nil
	}
	nested := jsonObject{}
	if value, found := object[keys[0]]; found {
		if json.Unmarshal(value, &nested) != nil || nested == nil {
			return nil, errors.New("Chrome 语言偏好结构无效。")
		}
	}
	return jsonField(nested, keys[1:])
}

func setJSONField(object jsonObject, keys []string, value json.RawMessage) error {
	if len(keys) == 1 {
		if value == nil {
			delete(object, keys[0])
		} else {
			object[keys[0]] = value
		}
		return nil
	}
	nested := jsonObject{}
	if raw, found := object[keys[0]]; found {
		if json.Unmarshal(raw, &nested) != nil || nested == nil {
			return errors.New("Chrome 语言偏好结构无效。")
		}
	}
	if err := setJSONField(nested, keys[1:], value); err != nil {
		return err
	}
	if len(nested) == 0 {
		delete(object, keys[0])
		return nil
	}
	raw, err := json.Marshal(nested)
	if err != nil {
		return err
	}
	object[keys[0]] = raw
	return nil
}

func recordChromeLanguage(platform chromePlatform) ([]chromeLanguageFile, error) {
	entries, err := os.ReadDir(platform.root)
	if err != nil {
		return nil, errors.New("没有找到 Google Chrome 的默认用户资料目录。")
	}
	var folders []string
	if platform.localState {
		folders = append(folders, "")
	}
	for _, entry := range entries {
		if entry.IsDir() && (entry.Name() == "Default" || strings.HasPrefix(entry.Name(), "Profile ")) {
			folders = append(folders, entry.Name())
		}
	}
	var files []chromeLanguageFile
	for _, folder := range folders {
		path, err := chromePreferencePath(platform.root, folder)
		if err != nil {
			return nil, err
		}
		object, _, err := chromeFile(path)
		if errors.Is(err, os.ErrNotExist) && folder != "" {
			continue
		}
		if err != nil {
			return nil, err
		}
		keys := []string{"intl.app_locale"}
		if folder != "" {
			keys = []string{"intl.selected_languages", "intl.accept_languages"}
			if account, err := jsonField(object, []string{"account_values", "intl"}); err != nil {
				return nil, err
			} else if account != nil {
				keys = append(keys, "account_values.intl.selected_languages", "account_values.intl.accept_languages")
			}
		}
		saved := chromeLanguageFile{folder, make(map[string]json.RawMessage)}
		for _, key := range keys {
			value, err := jsonField(object, strings.Split(key, "."))
			if err != nil {
				return nil, err
			}
			saved.Original[key] = value
		}
		files = append(files, saved)
	}
	if len(files) == 0 || (platform.localState && len(files) == 1) {
		return nil, errors.New("请先启动一次 Google Chrome 并正常退出。")
	}
	return files, nil
}

func chromeReadyForEdit(ctx context.Context, platform chromePlatform) error {
	running, err := platform.running(ctx)
	if err != nil {
		return errors.New("无法确认 Chrome 已退出。")
	}
	if running {
		return errors.New("Chrome 仍在运行，语言设置未完成。")
	}
	return nil
}

func applyChromeLanguage(ctx context.Context, platform chromePlatform, backup chromeLanguageBackup, enable bool) error {
	for _, file := range backup.Files {
		if err := chromeReadyForEdit(ctx, platform); err != nil {
			return err
		}
		path, err := chromePreferencePath(platform.root, file.Folder)
		if errors.Is(err, os.ErrNotExist) && !enable {
			continue
		}
		if err != nil {
			return err
		}
		object, mode, err := chromeFile(path)
		if errors.Is(err, os.ErrNotExist) && !enable {
			continue
		}
		if err != nil {
			return err
		}
		changed := false
		for key, original := range file.Original {
			var english json.RawMessage
			switch key {
			case "intl.app_locale":
				english = englishChromeLocale
			case "intl.selected_languages", "intl.accept_languages", "account_values.intl.selected_languages", "account_values.intl.accept_languages":
				english = englishRequestLanguages
			default:
				return errors.New("Chrome 备份包含未知语言字段。")
			}
			keys := strings.Split(key, ".")
			current, err := jsonField(object, keys)
			if err != nil {
				return err
			}
			desired := english
			if !enable {
				if !bytes.Equal(current, english) {
					continue
				}
				desired = original
				if bytes.Equal(desired, []byte("null")) {
					desired = nil
				}
			}
			if !bytes.Equal(current, desired) {
				if err := setJSONField(object, keys, desired); err != nil {
					return err
				}
				changed = true
			}
		}
		if changed {
			data, err := json.Marshal(object)
			if err != nil {
				return err
			}
			if err := replaceLocalFile(path, data, mode); err != nil {
				return err
			}
		}
	}
	if platform.writeLocale != nil {
		if err := chromeReadyForEdit(ctx, platform); err != nil {
			return err
		}
		current, err := platform.readLocale(ctx)
		if err != nil {
			return err
		}
		if enable && !bytes.Equal(current, englishAppleLanguages) {
			return platform.writeLocale(ctx, englishAppleLanguages)
		}
		if !enable && bytes.Equal(current, englishAppleLanguages) && !bytes.Equal(current, backup.Locale) {
			return platform.writeLocale(ctx, backup.Locale)
		}
	}
	return nil
}

func setChromeLanguage(ctx context.Context, platform chromePlatform, journal string, enable bool) (reopened *bool, err error) {
	backup, err := readSettingsFile[chromeLanguageBackup](journal)
	if err != nil {
		return nil, err
	}
	if !enable && backup == nil {
		return nil, nil
	}
	if platform.closeForEdit != nil {
		reopen, err := platform.closeForEdit(ctx)
		if err != nil {
			return nil, err
		}
		if reopen != nil {
			defer func() {
				success := reopen() == nil
				reopened = &success
				if !success && err != nil {
					err = errors.Join(err, errors.New("无法重新打开 Chrome，请手动打开。"))
				}
			}()
		}
	}
	return nil, updateChromeLanguage(ctx, platform, journal, backup, enable)
}

func updateChromeLanguage(ctx context.Context, platform chromePlatform, journal string, backup *chromeLanguageBackup, enable bool) error {
	if !enable {
		if err := applyChromeLanguage(ctx, platform, *backup, false); err != nil {
			return err
		}
		return removeSettingsFile(journal)
	}
	if err := chromeReadyForEdit(ctx, platform); err != nil {
		return err
	}
	if backup == nil {
		files, err := recordChromeLanguage(platform)
		if err != nil {
			return err
		}
		backup = &chromeLanguageBackup{Files: files}
		if platform.readLocale != nil {
			backup.Locale, err = platform.readLocale(ctx)
			if err != nil {
				return err
			}
		}
		if err := writeSettingsFile(journal, backup); err != nil {
			return err
		}
	}
	if err := applyChromeLanguage(ctx, platform, *backup, true); err != nil {
		// Retain the journal if a profile appeared or Chrome restarted before rollback.
		if applyChromeLanguage(ctx, platform, *backup, false) == nil {
			_ = removeSettingsFile(journal)
		}
		return err
	}
	backup.Enabled = true
	return writeSettingsFile(journal, backup)
}

func (m *manager) chromeJournal() string { return filepath.Join(m.stateDir, "chrome-language.json") }

func (m *manager) chromeLanguageState() string {
	if m.stateDir == "" {
		return "off"
	}
	backup, err := readSettingsFile[chromeLanguageBackup](m.chromeJournal())
	if err != nil || (backup != nil && !backup.Enabled) {
		return "pending"
	}
	if backup != nil {
		return "on"
	}
	return "off"
}
