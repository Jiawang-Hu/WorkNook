#!/bin/zsh
set -eu
cd "${0:A:h}"
MACOSX_DEPLOYMENT_TARGET="$(plutil -extract LSMinimumSystemVersion raw Info.plist)"
export MACOSX_DEPLOYMENT_TARGET
swiftTarget="arm64-apple-macos${MACOSX_DEPLOYMENT_TARGET}"
mkdir -p .build
# Pin the public certificate fingerprint. Never generate a replacement identity
# or fall back to ad-hoc signing during an update.
identity=$(awk -F'"' '/static let certificate =/ {print $2}' KeyService/Protocol.swift)
[[ "$identity" =~ '^[A-F0-9]{40}$' ]] || exit 1
bundleID=local.nook.workspace
flags=()
app="$(plutil -extract CFBundleName raw Info.plist).app"
out=".build/Release/$app"
priorApp="$app"
if [[ ! -d "$app" && -d Nook.app ]]; then priorApp=Nook.app; fi
case "${1:-}" in
  "") ;;
  test|test-update)
    flags=(-D TESTING Tests/Smoke.swift)
    bundleID=local.nook.test
    out=".build/NookTest.app"
    if [[ "$1" == test-update ]]; then out=".build/NookUpdateTest.app"; fi
    ;;
  *) echo "Usage: ./build.sh [test|test-update]" >&2; exit 2 ;;
esac
goTool="${WORKNOOK_GO:-go}"
if ! command -v "$goTool" >/dev/null; then
  echo "构建静态出口组件需要 Go 1.24 或更新版本。" >&2
  exit 1
fi
goTool=$(command -v "$goTool")
goTool="${goTool:A}"
coreTool="$PWD/.build/WorkNookStaticExit"
(cd StaticExit && CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 "$goTool" build -trimpath -o "$coreTool" .)
goRoot=$(cd StaticExit && "$goTool" env GOROOT)
yamlModule=$(cd StaticExit && "$goTool" list -m -f '{{.Dir}}' go.yaml.in/yaml/v3)

# Keep the bundled executable byte-for-byte identical to the core approved for TUN.
mihomoVersion=$(awk -F'"' '/^const tunVersion = / {print $2}' StaticExit/tun_config.go)
mihomoHash=$(awk -F'"' '$2 == "darwin/arm64" {print $4}' StaticExit/tun_worker.go)
[[ "$mihomoVersion" =~ '^v[0-9]+\.[0-9]+\.[0-9]+$' && "$mihomoHash" =~ '^[0-9a-f]{64}$' ]] || exit 1
mihomoSource="https://github.com/MetaCubeX/mihomo/tree/$mihomoVersion"
mihomoCache=".build/mihomo/$mihomoVersion"
mkdir -p "$mihomoCache"
fetchMihomoAsset() {
  local url="$1" destination="$2" digest="$3" temporary
  if [[ -f "$destination" && "$(shasum -a 256 "$destination" | cut -d' ' -f1)" == "$digest" ]]; then return; fi
  temporary=$(mktemp "$mihomoCache/download.XXXXXX")
  if ! /usr/bin/curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --retry 2 --connect-timeout 15 --max-time 180 --output "$temporary" "$url" || \
      [[ "$(shasum -a 256 "$temporary" | cut -d' ' -f1)" != "$digest" ]]; then
    rm -f "$temporary"
    echo "无法获取或校验随包分发的 Mihomo 文件（$destination）。" >&2
    return 1
  fi
  mv -f "$temporary" "$destination"
}
fetchMihomoAsset "https://github.com/MetaCubeX/mihomo/releases/download/$mihomoVersion/mihomo-darwin-arm64-$mihomoVersion.gz" \
  "$mihomoCache/mihomo.gz" 82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7
fetchMihomoAsset "https://raw.githubusercontent.com/MetaCubeX/mihomo/$mihomoVersion/LICENSE" \
  "$mihomoCache/LICENSE" 3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986

geoSource="https://raw.githubusercontent.com/zhilideng/static-exit-manager/16a61e77b8ecf0d8e28893ad2c74f91bd96654cb/vendor/geodata"
for asset in geosite.dat Country.mmdb; do
  digest=$(awk -F'"' -v asset="$asset" '$2 == asset {print $4}' StaticExit/geodata.go)
  [[ "$digest" =~ '^[0-9a-f]{64}$' ]] || exit 1
  fetchMihomoAsset "$geoSource/$asset" "$mihomoCache/$asset" "$digest"
done

# Build a clean bundle, including when upgrading a test copy that contained CEF.
if [[ -d "$out" ]]; then mv "$out" "$(mktemp -d .build/prior-build.XXXXXX)/bundle"; fi
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources"
cp "$coreTool" "$out/Contents/MacOS/WorkNookStaticExit"
swiftc -target "$swiftTarget" -module-cache-path .build/modules Sources/*.swift KeyService/Protocol.swift NetworkService/NetworkProtocol.swift "${flags[@]}" -o "$out/Contents/MacOS/Nook"
cp Info.plist "$out/Contents/"
cp UI/* "$out/Contents/Resources/"
notices="$out/Contents/Resources/ThirdPartyLicenses"
mkdir -p "$notices/Go" "$notices/YAML" "$notices/Mihomo"
cp "$goRoot/LICENSE" "$goRoot/PATENTS" "$notices/Go/"
cp "$yamlModule/LICENSE" "$yamlModule/NOTICE" "$notices/YAML/"
cp "$mihomoCache/LICENSE" "$notices/Mihomo/LICENSE"
printf 'Mihomo %s\nSource code: %s\n' "$mihomoVersion" "$mihomoSource" > "$notices/Mihomo/SOURCE.txt"
mihomoCore="$out/Contents/Resources/mihomo"
/usr/bin/gzip -dc "$mihomoCache/mihomo.gz" > "$mihomoCore"
if [[ "$(shasum -a 256 "$mihomoCore" | cut -d' ' -f1)" != "$mihomoHash" ]]; then
  echo "随包 Mihomo 与系统级 TUN 的内核校验值不一致。" >&2
  exit 1
fi
chmod 755 "$mihomoCore"
mkdir -p "$out/Contents/Resources/geodata"
cp "$mihomoCache/geosite.dat" "$mihomoCache/Country.mmdb" "$out/Contents/Resources/geodata/"
printf 'Geodata source: %s\n' "$geoSource" >> "$notices/Mihomo/SOURCE.txt"
if [[ "$bundleID" == local.nook.test ]]; then
  cp Tests/test.js "$out/Contents/Resources/"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $bundleID" "$out/Contents/Info.plist"
  if [[ "$1" == test-update ]]; then
    /usr/libexec/PlistBuddy -c "Set :CFBundleVersion 99999" "$out/Contents/Info.plist"
  fi
fi
swift -module-cache-path .build/modules Icon.swift
cp .build/Nook.icns "$out/Contents/Resources/Nook.icns"
signNookComponent() {
  local component="$1" identifier="$2"
  if ! /usr/bin/codesign --force --options runtime --sign "$identity" --timestamp=none "$component"; then
    echo "签名失败。请检查登录钥匙串中的 Nook Local Code Signing 证书和私钥。已保留原应用。" >&2
    exit 1
  fi
  /usr/bin/codesign --verify --strict -R="identifier \"$identifier\" and certificate leaf = H\"$identity\"" "$component"
}
networkHelper="$out/Contents/MacOS/WorkNookNetwork"
{
  echo 'let networkAssets = ['
  echo "  \"mihomo\":\"$mihomoHash\","
  for asset in geosite.dat Country.mmdb; do
    digest=$(awk -F'"' -v asset="$asset" '$2 == asset {print $4}' StaticExit/geodata.go)
    echo "  \"geodata/$asset\":\"$digest\","
  done
  echo ']'
} > .build/NetworkAssets.swift
networkFlags=()
if [[ "$bundleID" == local.nook.test ]]; then networkFlags=(-D TESTING); fi
swiftc -target "$swiftTarget" -module-cache-path .build/modules KeyService/Protocol.swift NetworkService/*.swift .build/NetworkAssets.swift "${networkFlags[@]}" -o "$networkHelper"
codesign --force --options runtime --sign "$identity" --identifier "$bundleID.network" --timestamp=none "$networkHelper"
codesign --verify --strict -R="identifier \"$bundleID.network\" and certificate leaf = H\"$identity\"" "$networkHelper"
signNookComponent "$out/Contents/MacOS/WorkNookStaticExit" WorkNookStaticExit

# Reuse the same signed executable across releases. A self-signed application's
# login keychain partition can depend on its code hash even with a stable DR.
serviceID="$bundleID.keys"
serviceRoot="$out/Contents/XPCServices"
service="$serviceRoot/NookKeys.xpc"
cache=".build/keys/$serviceID"
digest=$(shasum -a 256 KeyService/*.swift KeyService/Info.plist | shasum -a 256 | cut -d' ' -f1)
candidate="$priorApp/Contents/XPCServices/NookKeys.xpc"
if [[ "$bundleID" == local.nook.test ]]; then candidate="$cache/NookKeys.xpc"; fi
mkdir -p "$serviceRoot"
if [[ -d "$candidate" ]] && /usr/bin/codesign --verify --strict -R="identifier \"$serviceID\" and certificate leaf = H\"$identity\"" "$candidate" && \
    [[ "$(plutil -extract NookSourceDigest raw "$candidate/Contents/Info.plist")" == "$digest" ]] && \
    [[ "$(vtool -arch arm64 -show-build "$candidate/Contents/MacOS/NookKeys" 2>/dev/null | awk '$1 == "minos" {print $2}')" == "$MACOSX_DEPLOYMENT_TARGET" ]]; then
  ditto "$candidate" "$service"
else
  mkdir -p "$service/Contents/MacOS"
  serviceFlags=()
  if [[ "$bundleID" == local.nook.test ]]; then serviceFlags=(-D TESTING); fi
  swiftc -target "$swiftTarget" -module-cache-path .build/modules KeyService/*.swift "${serviceFlags[@]}" -o "$service/Contents/MacOS/NookKeys"
  cp KeyService/Info.plist "$service/Contents/"
  plutil -replace CFBundleIdentifier -string "$serviceID" "$service/Contents/Info.plist"
  plutil -insert NookSourceDigest -string "$digest" "$service/Contents/Info.plist"
  signNookComponent "$service" "$serviceID"
  if [[ "$bundleID" == local.nook.test ]]; then
    mkdir -p "$cache"
    ditto "$service" "$cache/NookKeys.xpc"
  fi
fi
signNookComponent "$out" "$bundleID"
codesign --verify --deep --strict "$out"
if [[ "$bundleID" == local.nook.workspace ]]; then
  # Swap the signed bundle as a unit so an open window can finish using the old version.
  if [[ -d "$app" ]]; then
    backup=$(mktemp -d .build/previous.XXXXXX)
    swift -module-cache-path .build/modules -e 'import Darwin
      if renamex_np(CommandLine.arguments[1], CommandLine.arguments[2], UInt32(RENAME_SWAP)) != 0 {
        perror(CommandLine.arguments[2]); exit(1)
      }' "$out" "$app"
    mv "$out" "$backup/bundle"
  elif [[ -d "$priorApp" ]]; then
    backup=$(mktemp -d .build/previous.XXXXXX)
    mv "$out" "$app"
    mv "$priorApp" "$backup/bundle"
  else
    mv "$out" "$app"
  fi
fi
