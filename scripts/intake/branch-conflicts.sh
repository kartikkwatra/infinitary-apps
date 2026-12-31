#!/bin/bash
# branch-conflicts.sh OUT N DAYS FILE...
#
# Lists the crew and batch branches of the last DAYS days that edit one of
# FILE... (paths from the top of the project), each with the files it conflicts
# in against outside pull request N, on screen and in OUT/branches.txt
# (docs/outside-intake.md, "The review"). Branches already merged into main are
# left out.
#
# It works in a bare repository of its own that borrows the project's objects
# and is deleted on exit. Every worktree shares the project's git folder, and
# one run there left 48,000 loose files of trial merges and 4,372 refs behind
# (INF-21979). `git merge-tree --quiet` writes nothing, but it called merges
# with hundreds of conflicts clean, so it is no way around this.
set -u

if [ $# -lt 4 ] || [[ ! $2 =~ ^[0-9]+$ || ! $3 =~ ^[0-9]+$ ]]; then
  echo "usage: ${0##*/} OUT PULL_REQUEST DAYS FILE..." >&2
  exit 2
fi
N=$2 DAYS=$3
mkdir -p "$1" && OUT=$(cd "$1" && pwd) || exit 1
shift 3
ORIGIN=$(git remote get-url origin) || exit 1
SHARED=$(git rev-parse --path-format=absolute --git-path objects) || exit 1

# Named in full: a Mac's own `mktemp -d` ignores TMPDIR.
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/branch-conflicts.XXXXXX") || exit 1
export LINES_DIR="$SCRATCH/lines"
job=

cleanup() {
  status=$?
  trap '' HUP INT TERM
  if [ -n "$job" ]; then
    kill -TERM -- "-$job" 2>/dev/null
    wait "$job" 2>/dev/null
  fi
  # A merge that was just stopped may still be writing its last file.
  rm -rf "$SCRATCH" 2>/dev/null || { sleep 1; rm -rf "$SCRATCH"; }
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Bash runs a trap only between commands, but at once during `wait`. Each slow
# step is therefore a job, and job control gives it a process group to stop.
set -m
wait_for() {
  job=$!
  wait "$job"
  local status=$?
  job=
  return "$status"
}

mkdir "$LINES_DIR"
git init -q --bare "$SCRATCH/git" || exit 1
echo "$SHARED" >"$SCRATCH/git/objects/info/alternates"
cd "$SCRATCH/git" || exit 1
export GIT_DIR="$SCRATCH/git"

git fetch -q --no-tags --no-auto-maintenance "$ORIGIN" \
  "+refs/heads/main:refs/scan/main" \
  "+refs/pull/$N/head:refs/scan/pull" \
  "+refs/heads/inf/*:refs/scan/b/inf/*" \
  "+refs/heads/infinitary-batch/*:refs/scan/b/infinitary-batch/*" &
wait_for || exit 1

# one FILE... REF
one() {
  local ref=${!#} files=("${@:1:$#-1}") base hit merged status conflicts
  git merge-base --is-ancestor "$ref" refs/scan/main && return 0
  base=$(git merge-base refs/scan/main "$ref") || return 0
  hit=$(git diff --name-only "$base" "$ref" -- "${files[@]}" | paste -sd ' ' -)
  [ -n "$hit" ] || return 0
  merged=$(git merge-tree --write-tree --name-only --no-messages refs/scan/pull "$ref" 2>&1)
  status=$?
  case $status in
    0) conflicts=none ;;
    1) conflicts=$(sed 1d <<<"$merged" | paste -sd ' ' -) ;;
    # Any other status is a merge git could not try, never a clean one.
    *) conflicts="unknown, git merge-tree failed ($status): $(paste -sd ' ' - <<<"$merged")" ;;
  esac
  # A file for each worker: long lines written to one pipe run into each other.
  echo "$(git log -1 --format=%cd --date=iso "$ref") ${ref#refs/scan/b/}: $hit || conflicts: $conflicts" >>"$LINES_DIR/$$"
}
export -f one

git for-each-ref --format='%(committerdate:unix) %(refname)' refs/scan/b |
  awk -v since=$(($(date +%s) - DAYS * 86400)) '$1 > since { print $2 }' >"$OUT/recent.txt"

xargs -P 6 -n 1 bash -c 'one "$@"' one "$@" <"$OUT/recent.txt" &
wait_for || exit 1

find "$LINES_DIR" -type f -exec cat {} + | sort | tee "$OUT/branches.txt"
