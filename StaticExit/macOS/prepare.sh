#!/bin/zsh
# The upstream checkout and all generated files stay outside the source tree.
set -euo pipefail
cd "${0:A:h}/../.."
revision=16a61e77b8ecf0d8e28893ad2c74f91bd96654cb
url=https://github.com/zhilideng/static-exit-manager.git
repo=.build/upstream/static-exit-manager
mkdir -p .build/upstream
if [[ ! -d "$repo" ]]; then git init -q "$repo"; fi
if ! git -C "$repo" cat-file -e "$revision^{commit}" 2>/dev/null; then
  git -C "$repo" -c http.version=HTTP/1.1 fetch --depth=1 "$url" "$revision"
fi
# Export only the pinned tree, ignoring edits to the cache's working copy.
stage=$(mktemp -d .build/exit-source.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
git -C "$repo" archive "$revision" backend.py Helper.swift NetworkPolicy.swift vendor \
    test_backend.py test_validation_cache.py test_connection_parallel.py test_exit_location.py test_policy.swift | tar -xf - -C "$stage"
git apply --directory="$stage" StaticExit/macOS/*.patch
mkdir -p .build/exit-source
rsync -a --delete "$stage/" .build/exit-source/
