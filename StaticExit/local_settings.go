package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func readSettingsFile[T any](path string) (*T, error) {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var saved T
	decoder := json.NewDecoder(io.LimitReader(file, 2<<20))
	if decoder.Decode(&saved) != nil || decoder.Decode(new(any)) != io.EOF {
		return nil, errors.New("本地设置备份无法读取，原文件已保留。")
	}
	return &saved, nil
}

func writeSettingsFile(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return replaceLocalFile(path, data, 0600)
}

func replaceLocalFile(path string, data []byte, mode os.FileMode) error {
	folder := filepath.Dir(path)
	if err := os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(folder, ".worknook-settings-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := file.Chmod(mode); err != nil {
		return err
	}
	if _, err := file.Write(data); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

func removeSettingsFile(path string) error {
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

type exitLocation struct {
	Stale    bool   `json:"stale,omitempty"`
	Country  string `json:"country,omitempty"`
	Region   string `json:"region,omitempty"`
	City     string `json:"city,omitempty"`
	Timezone string `json:"timezone,omitempty"`
}

func shortLocation(value string) string {
	if len(value) > 160 || strings.ContainsAny(value, "\r\n\x00") {
		return ""
	}
	return strings.TrimSpace(value)
}
