#!/bin/zsh
# Run after ./build.sh test. Uses only fixtures, never the installed daemon.
set -euo pipefail
# The upstream cancellation tests spawn Python children without -B.
export PYTHONDONTWRITEBYTECODE=1
cd "${0:A:h}/.."
res="$PWD/.build/NookTest.app/Contents/Resources"
python="$res/python/bin/python3.12"
[[ -x "$python" && -f "$res/bridge.py" ]] || { echo "请先运行 ./build.sh test"; exit 1; }
cmp "$res/bridge.py" StaticExit/macOS/bridge.py
cmp "$res/settings.py" StaticExit/macOS/settings.py
cmp "$res/backend.py" .build/exit-source/backend.py
mkdir -p .build/exit-policy
cp .build/exit-source/test_policy.swift .build/exit-policy/main.swift
swiftc -module-cache-path .build/modules KeyService/Protocol.swift NetworkService/NetworkProtocol.swift \
    .build/exit-source/NetworkPolicy.swift .build/exit-policy/main.swift -o .build/exit-policy/check
.build/exit-policy/check
swiftc -module-cache-path .build/modules -import-objc-header NetworkService/Controller.h -lcurl \
    KeyService/Protocol.swift NetworkService/{NetworkProtocol,Controller,Connection}.swift \
    .build/exit-source/{Helper,NetworkPolicy}.swift Tests/StaticExitController.swift -o .build/exit-policy/controller
.build/exit-policy/controller --standby "$res"
(cd .build/exit-source && "$python" -B -E -s -m unittest -q)
"$python" -I -B Tests/static_exit_macos.py "$res"
if [[ "${NOOK_EXIT_HANDSHAKE:-0}" == 1 ]]; then
    "$python" -I -B Tests/static_exit_handshake.py "$res"
fi
codesign --verify --deep --strict .build/NookTest.app
