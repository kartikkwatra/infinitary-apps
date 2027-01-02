#!/bin/bash
# Builds our copy's Mac app on the Mac that runs it, from the commit this checkout holds, and
# installs it (docs/our-copy.md, "Building and installing the Mac app").
# Node and Go are fetched into a cache of its own; of developer tools it needs Apple's Command
# Line Tools alone. macOS's own /bin/bash is 3.2, so nothing newer is used here.
#
#   build-mac.sh <build number> [install-mac.sh options]
set -euo pipefail

fail() { echo "nothing was changed: $*" >&2; exit 1; }
number=${1:-}
case $number in '' | 0* | *[!0-9]*) fail "usage: build-mac.sh <build number, 1 or more>" ;; esac
shift
[ "$(uname)" = Darwin ] || fail "this builds on a Mac only"
# Asked of xcode-select, because without the tools git and clang only open Apple's install window.
/usr/bin/xcode-select -p >/dev/null 2>&1 ||
  fail "Apple's Command Line Tools are missing; xcode-select --install offers them"

repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
version=$(sed -n 's/^  STABLE_VERSION: //p' .github/workflows/android-patched-release.yml)
[ -n "$version" ] || fail "no STABLE_VERSION in android-patched-release.yml"
echo "building $version.$number from $(git rev-parse --short HEAD)"
# The person's own work comes first while they use the Mac.
renice -n 10 -p $$ >/dev/null

cache=$HOME/Library/Caches/infinitary-patched
tools=$cache/tools
mkdir -p "$tools/bin"
case $(uname -m) in arm64) node_arch=arm64 go_arch=arm64 ;; *) node_arch=x64 go_arch=amd64 ;; esac

fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
checked() { # file, sha256
  [ -n "$2" ] && [ "$(shasum -a 256 "$1" | cut -d' ' -f1)" = "$2" ] ||
    fail "$(basename "$1") does not match its checksum"
}

# A tool is moved into place only once it is checked and unpacked whole.
node_base=https://nodejs.org/dist/latest-v24.x
fetch "$node_base/SHASUMS256.txt" "$tools/node.sums"
node_name=$(awk -v end="-darwin-$node_arch.tar.gz" 'index($2, end) { print $2; exit }' "$tools/node.sums")
node_dir=$tools/${node_name%.tar.gz}
if [ ! -d "$node_dir" ]; then
  fetch "$node_base/$node_name" "$tools/$node_name"
  checked "$tools/$node_name" "$(awk -v name="$node_name" '$2 == name { print $1 }' "$tools/node.sums")"
  tar -xzf "$tools/$node_name" -C "$tools"
  rm "$tools/$node_name"
fi

go_name=$(sed -n 's/^go \(.*\)$/go\1/p' tailscale-helper/go.mod).darwin-$go_arch
if [ ! -d "$tools/$go_name" ]; then
  fetch "https://dl.google.com/go/$go_name.tar.gz" "$tools/$go_name.tar.gz"
  fetch "https://dl.google.com/go/$go_name.tar.gz.sha256" "$tools/$go_name.sha256"
  checked "$tools/$go_name.tar.gz" "$(cat "$tools/$go_name.sha256")"
  rm -rf "$tools/unpacking"
  mkdir "$tools/unpacking"
  tar -xzf "$tools/$go_name.tar.gz" -C "$tools/unpacking"
  mv "$tools/unpacking/go" "$tools/$go_name"
  rm -rf "$tools/unpacking" "$tools/$go_name.tar.gz"
fi

export PATH="$tools/bin:$node_dir/bin:$tools/$go_name/bin:$PATH"
export COREPACK_HOME="$tools/corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export GOTOOLCHAIN=local GOPATH="$tools/gopath" GOCACHE="$tools/gocache" GOFLAGS=-modcacherw
export INFINITARY_RELEASE_VERSION=$version CSC_IDENTITY_AUTO_DISCOVERY=false
corepack enable --install-directory "$tools/bin"

# Where this runs for a crew, each heavy step takes its place in the app's line. pnpm build
# takes its own.
heavy() { # MiB, command
  local memory=$1
  shift
  if command -v infinitary-load-axi >/dev/null; then
    infinitary-load-axi run --processors 4 --memory-mib "$memory" -- "$@"
  else
    "$@"
  fi
}

heavy 4096 pnpm install --frozen-lockfile
pnpm build
heavy 4096 node scripts/build-tailscale.ts
rm -rf dist/mac-universal
heavy 6144 pnpm exec electron-builder --mac dir --universal --publish never \
  -c.mac.sign=./own-main-build/sign-adhoc.mjs -c.mac.identity=- \
  -c.mac.hardenedRuntime=false -c.mac.notarize=false \
  -c.extraMetadata.version="$version" -c.extraMetadata.infinitaryPatchedBuild="$number" \
  -c.mac.bundleShortVersion="$version" -c.mac.bundleVersion="$version"
scripts/verify-app.sh dist/mac-universal/Infinitary.app

out=$cache/build
zip=Infinitary-$version.$number-mac.zip
rm -rf "$out"
mkdir -p "$out"
ditto -c -k --sequesterRsrc --keepParent dist/mac-universal/Infinitary.app "$out/$zip"
(cd "$out" && shasum -a 256 "$zip" > "$zip.sha256")
cp own-main-build/install-mac.sh own-main-build/swap-mac.sh packaging/entitlements.plist "$out/"
rm -rf dist/mac-universal
exec /bin/bash "$out/install-mac.sh" "$out/$zip" "$out/$zip.sha256" "$@"
