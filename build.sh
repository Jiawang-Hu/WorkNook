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
StaticExit/macOS/prepare.sh

# Build a clean bundle, including when upgrading a test copy that contained CEF.
if [[ -d "$out" ]]; then mv "$out" "$(mktemp -d .build/prior-build.XXXXXX)/bundle"; fi
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources"
StaticExit/macOS/bundle.sh "$out/Contents/Resources"
vec=Vendor/sqlite-vec
clang -target "$swiftTarget" -O2 -DNDEBUG -DSQLITE_CORE -DSQLITE_VEC_STATIC -DSQLITE_VEC_OMIT_FS \
  -include stdio.h -c "$vec/sqlite-vec.c" -o .build/sqlite-vec.o
swiftc -target "$swiftTarget" -module-cache-path .build/modules -Xcc -DSQLITE_CORE \
  -import-objc-header "$vec/sqlite-vec.h" .build/sqlite-vec.o -lsqlite3 \
  Sources/*.swift KeyService/Protocol.swift NetworkService/NetworkProtocol.swift "${flags[@]}" -o "$out/Contents/MacOS/Nook"
cp "$vec/LICENSE-MIT" "$out/Contents/Resources/sqlite-vec-LICENSE"
cp Info.plist "$out/Contents/"
cp UI/* "$out/Contents/Resources/"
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
networkFlags=()
if [[ "$bundleID" == local.nook.test ]]; then networkFlags=(-D TESTING); fi
swiftc -target "$swiftTarget" -module-cache-path .build/modules -import-objc-header NetworkService/Controller.h -lcurl \
    KeyService/Protocol.swift NetworkService/*.swift .build/exit-source/{Helper,NetworkPolicy}.swift .build/NetworkAssets.swift "${networkFlags[@]}" -o "$networkHelper"
codesign --force --options runtime --sign "$identity" --identifier "$bundleID.network" --timestamp=none "$networkHelper"
codesign --verify --strict -R="identifier \"$bundleID.network\" and certificate leaf = H\"$identity\"" "$networkHelper"
# The standalone runtime is a separate executable. It never loads code from the host Python.
pythonRoot="$out/Contents/Resources/python"
codesign --force --options runtime --sign "$identity" --identifier "$bundleID.python" --timestamp=none "$pythonRoot/bin/python3.12"
codesign --verify --strict "$pythonRoot/bin/python3.12"
# Fail at build time if an interpreter update moved a required module out of the executable.
"$pythonRoot/bin/python3.12" -I -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import bridge' "$out/Contents/Resources"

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
