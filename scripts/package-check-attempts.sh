#!/bin/bash
# Run the deadline inside the container: timing out docker exec on the runner
# would leave the package manager running while the retry tries to take its lock.
set -euo pipefail

limit="$1"
shift
if timeout --kill-after=5s "$limit" "$@"; then
  exit 0
else
  status=$?
fi
from=""
# PACKAGE_CHECK_ROOT names another root, for tests/package-check-attempts.test.ts.
root="${PACKAGE_CHECK_ROOT:-}"
if [[ "$1" == zypper ]]; then
  # openSUSE's download hosts, download.opensuse.org and cdn.opensuse.org,
  # send each file on to a mirror they list for it, and a listed mirror can
  # answer 404 for a file the repository's own index names. They keep sending
  # a country to the same mirror for five minutes, so a retry through them
  # meets the same 404. So zypper's retry reads every openSUSE repository from
  # downloadcontent.opensuse.org, which serves the same files itself: in the
  # repositories' own files, and in the index of a local service, such as
  # Leap's openSUSE service, which rewrites its repositories' files from that
  # index on every zypper call.
  for file in "$root"/etc/zypp/repos.d/*.repo "$root"/usr/share/zypp/local/service/*/repo/*.xml; do
    [[ -f "$file" ]] || continue
    sed -E 's#(https?)://(download|cdn)\.opensuse\.org([/"])#\1://downloadcontent.opensuse.org\3#g' "$file" > "$file.origin"
    mv "$file.origin" "$file"
  done
  from=" from downloadcontent.opensuse.org"
elif [[ "$1" == pacman && ( "$status" == 124 || "$status" == 137 ) ]]; then
  # pacman catches only SIGINT and SIGHUP, so a pacman the limit ended left
  # its database lock behind, and the retry would answer "unable to lock
  # database" at once. timeout signalled the attempt's whole process group,
  # its download child included, so nothing of it still holds the lock.
  rm -f "$root/var/lib/pacman/db.lck"
  # A slow mirror is what runs a pacman call past the limit, and pacman moves
  # to the next mirror only when one fails. Arch Linux ARM's
  # mirror.archlinuxarm.org sends most requests from GitHub's hosted runners
  # to one mirror, which has served a few hundred kB/s while the others it
  # lists served 10 MB/s. So the retry, and every later pacman call in the
  # container, reads first from the listed mirror that downloads the extra
  # database fastest now; until a call runs past the limit, pacman reads the
  # mirrors the image ships, as a person's would. Redirects are not followed,
  # so a server that only forwards elsewhere, as mirror.archlinuxarm.org
  # does, is never picked.
  mirrorlist="$root/etc/pacman.d/mirrorlist"
  if [[ -f "$mirrorlist" ]]; then
    arch="$(uname -m)"
    fastest="" fastest_speed=0
    while read -r server; do
      url="${server//\$repo/extra}"
      url="${url//\$arch/$arch}"
      reading="$(curl -s -o /dev/null --max-time 4 -w '%{http_code} %{speed_download}' "$url/extra.db" || true)"
      speed="${reading#200 }"
      speed="${speed%%.*}"
      if [[ "$reading" == "200 "* && "$speed" =~ ^[0-9]+$ ]] && ((speed > fastest_speed)); then
        fastest="$server" fastest_speed="$speed"
      fi
    done < <(sed -n 's/^[[:space:]]*Server[[:space:]]*=[[:space:]]*//p' "$mirrorlist")
    if [[ -n "$fastest" ]]; then
      { echo "Server = $fastest"; cat "$mirrorlist"; } > "$mirrorlist.fastest"
      mv "$mirrorlist.fastest" "$mirrorlist"
      from=" from $fastest ($((fastest_speed / 1024)) KiB/s)"
    fi
  fi
elif [[ "$1" == dnf ]]; then
  # dnf moves to the next mirror its metalink lists only when a download
  # fails, and its own floor, minrate, fails one only below 1000 bytes a
  # second for its 30-second timeout. Alpha run 216's Fedora check read
  # mirror.fcix.net at 20-50 KiB/s while the other mirrors served several
  # MB/s, and ran past the limit on both attempts. So the retry, and only
  # the retry, as with pacman, fails a download below 256 KiB a second for
  # 30 seconds, and librepo takes it again from the next mirror. That floor
  # sits several times above such a mirror and far below a healthy one, so
  # a slow network still finishes rather than failing every mirror.
  set -- "$1" --setopt=minrate=262144 "${@:2}"
  from=" past mirrors slower than 256 KiB/s"
fi
name="$1"
if [[ "$1" == pacman && "${2:-}" != -S*y* ]]; then
  # Arch's repositories drop a package's file once a newer build replaces it,
  # so a pacman call reading databases synced minutes earlier can find every
  # mirror answering 404: alpha run 240's Arch ARM64 check synced with
  # llvm-libs 23.1.7-3 listed, makepkg ran while Arch Linux ARM moved to
  # 23.1.7-4, and pacman -U then failed on every mirror, as its retry did. So
  # a retry of a call that does not sync the databases itself first syncs and
  # upgrades the box, -Syu rather than -Sy so its installed packages match the
  # databases the call then reads, under the same limit. Its output goes to
  # stderr, leaving stdout to the call a caller reads.
  # shellcheck disable=SC2016 # the inner shell expands "$@"
  set -- bash -c 'pacman -Syu --noconfirm >&2 && exec "$@"' pacman-retry "$@"
  from+=" after pacman -Syu"
fi
printf 'package check: %s exited with status %s; retrying once%s (limit %s)\n' "$name" "$status" "$from" "$limit" >&2
exec timeout --kill-after=5s "$limit" "$@"
