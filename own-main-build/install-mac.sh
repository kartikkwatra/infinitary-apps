#!/bin/bash
# Installs a build of our copy on this Mac (docs/our-copy.md, "Installing the Mac app"):
# checks the download, signs it with this Mac's own certificate, starts it once on a
# throwaway profile, then hands the swap to swap-mac.sh. The build's artifact carries it.
#
# Only what macOS ships is used: a Mac that installs has no Node and no developer tools, and
# calling a shim such as python3 or git there opens Apple's install window on screen. So this
# keeps its own certificate in bash, where scripts/local-codesign.mjs needs Node.
#
#   install-mac.sh <zip> <sha256 file> [--applications <dir>] [--foreground]
set -euo pipefail

APP_ID=com.getinfinitary.infinitary
NAME="Infinitary Patched Copy"
here=$(cd "$(dirname "$0")" && pwd)
applications=/Applications foreground= zip= sums=
fail() { echo "nothing was changed: $*" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case $1 in
    --applications) applications=$2; shift ;;
    --foreground) foreground=1 ;;
    *) if [ -z "$zip" ]; then zip=$1; else sums=$1; fi ;;
  esac
  shift
done
[ -n "$zip" ] && [ -n "$sums" ] || fail "usage: install-mac.sh <zip> <sha256 file>"
[ "$(uname)" = Darwin ] || fail "this installs on a Mac only"

# The build arrives in parts; the checksum is of them joined.
[ ! -f "$zip.part-aa" ] || cat "$zip".part-* > "$zip"

expected=$(awk -v file="$(basename "$zip")" '{ sub(/^\*/, "", $2) } $2 == file { print $1; exit }' "$sums")
[ -n "$expected" ] && [ "$(shasum -a 256 "$zip" | cut -d' ' -f1)" = "$expected" ] ||
  fail "$(basename "$zip") does not match its checksum"
echo "checksum matches"

# A cask upgrade would put the makers' build back over ours.
for brew in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  [ -x "$brew" ] || continue
  casks=$("$brew" list --cask | grep -E '^(infinitary|firstmate-3000)(@alpha)?$' || true)
  [ -z "$casks" ] || fail "Homebrew owns $casks and its upgrade would replace our copy.\
 Remove that cask first, without --zap (docs/mac-installation.md, \"Move from a Homebrew installation\")."
done

work=$HOME/Library/Caches/infinitary-patched
rm -rf "$work/staged"
mkdir -p "$work/staged"
ditto -x -k "$zip" "$work/staged"
app=$work/staged/Infinitary.app
[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = "$APP_ID" ] ||
  fail "$(basename "$zip") does not hold Infinitary.app"
# With no installation receipt the app's own updater never replaces this copy
# (docs/mac-installation.md, "Per-copy update ownership"); a build made on a runner has one.
xattr -d com.getinfinitary.installation "$app/Contents/Info.plist" 2>/dev/null || true
xattr -dr com.apple.quarantine "$app" 2>/dev/null || true

# This Mac's certificate. macOS ties Keychain and privacy permissions to it, so an
# incomplete folder stops the install instead of quietly making a new one.
dir=$HOME/.infinitary/patched-codesign
secret=$dir/secret certificate=$dir/certificate.pem bundle=$dir/identity.p12
keychain=$dir/infinitary-patched.keychain-db
mkdir -p "$dir"
chmod 700 "$dir"
if [ ! -f "$secret" ] || [ ! -f "$certificate" ] || [ ! -f "$bundle" ]; then
  [ ! -e "$certificate" ] && [ ! -e "$bundle" ] ||
    fail "the certificate in $dir is incomplete; move that folder away to make a new one"
  (
    umask 077
    /usr/bin/openssl rand -base64 32 > "$secret"
    printf '%s\n' '[req]' 'distinguished_name = dn' 'prompt = no' 'x509_extensions = v3' \
      '[dn]' "CN = $NAME" '[v3]' 'basicConstraints = critical,CA:false' \
      'keyUsage = critical,digitalSignature' 'extendedKeyUsage = critical,codeSigning' > "$dir/openssl.cnf"
    # 20 years: an expiry would end every permission given to it.
    /usr/bin/openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 7300 -config "$dir/openssl.cnf" \
      -keyout "$dir/key.pem" -out "$dir/certificate.new" 2>/dev/null
    /usr/bin/openssl pkcs12 -export -inkey "$dir/key.pem" -in "$dir/certificate.new" -name "$NAME" \
      -out "$bundle" -passout "file:$secret"
    mv "$dir/certificate.new" "$certificate"
    rm -f "$dir/key.pem" "$dir/openssl.cnf" "$keychain"
  )
  echo "made this Mac's signing certificate in $dir"
fi

# codesign finds an identity only through the user's keychain search list, so the keychain
# is on it while signing and off it after (docs/local-code-signing.md).
search_list() { security list-keychains -d user | sed 's/^ *"//; s/" *$//'; }
off_search_list() {
  local entry kept=()
  while IFS= read -r entry; do
    case $entry in */infinitary-patched.keychain-db | "") ;; *) kept+=("$entry") ;; esac
  done < <(search_list)
  # An empty list would take the login keychain off it.
  [ ${#kept[@]} -eq 0 ] || security list-keychains -d user -s "${kept[@]}"
}
# `security` takes the keychain's generated password only as an argument.
password=$(cat "$secret")
trap off_search_list EXIT
if [ ! -f "$keychain" ]; then
  security create-keychain -p "$password" "$keychain"
  security set-keychain-settings "$keychain"
fi
security unlock-keychain -p "$password" "$keychain"
if ! security find-identity "$keychain" | grep -qF "\"$NAME\""; then
  security import "$bundle" -k "$keychain" -f pkcs12 -P "$password" -T /usr/bin/codesign >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
fi
off_search_list
current=()
while IFS= read -r entry; do current+=("$entry"); done < <(search_list)
[ ${#current[@]} -gt 0 ] || fail "the keychain search list read back empty"
security list-keychains -d user -s "${current[@]}" "$keychain"

sign() {
  codesign --force --sign "$NAME" --keychain "$keychain" --timestamp=none \
    --entitlements "$here/entitlements.plist" "$1" 2>"$work/codesign.log" ||
    { cat "$work/codesign.log" >&2; fail "codesign refused ${1#"$work/staged/"}"; }
}
# Inside out: a bundle's signature seals what is in it.
while IFS= read -r -d '' program; do
  case $(file -b "$program") in *Mach-O*) sign "$program" ;; esac
done < <(find "$app/Contents" -type f \( -perm +111 -o -name '*.dylib' -o -name '*.node' \) -print0)
while IFS= read -r -d '' nested; do
  sign "$nested"
done < <(find "$app/Contents" -depth -type d \( -name '*.app' -o -name '*.framework' \) -print0)
sign "$app"
off_search_list
trap - EXIT

sha1=$(/usr/bin/openssl x509 -in "$certificate" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g' | tr A-F a-f)
requirement="identifier \"$APP_ID\" and certificate leaf = H\"$sha1\""
codesign --verify --strict -R "=$requirement" "$app" && codesign --verify --deep --strict "$app" ||
  fail "the signed build does not verify"
echo "signed: $requirement"

# A profile of its own and no Keychain, so a build that cannot start never replaces one that can.
profile=$(mktemp -d)
"$app/Contents/MacOS/Infinitary" "--user-data-dir=$profile" --remote-debugging-port=0 \
  --use-mock-keychain >/dev/null 2>&1 &
trial=$!
for _ in $(seq 1 60); do
  [ -f "$profile/DevToolsActivePort" ] || ! kill -0 "$trial" 2>/dev/null && break
  sleep 1
done
sleep 10
started=
[ -f "$profile/DevToolsActivePort" ] && kill -0 "$trial" 2>/dev/null && started=1
kill "$trial" 2>/dev/null || true
for _ in $(seq 1 30); do kill -0 "$trial" 2>/dev/null || break; sleep 1; done
kill -9 "$trial" 2>/dev/null || true
wait "$trial" 2>/dev/null || true
rm -rf "$profile" 2>/dev/null || true
[ -n "$started" ] || fail "the build did not start on a throwaway profile"
echo "the build starts by itself"

system=$applications/Infinitary.app own=$HOME/Applications/Infinitary.app
if [ -e "$system" ]; then target=$system
elif [ -e "$own" ]; then target=$own
elif [ -w "$applications" ]; then target=$system
else target=$own
fi
args=(--staged "$app" --target "$target" --requirement "$requirement"
  --keep "$HOME/Library/Application Support/infinitary-patched")
[ "$target" = "$system" ] && args+=(--fallback "$own")
for agent in "$HOME/Library/LaunchAgents/$APP_ID".*plist; do
  [ -f "$agent" ] || continue
  args+=(--agent "$agent")
  # A copy the background work keeps for itself is replaced too.
  program=$(plutil -extract ProgramArguments.0 raw -o - "$agent")
  case $program in
    */Infinitary.app/*)
      kept=${program%%.app/*}.app
      [ "$kept" = "$target" ] || args+=(--also "$kept")
      ;;
  esac
done
# The folder this runs from may be removed while the swap still runs.
cp "$here/swap-mac.sh" "$work/swap-mac.sh"
cd "$work"
if [ -n "$foreground" ]; then
  exec /bin/bash "$work/swap-mac.sh" "${args[@]}"
fi
log=$HOME/Library/Logs/infinitary-patched-install.log
# A session of its own: stopping the background work ends every other process of its run.
/usr/bin/perl -MPOSIX -e 'setsid(); exec @ARGV' /usr/bin/env -i "HOME=$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  /usr/bin/caffeinate -i /bin/bash "$work/swap-mac.sh" "${args[@]}" > "$log" 2>&1 < /dev/null &
echo "Infinitary closes and reopens now. The result is the last line of $log"
