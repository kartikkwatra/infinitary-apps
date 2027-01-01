#!/usr/bin/env bash
# Installs a built infinitary-bin package into this user's home folder, with no
# root (docs/our-copy.md, "Installing the desktop package").
#
#   ./own-main-build/install-patched.sh <infinitary-bin-....pkg.tar.zst>
#
# It checks and unpacks the package here, changes nothing that runs, then hands
# the rest to a user unit of its own, because stopping Infinitary ends the
# shell that started this. That unit stops Infinitary in its orderly way, even
# while tasks work, swaps the copy and puts the old one and its database back
# when the new one does not stay up.
#
# The INFINITARY_INSTALL_* variables exist for tests and for a rehearsal on a
# throwaway profile; a real install sets none of them.
set -euo pipefail

ROOT=$HOME/.local/share/infinitary-app
APP=$ROOT/app
NEW=$ROOT/app.new
PREV=$ROOT/app.prev
PACKAGED=$ROOT/package
KEPT=$ROOT/rollback
DATA_BEFORE=$ROOT/data-before
DATA=${XDG_CONFIG_HOME:-$HOME/.config}/infinitary
MENU=$HOME/.local/share/applications/infinitary.desktop
BIN=$HOME/.local/bin
LOG=$ROOT/install.log
RESULT=$ROOT/install-result
SYSTEM=${INFINITARY_INSTALL_SYSTEM_ROOT:-}
INSTALL_UNIT=${INFINITARY_INSTALL_UNIT:-infinitary-install}
# Seconds before the stop, so a task that ran this can end its command and say
# so before its own shell is stopped.
DELAY=${INFINITARY_INSTALL_DELAY:-60}
POLL=${INFINITARY_INSTALL_POLL:-10}
START_WAIT=${INFINITARY_INSTALL_START_WAIT:-180}
STABLE=${INFINITARY_INSTALL_STABLE:-60}
say() { echo "$(date '+%F %T') $*"; }
die() { say "$*" >&2; exit 1; }
needs_root() { die "Nothing was changed. This install needs the administrator password: $*"; }

# A polkit policy without the words its prompt shows. The app asks polkit by the
# action's id, and what polkit answers rests on the rest of the file.
unworded() {
  sed -E '/^[[:space:]]*<(description|message)( [^<>]*)?>[^<>]*<\/(description|message)>[[:space:]]*$/d' "$1"
}

unit_property() { systemctl --user show "$SERVICE" -p "$1" --value; }

find_service() {
  local name
  for name in ${INFINITARY_INSTALL_SERVICE:-com.getinfinitary.infinitary.run.service com.getinfinitary.infinitary.work.service}; do
    if systemctl --user --quiet is-active "$name"; then
      SERVICE=$name
      return
    fi
  done
  die "Infinitary's background service is not running here; nothing was changed."
}

read_unit() {
  UNIT_FILE=$(unit_property FragmentPath)
  [[ -f $UNIT_FILE ]] || die "Cannot find the file of $SERVICE; nothing was changed."
  if grep -q '^ExecStart=.*"work" "run"' "$UNIT_FILE"; then KIND=work; else KIND=run; fi
}

# ------------------------------------------------------------------ preparing

prepare() {
  local package=$1 info version missing rc file rel target name file_version
  [[ $EUID -ne 0 ]] || die "Run this as the person whose Infinitary it is, not as root."
  [[ -f $package ]] || die "No package at $package."
  if systemctl --user --quiet is-active "$INSTALL_UNIT.service"; then
    die "An install is already under way; read $LOG."
  fi
  find_service
  read_unit
  grep -qE "^ExecStart=\"?($SYSTEM/opt/infinitary|$APP)/" "$UNIT_FILE" ||
    die "$SERVICE starts neither the system package nor $APP; nothing was changed."

  info=$(tar -xOf "$package" .PKGINFO) || die "Not a package: $package"
  grep -qx 'pkgname = infinitary-bin' <<<"$info" || die "Not an infinitary-bin package: $package"
  version=$(sed -n 's/^pkgver = //p' <<<"$info")

  local depends=()
  mapfile -t depends < <(sed -n 's/^depend = //p' <<<"$info")
  if ((${#depends[@]})); then
    rc=0
    missing=$(pacman -T -- "${depends[@]}") || rc=$?
    if ((rc != 0)); then
      [[ -n $missing ]] || die "pacman could not check the package's dependencies; nothing was changed."
      needs_root "install $(tr '\n' ' ' <<<"$missing")"
    fi
  fi

  rm -rf "$PACKAGED" "$NEW"
  mkdir -p "$PACKAGED" # and $ROOT, which the unit finds made
  tar -xf "$package" -C "$PACKAGED" || die "Could not unpack $package; nothing was changed."
  [[ ! -e $PACKAGED/.INSTALL ]] || needs_root "the package runs an install script"

  # Everything the package puts outside its own folder must already be here,
  # since only root could put it there.
  while IFS= read -r file; do
    rel=${file#"$PACKAGED"/}
    case $rel in
    .PKGINFO | .MTREE | .BUILDINFO | opt/infinitary/*) continue ;;
    usr/share/doc/* | usr/share/licenses/* | usr/share/icons/* | usr/share/applications/*) continue ;;
    usr/share/polkit-1/actions/*)
      # New words alone are not worth the password; the installed ones stay.
      if [[ -f $SYSTEM/$rel ]] && ! cmp -s "$file" "$SYSTEM/$rel" &&
        cmp -s <(unworded "$file") <(unworded "$SYSTEM/$rel"); then
        say "The password prompt keeps its earlier words until this package is once installed with pacman."
        continue
      fi
      ;;
    usr/bin/*)
      # A command into the app's folder gets its own copy in ~/.local/bin.
      [[ -L $file && $(readlink "$file") == /opt/infinitary/* ]] && continue
      ;;
    esac
    target=$SYSTEM/$rel
    if [[ -L $file ]]; then
      [[ -L $target && $(readlink "$target") == "$(readlink "$file")" ]] || needs_root "/$rel is new or changed"
    else
      cmp -s "$file" "$target" || needs_root "/$rel is new or changed"
    fi
  done < <(find "$PACKAGED" -mindepth 1 ! -type d)

  mv "$PACKAGED/opt/infinitary" "$NEW"
  for file in "$NEW/infinitary" "$NEW"/*.so*; do
    [[ -f $file ]] || continue
    missing=$(ldd "$file" 2>/dev/null | sed -n 's/^[[:space:]]*\(.*\) => not found$/\1/p') || true
    [[ -z $missing ]] || needs_root "${file##*/} needs libraries this computer lacks: $(tr '\n' ' ' <<<"$missing")"
  done
  ! grep -q '^DIR=/opt' "$NEW/resources/launcher/infinitary" ||
    die "This package's launcher always starts /opt/infinitary; build one from a newer main. Nothing was changed."
  file_version=$("$NEW/resources/launcher/infinitary" --version) || die "The new copy's launcher does not run; nothing was changed."
  [[ $file_version == "Infinitary $(cut -d. -f1-3 <<<"${version%-*}")" ]] ||
    die "The package says $version and its app says $file_version; nothing was changed."

  # The working copy this ran from may be gone before the unit ends.
  cp "${BASH_SOURCE[0]}" "$ROOT/install-patched.sh"
  rm -f "$RESULT"
  local environment=("--setenv=HOME=$HOME")
  for name in XDG_CONFIG_HOME ${!INFINITARY_INSTALL_@}; do
    [[ -z ${!name:-} ]] || environment+=("--setenv=$name=${!name}")
  done
  systemd-run --user --collect --quiet --unit="$INSTALL_UNIT" "${environment[@]}" \
    /usr/bin/env bash "$ROOT/install-patched.sh" --unit "$version" "$SERVICE"
  say "Version $version is unpacked. Infinitary and any task working here stop in $DELAY seconds."
  say "Its log is $LOG and its result $RESULT."
}

# ----------------------------------------------------------- the install unit

# A window left open would go on running the old copy and may start a run of it
# again while the service is down. It is known by the files it holds open in this
# profile, since Chromium writes its process title over its environment.
close_windows() {
  local process pid main words open=()
  main=$(unit_property MainPID)
  while IFS= read -r process; do
    process=${process%/exe}
    pid=${process#/proc/}
    [[ $pid != "$main" ]] || continue
    [[ -n $(find "$process/fd" -lname "$DATA/*" -print -quit 2>/dev/null) ]] || continue
    # The process title joins the words with spaces.
    words=$(tr ' \0' '\n' <"$process/cmdline" 2>/dev/null) || continue
    grep -qE '^(--type=.*|run|work)$' <<<"$words" && continue
    kill -TERM "$pid" 2>/dev/null && open+=("$pid")
  done < <(find /proc/[0-9]*/exe -maxdepth 0 \( -lname "$APP/infinitary" -o -lname "$PREV/infinitary" \
    -o -lname "$SYSTEM/opt/infinitary/infinitary" \) 2>/dev/null)
  ((${#open[@]})) || return 0
  WINDOW_CLOSED=yes
  say "Closed ${#open[@]} open Infinitary window(s)."
  for pid in "${open[@]}"; do
    for _ in $(seq 30); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
  done
}

# In a unit of its own, so the window outlives this one and gets the session's
# display from the user's systemd. That would also give it that systemd's home
# folder, not the profile installed here, which a rehearsal changes.
reopen_window() {
  [[ $WINDOW_CLOSED == yes ]] || return 0
  systemd-run --user --collect --quiet "--setenv=HOME=$HOME" "--setenv=XDG_CONFIG_HOME=${DATA%/infinitary}" \
    "$1/resources/launcher/infinitary" ||
    say "Could not open Infinitary's window again."
}

# The first mate's run takes a stop signal with no request as another
# program's, and the third within an hour leaves it stopped (docs/run.md,
# "A stop nobody asked for"). The request is renamed into place, since the run
# takes away a half-written one.
stop_service() {
  local record="" pid="" started="" request=$DATA/run-stop-for.json
  if [[ $KIND == run && -f $DATA/run.json ]]; then
    record=$(<"$DATA/run.json")
    pid=$(grep -o '"pid":[0-9]*' <<<"$record" | head -n1) || true
    pid=${pid#*:}
    started=$(grep -o '"startedAt":"[^"]*"' <<<"$record" | head -n1) || true
    if [[ -n $started && $pid == "$(unit_property MainPID)" ]]; then
      if ! (umask 077 && printf '{"at":"%s","pid":%s,%s}\n' "$(date -u +%FT%T.%3NZ)" "$pid" "$started" >"$request.install" &&
        mv -f "$request.install" "$request"); then
        say "Could not tell the run that this stop is asked."
      fi
    fi
  fi
  systemctl --user stop "$SERVICE"
}

# The files a newer version may move to a format an older one refuses: the
# run's are the list in src/core/storage/sourceRunCopy.ts; a computer that runs
# work keeps no database, so it is its work's own small records.
data_files() {
  if [[ $KIND == run ]]; then
    printf '%s\n' firstmate.db firstmate.db-wal firstmate.db-shm saved-data-format.json \
      knowledge/knowledge.db knowledge/knowledge.db-wal knowledge/knowledge.db-shm
  else
    (cd "$DATA" && find work -maxdepth 1 -type f -name '*.json' && { [[ ! -d work/tasks ]] || echo work/tasks; })
  fi
}

copy_data() {
  local file
  rm -rf "$DATA_BEFORE"
  mkdir -p "$DATA_BEFORE"
  data_files >"$DATA_BEFORE.list"
  while IFS= read -r file; do
    # SQLite rebuilds a shared-memory file from the log, so none is kept.
    [[ $file != *-shm && -e $DATA/$file ]] || continue
    mkdir -p "$DATA_BEFORE/$(dirname "$file")"
    cp -a --reflink=auto "$DATA/$file" "$DATA_BEFORE/$file"
  done <"$DATA_BEFORE.list"
}

point_at_app() {
  local link target
  sed -i "s|\"$SYSTEM/opt/infinitary/|\"$APP/|g" "$UNIT_FILE"
  grep -q "^ExecStart=\"$APP/" "$UNIT_FILE"
  mkdir -p "$(dirname "$MENU")" "$BIN"
  sed "s|/opt/infinitary/|$APP/|g" "$PACKAGED/usr/share/applications/infinitary.desktop" >"$MENU"
  for link in "$PACKAGED"/usr/bin/*; do
    [[ -L $link ]] || continue
    target=$(readlink "$link")
    [[ $target == /opt/infinitary/* ]] || continue
    ln -sfn "$APP/${target#/opt/infinitary/}" "$BIN/${link##*/}"
  done
  systemctl --user daemon-reload
}

# What the swap and the pointing replace, so a first install can go back to the
# system package.
keep_entries() {
  local link name
  rm -rf "$KEPT"
  mkdir -p "$KEPT/bin"
  cp -a "$UNIT_FILE" "$KEPT/unit"
  [[ ! -e $MENU ]] || cp -a "$MENU" "$KEPT/menu"
  : >"$KEPT/names"
  for link in "$PACKAGED"/usr/bin/*; do
    [[ -L $link ]] || continue
    name=${link##*/}
    echo "$name" >>"$KEPT/names"
    [[ ! -e $BIN/$name && ! -L $BIN/$name ]] || cp -a "$BIN/$name" "$KEPT/bin/$name"
  done
}

# Whether the run from folder $1 is up and stays up.
healthy() {
  local folder=$1 waited=0 pid restarts
  while true; do
    pid=$(unit_property MainPID)
    if [[ $(unit_property ActiveState) == active && $pid != 0 &&
      $(readlink "/proc/$pid/exe" 2>/dev/null) == "$folder/infinitary" ]] && connected "$pid"; then
      break
    fi
    ((waited < START_WAIT)) || return 1
    sleep "$POLL"
    waited=$((waited + POLL))
  done
  restarts=$(unit_property NRestarts)
  sleep "$STABLE"
  [[ $(unit_property ActiveState) == active && $(unit_property MainPID) == "$pid" &&
    $(unit_property NRestarts) == "$restarts" ]]
}

connected() {
  if [[ $KIND == run ]]; then
    grep -q "\"pid\":$1," "$DATA/run.json" 2>/dev/null && grep -q '"step":"connected"' "$DATA/run.json"
  elif [[ $REACHED == yes ]]; then
    # Rewritten by the new run once it hears from its home again.
    [[ $DATA/work/home-reach.json -nt $KEPT/started ]] && grep -q '"inReach":true' "$DATA/work/home-reach.json"
  else
    true
  fi
}

# One failed command must not leave the computer without its old copy, so each
# step of going back is tried twice.
again() { "$@" || "$@"; }

# Runs with errexit off: each step is tried even when one before it failed.
roll_back() {
  local ok=yes file name old=$PREV aside=$ROOT/data-failed
  # Still here only when the swap's last move failed.
  [[ ! -d $NEW ]] || old=$NEW
  say "Going back to the copy that ran before."
  again stop_service || ok=no
  if [[ $STARTED == yes ]]; then
    # The new version may have changed the data; keep what it left beside it.
    again rm -rf "$aside"
    while IFS= read -r file; do
      [[ -e $DATA/$file ]] || continue
      again mkdir -p "$aside/$(dirname "$file")"
      again mv "$DATA/$file" "$aside/$file" || ok=no
    done < <({ cat "$DATA_BEFORE.list"; data_files; } | sort -u)
    while IFS= read -r file; do
      [[ -e $DATA_BEFORE/$file ]] || continue
      # Never over a file that could not be moved aside.
      [[ ! -e $DATA/$file ]] || { ok=no; continue; }
      again mkdir -p "$DATA/$(dirname "$file")"
      again cp -a --reflink=auto "$DATA_BEFORE/$file" "$DATA/$file" || ok=no
    done <"$DATA_BEFORE.list"
  fi
  if [[ $SWAPPED == yes ]]; then
    again rm -rf "$ROOT/app.failed"
    if [[ $FIRST == yes ]]; then
      again mv "$APP" "$ROOT/app.failed" || ok=no
    elif again mv --exchange --no-target-directory "$old" "$APP"; then
      again mv "$old" "$ROOT/app.failed" || ok=no
    else
      ok=no
    fi
  fi
  again cp -a "$KEPT/unit" "$UNIT_FILE" || ok=no
  if [[ -e $KEPT/menu ]]; then again cp -a "$KEPT/menu" "$MENU" || ok=no; else again rm -f "$MENU" || ok=no; fi
  while IFS= read -r name; do
    again rm -f "$BIN/$name" || ok=no
    [[ ! -e $KEPT/bin/$name && ! -L $KEPT/bin/$name ]] || again cp -a "$KEPT/bin/$name" "$BIN/$name" || ok=no
  done <"$KEPT/names"
  again systemctl --user daemon-reload || ok=no
  again touch "$KEPT/started"
  again systemctl --user start "$SERVICE" || ok=no
  again healthy "$OLD" || ok=no
  [[ $ok == yes ]]
}

# The unit's one way out once it may have stopped anything.
finish() {
  local status=$?
  set +e
  trap - EXIT TERM INT HUP
  if [[ $DONE == yes ]]; then
    echo "installed $VERSION" >"$RESULT"
    say "Installed $VERSION."
    reopen_window "$APP"
    exit 0
  fi
  say "The install of $VERSION did not finish (status $status)."
  if roll_back; then
    echo "rolled back from $VERSION: the copy that ran before runs again" >"$RESULT"
    reopen_window "$OLD"
  else
    echo "failed: $VERSION did not install and going back did not fully work; read $LOG" >"$RESULT"
  fi
  say "$(cat "$RESULT")"
  exit 1
}

install_unit() {
  VERSION=$1
  SERVICE=$2
  trap 'echo "not installed: $VERSION could not be prepared, nothing was changed" >"$RESULT"' EXIT
  read_unit
  sleep "$DELAY"
  FIRST=yes OLD=$SYSTEM/opt/infinitary
  if grep -q "^ExecStart=\"$APP/" "$UNIT_FILE"; then FIRST=no OLD=$APP; fi
  REACHED=no
  if grep -qs '"inReach":true' "$DATA/work/home-reach.json"; then REACHED=yes; fi
  keep_entries
  # The service starts the system package, so a folder here is from an install
  # that went back.
  [[ $FIRST == no ]] || rm -rf "$APP"

  SWAPPED=no STARTED=no DONE=no WINDOW_CLOSED=no
  trap finish EXIT
  trap 'exit 1' TERM INT HUP
  close_windows
  say "Stopping $SERVICE."
  stop_service
  copy_data
  # The app folder is replaced in one rename, so it is never missing.
  if [[ $FIRST == yes ]]; then
    mv "$NEW" "$APP"
  else
    rm -rf "$PREV"
    mv --exchange --no-target-directory "$NEW" "$APP"
  fi
  SWAPPED=yes
  [[ $FIRST == yes ]] || mv "$NEW" "$PREV"
  point_at_app
  touch "$KEPT/started"
  STARTED=yes
  say "Starting $VERSION."
  systemctl --user start "$SERVICE"
  healthy "$APP"
  DONE=yes
}

case ${1:-} in
--unit)
  exec >>"$LOG" 2>&1
  install_unit "$2" "$3"
  ;;
"" | -*)
  die "usage: install-patched.sh <infinitary-bin package>"
  ;;
*)
  prepare "$1"
  ;;
esac
