package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
)

var geoHashes = map[string]string{
	"geosite.dat":  "b697cf0728afa1757297d528a83b5c2270ec06652cee5b788353bc246d6b2cd3",
	"Country.mmdb": "ad2a3b90848bccd2065545e295de53b324931f710e0077a1a0fae2b89fddc5e5",
}

// The elevated worker only uses verified bytes, including when copying from a user installation.
func prepareGeoData(core, dir string) error {
	folder := filepath.Join(filepath.Dir(core), "geodata")
	if _, err := os.Stat(folder); errors.Is(err, os.ErrNotExist) {
		// A separately installed core can still populate its own cache.
		return nil
	}
	for name, expected := range geoHashes {
		source := filepath.Join(folder, name)
		if err := copyGeoAsset(source, filepath.Join(dir, name), expected); err != nil {
			return errors.New("国内分流数据无法读取或校验失败，请检查内置规则文件。")
		}
	}
	return nil
}

func copyGeoAsset(source, target, expected string) error {
	info, err := os.Lstat(source)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 32<<20 {
		return errors.New("invalid geo asset")
	}
	file, err := os.Open(source)
	if err != nil {
		return err
	}
	defer file.Close()
	content, err := io.ReadAll(io.LimitReader(file, 32<<20))
	if err != nil {
		return err
	}
	digest := sha256.Sum256(content)
	if hex.EncodeToString(digest[:]) != expected {
		return errors.New("unexpected geo asset")
	}
	return replaceLocalFile(target, content, 0600)
}
