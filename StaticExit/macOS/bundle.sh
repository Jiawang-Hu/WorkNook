#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/../.."
res="$1"
sourceDir=.build/exit-source
vendor="$sourceDir/vendor"
runtime=.build/static-exit-python-3.12.13.tar.gz
checksum=2f18cdef4125ca1440dd1ba00ebcb267526efb532138c0860438f755ea4eebac
url=https://github.com/astral-sh/python-build-standalone/releases/download/20260728/cpython-3.12.13%2B20260728-aarch64-apple-darwin-install_only_stripped.tar.gz
verifyAsset() {
  [[ -f "$1" && "$(shasum -a 256 "$1" | cut -d' ' -f1)" == "$2" ]]
}
if ! verifyAsset "$runtime" "$checksum"; then
  tmp=$(mktemp .build/exit-python.XXXXXXXX)
  /usr/bin/curl --http1.1 -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 900 -o "$tmp" "$url"
  verifyAsset "$tmp" "$checksum" || { echo "Python 运行时校验失败。" >&2; exit 1; }
  mv "$tmp" "$runtime"
fi
py="$res/python"
mkdir -p "$py" "$res/geodata" "$res/pylib"
tar -xzf "$runtime" --strip-components 1 -C "$py" \
    --exclude='*/__pycache__' --exclude='*/test' --exclude='*/idlelib' --exclude='*/tkinter' \
    --exclude='*/turtledemo' --exclude='*/ensurepip' --exclude='*/lib2to3' --exclude='*/pydoc_data' \
    --exclude='*/site-packages/*' --exclude='*/config-3.12-darwin' --exclude='*/lib-dynload/*.so' \
    python/bin/python3.12 python/lib/python3.12
lipo -archs "$py/bin/python3.12" | grep -qw arm64
cp "$sourceDir/backend.py" StaticExit/macOS/{bridge,settings}.py "$res/"
cp -R "$vendor/pylib/yaml" "$res/pylib/"
cp "$vendor/geodata/"{geosite.dat,Country.mmdb} "$res/geodata/"
gzip -dc "$vendor/mihomo.gz" > "$res/mihomo"
chmod 755 "$res/mihomo"
{
  echo 'let networkAssets = ['
  for file in mihomo geodata/geosite.dat geodata/Country.mmdb; do
    hash=$(awk -F'"' -v asset="$file" '$2 == asset {print $4}' "$vendor/manifest.json")
    verifyAsset "$res/$file" "$hash" || { echo "内核或分流数据校验失败。" >&2; exit 1; }
    echo "  \"$file\":\"$hash\","
  done
  echo ']'
} > .build/NetworkAssets.swift
notices="$res/ThirdPartyLicenses"
mkdir -p "$notices"/{Mihomo,Python,PyYAML}
cp "$vendor/LICENSE-mihomo" "$notices/Mihomo/LICENSE"
cp "$vendor/manifest.json" "$notices/Mihomo/manifest.json"
cp "$vendor/pylib/LICENSE-pyyaml" "$notices/PyYAML/LICENSE"
cp "$py/lib/python3.12/LICENSE.txt" "$notices/Python/LICENSE"
echo "$url" > "$notices/Python/SOURCE.txt"
echo "https://github.com/zhilideng/static-exit-manager/tree/$(awk -F= '/^revision=/{print $2}' StaticExit/macOS/prepare.sh)" > "$notices/StaticExitManager.txt"
"$py/bin/python3.12" -I -B -c 'import ssl, hashlib, json, concurrent.futures, plistlib'
