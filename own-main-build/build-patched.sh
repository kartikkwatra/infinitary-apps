#!/usr/bin/env bash
# Build an Arch package of the tip of a branch of this repository, with no
# replay: nothing is cherry-picked, so the branch must already carry every change.
# Until main holds the desktop changes, PATCHED_REF must name the working branch
# that does; the default, main, builds the makers' release without them.
#
#   PATCHED_REF=my-branch ./own-main-build/build-patched.sh v0.8.21 1
#   ./own-main-build/build-patched.sh v0.8.21 1   # once main holds the changes
#
# The first argument is the upstream stable tag the branch contains, and the
# second is which build of that release this is: 1 for the first, one more for
# each later one, and 1 again on the next release. v0.8.21 and 1 make 0.8.21.1.
# The branch (PATCHED_REF, default main) must contain that tag.
# The package is written to $PATCHED_OUT (default: the cache folder's packages),
# as infinitary-bin-<version>.<build>-1-x86_64.pkg.tar.zst. pacman sorts it above
# its release, above every earlier build and below the next release.
# The app inside keeps the three-number version, which its update check compares,
# and carries the build number as a stamp that Settings shows.
# It installs nothing and runs no sudo.
set -euo pipefail

USAGE="usage: build-patched.sh <upstream stable tag, e.g. v0.8.21> <build number, e.g. 1>"
TAG=${1:?$USAGE}
BUILD=${2:?$USAGE}
REPO=${PATCHED_REPO:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}
OUT=${PATCHED_OUT:-$HOME/.cache/infinitary-patched/packages}
CACHE=${PATCHED_CACHE:-$HOME/.cache/infinitary-patched}
REF=${PATCHED_REF:-main}
NODE_MAJOR=24

case $TAG in
  v[0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "Not a release tag: $TAG" >&2; exit 1 ;;
esac
VER=${TAG#v}
case $VER in
  *-*) echo "Alpha tags are not supported here: $TAG" >&2; exit 1 ;;
esac
[[ $BUILD =~ ^[1-9][0-9]*$ ]] || { echo "Not a build number: $BUILD" >&2; exit 1; }
PKGVER=$VER.$BUILD

git -C "$REPO" fetch --quiet origin --tags
git -C "$REPO" rev-parse --verify --quiet "$TAG^{commit}" >/dev/null \
  || { echo "No tag $TAG in $REPO" >&2; exit 1; }
git -C "$REPO" rev-parse --verify --quiet "$REF^{commit}" >/dev/null \
  || { echo "No branch $REF in $REPO" >&2; exit 1; }
git -C "$REPO" merge-base --is-ancestor "$TAG" "$REF" \
  || { echo "Branch $REF does not contain $TAG" >&2; exit 1; }

SHA=$(git -C "$REPO" rev-parse "$REF^{commit}")
N=$(git -C "$REPO" rev-list --count "$TAG..$SHA")
echo "Building $REF at ${SHA:0:10} ($N commits past $TAG)"
echo "Package version: $PKGVER-1"

WT="$CACHE/src-$VER"
mkdir -p "$CACHE"
if [ -e "$WT" ]; then
  git -C "$REPO" worktree remove --force "$WT"
fi
git -C "$REPO" worktree add --quiet --detach "$WT" "$SHA"

# The project needs Node 24 (package.json engines); fetch the newest 24.x.
NODE_DIR=$(ls -d "$CACHE"/node-v${NODE_MAJOR}.*-linux-x64 2>/dev/null | sort -V | tail -1 || true)
if [ -z "$NODE_DIR" ]; then
  base=https://nodejs.org/dist/latest-v${NODE_MAJOR}.x
  name=$(curl -fsSL "$base/SHASUMS256.txt" | awk '/node-v[0-9.]+-linux-x64\.tar\.xz$/ {print $2; exit}')
  curl -fsSL -o "$CACHE/$name" "$base/$name"
  (cd "$CACHE" && curl -fsSL "$base/SHASUMS256.txt" | grep " $name\$" | sha256sum -c -)
  tar -xJf "$CACHE/$name" -C "$CACHE"
  NODE_DIR="$CACHE/${name%.tar.xz}"
fi
export PATH="$NODE_DIR/bin:$PATH"
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) process.exit(1)'

export INFINITARY_RELEASE_VERSION=$VER GOPATH="$CACHE/go" GOCACHE="$CACHE/gocache" GOFLAGS=-modcacherw CSC_IDENTITY_AUTO_DISCOVERY=false
cd "$WT"
pnpm install --frozen-lockfile
node scripts/build-tailscale.ts --target=linux-x64
pnpm build

# electron-builder's bundled fpm (a Ruby program) needs libcrypt.so.1, which
# Arch no longer ships by default. Its library comes from the Arch core
# package libxcrypt-compat, checked against Arch's keyring, and is put on the
# library path for the electron-builder call only; nothing is installed.
LIBCRYPT_DIR="$CACHE/libcrypt-compat/usr/lib"
if ! ldconfig -p 2>/dev/null | grep -q 'libcrypt\.so\.1 '; then
  if [ ! -e "$LIBCRYPT_DIR/libcrypt.so.1.1.0" ]; then
    LC_PKG=libxcrypt-compat-4.5.2-1-x86_64.pkg.tar.zst
    mkdir -p "$CACHE/libcrypt-compat" "$CACHE/gnupg"
    chmod 700 "$CACHE/gnupg"
    curl -fsSL -o "$CACHE/libcrypt-compat/$LC_PKG" "https://geo.mirror.pkgbuild.com/core/os/x86_64/$LC_PKG"
    curl -fsSL -o "$CACHE/libcrypt-compat/$LC_PKG.sig" "https://geo.mirror.pkgbuild.com/core/os/x86_64/$LC_PKG.sig"
    GNUPGHOME="$CACHE/gnupg" gpg --batch --import /usr/share/pacman/keyrings/archlinux.gpg >/dev/null 2>&1
    GNUPGHOME="$CACHE/gnupg" gpg --batch --verify "$CACHE/libcrypt-compat/$LC_PKG.sig" "$CACHE/libcrypt-compat/$LC_PKG" 2>&1 | grep -q 'Good signature' \
      || { echo "libxcrypt-compat signature did not verify" >&2; exit 1; }
    (cd "$CACHE/libcrypt-compat" && bsdtar -xf "$LC_PKG" usr/lib/libcrypt.so.1.1.0)
  fi
  export LD_LIBRARY_PATH="$LIBCRYPT_DIR"
  (cd "$LIBCRYPT_DIR" && ln -sf libcrypt.so.1.1.0 libcrypt.so.1)
fi

DIST="$CACHE/dist-$VER"
rm -rf "$DIST"
pnpm exec electron-builder --linux deb --x64 --config electron-builder.linux.yml --publish never \
  -c.extraMetadata.version="$VER" -c.extraMetadata.infinitaryPatchedBuild="$BUILD" \
  -c.directories.output="$DIST"
DEB=$(ls "$DIST"/*.deb)

RECIPES="$CACHE/recipes-$VER"
rm -rf "$RECIPES"
node scripts/linux-recipes.ts render --version "$VER" --deb "$DEB" --out "$RECIPES"
sed -i "s/^pkgver=$VER\$/pkgver=$PKGVER/" "$RECIPES/aur/PKGBUILD"
grep -qx "pkgver=$PKGVER" "$RECIPES/aur/PKGBUILD" || { echo "pkgver was not set" >&2; exit 1; }
cp "$DEB" "$RECIPES/aur/"
(cd "$RECIPES/aur" && makepkg -f --nodeps)

PKG=$(ls "$RECIPES"/aur/infinitary-bin-*.pkg.tar.zst)
mkdir -p "$OUT"
cp "$PKG" "$OUT/"
echo "Built: $OUT/$(basename "$PKG")"
bsdtar -xOf "$OUT/$(basename "$PKG")" .PKGINFO | grep -E '^pkg(ver|rel) = '

git -C "$REPO" worktree remove --force "$WT"
rm -rf "$DIST"
