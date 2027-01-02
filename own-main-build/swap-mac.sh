#!/bin/bash
# Puts a signed build in place of the installed copy at once, closing and reopening its window,
# keeps the old copy, and goes back to it if the new one does not stay up. install-mac.sh starts it.
# macOS's own /bin/bash is 3.2, so nothing newer is used here.
#
#   swap-mac.sh --staged <app> --target <app> [--fallback <app>] [--also <app>]...
#               [--agent <plist>]... --requirement <text> --keep <dir>
#               [--check <seconds>]
set -u

staged= target= fallback= requirement= keep=
also=() agents=()
check_s=30 quit_s=60
while [ $# -gt 0 ]; do
  case $1 in
    --staged) staged=$2 ;;
    --target) target=$2 ;;
    --fallback) fallback=$2 ;;
    --also) also+=("$2") ;;
    --agent) agents+=("$2") ;;
    --requirement) requirement=$2 ;;
    --keep) keep=$2 ;;
    --check) check_s=$2 ;;
    *) echo "RESULT: unchanged: unknown option $1"; exit 2 ;;
  esac
  shift 2
done
[ -d "$staged" ] && [ -n "$target" ] && [ -n "$requirement" ] && [ -n "$keep" ] ||
  { echo "RESULT: unchanged: missing an option"; exit 2; }

APP_ID=com.getinfinitary.infinitary
domain=gui/$(id -u)
loaded=() window_was_open=

say() { echo "$(date '+%H:%M:%S') $*"; }

# Every process running from a bundle.
pids_in() { ps -axo pid=,comm= | while read -r pid comm; do case $comm in "$1"/*) echo "$pid" ;; esac; done; }
# The window alone: the background work runs the same executable, with `work run`.
window_pids() {
  ps -axww -o pid=,command= | while read -r pid command; do
    case $command in
      *" work run"*) ;;
      "$1/Contents/MacOS/Infinitary" | "$1/Contents/MacOS/Infinitary -"*) echo "$pid" ;;
    esac
  done
}
every_target() { echo "$target"; [ ${#also[@]} -gt 0 ] && printf '%s\n' "${also[@]}"; }
any_window() { every_target | while read -r app; do window_pids "$app"; done; }
any_process() { every_target | while read -r app; do pids_in "$app"; done; }

label_of() { basename "$1" .plist; }
agent_loaded() { launchctl print "$domain/$(label_of "$1")" >/dev/null 2>&1; }
stop_agent() {
  launchctl bootout "$domain/$(label_of "$1")" 2>/dev/null
  for _ in $(seq 1 30); do agent_loaded "$1" || return 0; sleep 1; done
  return 1
}
# launchd refuses a bootstrap until it has let the label go.
start_agent() {
  for _ in $(seq 1 30); do launchctl bootstrap "$domain" "$1" 2>/dev/null && return 0; sleep 1; done
  return 1
}
stop_agents() {
  local agent
  for agent in ${loaded[@]+"${loaded[@]}"}; do
    agent_loaded "$agent" || continue
    stop_agent "$agent" || return 1
  done
}
start_agents() {
  local agent ok=0
  for agent in ${loaded[@]+"${loaded[@]}"}; do
    agent_loaded "$agent" || start_agent "$agent" || ok=1
  done
  return $ok
}

# Everything from the bundle, not the window alone: the app also leaves processes of its own
# running behind the window, such as its `run`.
gone_within() {
  for _ in $(seq 1 "$1"); do [ -z "$(any_process)" ] && return 0; sleep 1; done
  return 1
}
describe() { ps -ww -o pid=,ppid=,stat=,command= -p "$1"; }
# One that has not ended when asked is ended by force, as the app's own "Restart it" does, and
# named in the log: otherwise a single stuck process would hold back every later build. The list
# is read again each second, for a process started after the one before was read.
quit_all() {
  local forced=" " line
  for pid in $(any_process); do kill -TERM "$pid" 2>/dev/null; done
  gone_within "$quit_s" && return 0
  for _ in $(seq 1 30); do
    for pid in $(any_process); do
      case $forced in
        *" $pid "*) ;;
        *) line=$(describe "$pid") && say "ending by force: $line" ;;
      esac
      forced="$forced$pid "
      kill -KILL "$pid" 2>/dev/null
    done
    sleep 1
    [ -z "$(any_process)" ] && return 0
  done
  for pid in $(any_process); do say "still running: $(describe "$pid")"; done
  return 1
}

# A new instance always: the background work runs the same bundle, and a plain `open` would reach it.
open_window() { open -g -n "$target"; }

restart_as_before() {
  start_agents
  [ -n "$window_was_open" ] && open_window
  return 0
}

codesign --verify --strict -R "=$requirement" "$staged" ||
  { echo "RESULT: unchanged: the staged build does not carry this Mac's signature"; exit 1; }

[ -n "$(any_window)" ] && window_was_open=1
for agent in ${agents[@]+"${agents[@]}"}; do
  agent_loaded "$agent" && loaded+=("$agent")
done
stop_agents || { restart_as_before; echo "RESULT: unchanged: a background agent would not stop"; exit 1; }
quit_all || { restart_as_before; echo "RESULT: unchanged: Infinitary did not quit"; exit 1; }

# An update the makers' copy had staged would be applied over ours at the next quit.
launchctl remove "$APP_ID.ShipIt" 2>/dev/null
rm -rf "$HOME/Library/Caches/$APP_ID.ShipIt"

# Old copies are kept outside any Applications folder, where macOS would offer them as apps.
mkdir -p "$keep"
backup() { echo "$keep/previous-$1/Infinitary.app"; }
replaced=() # "index:path" of each copy already swapped, for going back
plist_backups=() # "saved copy:agent" of each agent file rewritten
refused= # the path given up for the fallback

go_back() {
  for entry in ${replaced[@]+"${replaced[@]}"}; do
    index=${entry%%:*} app=${entry#*:}
    rm -rf "$keep/failed.app"
    [ -d "$app" ] && mv "$app" "$keep/failed.app"
    [ -d "$(backup "$index")" ] && mv "$(backup "$index")" "$app"
  done
  for entry in ${plist_backups[@]+"${plist_backups[@]}"}; do
    cp "${entry%%:*}" "${entry#*:}"
  done
  # The window opens again from where it was, not from the fallback just taken away.
  [ -z "$refused" ] || target=$refused
}

put() { # index, path
  rm -rf "$keep/previous-$1"
  mkdir -p "$keep/previous-$1" "$(dirname "$2")"
  if [ -d "$2" ]; then mv "$2" "$(backup "$1")" || return 2; fi
  replaced+=("$1:$2")
  ditto "$staged" "$2"
}

put 0 "$target"
status=$?
if [ "$status" = 2 ] && [ -n "$fallback" ]; then
  say "macOS refused to replace $target, so the build goes to $fallback"
  refused=$target target=$fallback
  put 0 "$target"
  status=$?
  if [ "$status" = 0 ]; then
    for agent in ${agents[@]+"${agents[@]}"}; do
      program=$(plutil -extract ProgramArguments.0 raw -o - "$agent")
      case $program in
        "$refused"/*)
          saved=$keep/$(label_of "$agent").plist
          cp "$agent" "$saved"
          plist_backups+=("$saved:$agent")
          plutil -replace ProgramArguments.0 -string "$target${program#"$refused"}" "$agent"
          ;;
      esac
    done
  fi
  [ "$status" = 0 ] && say "the copy at $refused is left as it was; open Infinitary from $target from now on"
fi
n=1
for app in ${also[@]+"${also[@]}"}; do
  [ "$status" = 0 ] || break
  put "$n" "$app"
  status=$?
  n=$((n + 1))
done
if [ "$status" != 0 ]; then
  go_back
  restart_as_before
  echo "RESULT: unchanged: macOS refused to replace the app"
  exit 1
fi

# The window is opened even where none was, to see the new copy stay up.
healthy=1
start_agents || healthy=
open_window || healthy=
sleep "$check_s"
[ -n "$(window_pids "$target")" ] || healthy=
for agent in ${loaded[@]+"${loaded[@]}"}; do
  launchctl print "$domain/$(label_of "$agent")" 2>/dev/null | grep -q 'state = running' || healthy=
done

if [ -z "$healthy" ]; then
  say "the new copy did not stay up; going back"
  stop_agents
  quit_all
  go_back
  restart_as_before
  echo "RESULT: went back: the new copy did not stay up, and the one before it is in place"
  exit 1
fi
[ -z "$window_was_open" ] && for pid in $(window_pids "$target"); do kill -TERM "$pid" 2>/dev/null; done
echo "RESULT: installed $(plutil -extract CFBundleShortVersionString raw -o - "$target/Contents/Info.plist") at $target"
