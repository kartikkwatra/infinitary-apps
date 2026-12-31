# The Tart driver's exec face:
#   sh exec.sh <tart> <state folder> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# This process's own streams become the command's, and its exit code comes back.
# shellcheck source=worker-environments/drivers/exec-face.sh
. "${0%/*}/../exec-face.sh"

# What the driver keeps of the machine (tart.ts).
[ -e "$WORKENV_KEPT/machine" ] || refused id "no such environment"
WORKENV_MACHINE=$(cat "$WORKENV_KEPT/machine")
WORKENV_WORKSPACE=$(cat "$WORKENV_KEPT/workspace")
WORKENV_PATH=$(cat "$WORKENV_KEPT/path" 2>/dev/null) || WORKENV_PATH=/usr/bin:/bin:/usr/sbin:/sbin

# macOS shows no process another's variables, so there the tag is looked for
# on the command line of the shell that waits for the command, and what that
# started is found by parent and by process group. The tag comes in two halves,
# or this script would find itself.
# shellcheck disable=SC2016
WORKENV_TREE='
held=$(ps -A -ww -o pid= -o ppid= -o pgid= -o command= | awk -v a="$1" -v b="$2" "
  { parent[\$1] = \$2; group[\$1] = \$3; if (index(\$0, a b)) hit[\$1] = 1 }
  END {
    do {
      more = 0
      for (one in parent) {
        lead = group[one]
        if (!(one in hit) && ((parent[one] in hit) || ((lead in hit) && group[lead] == lead))) {
          hit[one] = 1
          more = 1
        }
      }
    } while (more)
    for (one in hit) print one
  }")
[ -n "$held" ] || exit 1
kill -TERM $held 2>/dev/null
for turn in 1 2 3 4 5 6 7 8 9 10; do
  sleep 0.1
  kill -0 $held 2>/dev/null || exit 0
done
kill -KILL $held 2>/dev/null
exit 0
'
# As root where the guest lets its user be, since a command can have been.
# shellcheck disable=SC2016
WORKENV_AS_ROOT='
if [ -d /proc/self ]; then set -- "$1" "$3$4"; else set -- "$2" "$3" "$4"; fi
if sudo -n true 2>/dev/null; then exec sudo -n /bin/sh -c "$1" workenv "$2" "$3"; fi
exec /bin/sh -c "$1" workenv "$2" "$3"
'
sweep() {
  "$WORKENV_RUNTIME" exec "$WORKENV_MACHINE" /bin/sh -c "$WORKENV_AS_ROOT" workenv "$WORKENV_SWEEP" "$WORKENV_TREE" \
    "${WORKENV_TAG%????????????????}" "${WORKENV_TAG#????????????????}" </dev/null >/dev/null 2>&1
}

# Tart passes no variables and starts in the guest's root folder. The values
# come first on the input, each on a line of its own, since a command line can
# be read by others. The shell reads no further than the lines it was told of.
# It stays as the command's parent, for the sweep to find.
# shellcheck disable=SC2016
WORKENV_INSIDE='
WORKENV_LEFT=$2
while [ "$WORKENV_LEFT" -gt 0 ]; do
  IFS= read -r WORKENV_LINE || exit 125
  # A shell drops the line breaks that end an answer, so one more letter does.
  WORKENV_VALUE=$(printf %s "${WORKENV_LINE#* }" | base64 -d && echo x) || exit 125
  export "${WORKENV_LINE%% *}=${WORKENV_VALUE%x}"
  WORKENV_LEFT=$((WORKENV_LEFT - 1))
done
unset WORKENV_LINE WORKENV_VALUE WORKENV_LEFT
WORKENV_EXEC=$1 WORKENV_WORKSPACE=$3 PATH=$4
export WORKENV_EXEC WORKENV_WORKSPACE PATH
cd -- "$3" || exit 125
shift 4
(exec "$@")
exit $?
'
WORKENV_COUNT=0
for WORKENV_NAME in $WORKENV_NAMES; do WORKENV_COUNT=$((WORKENV_COUNT + 1)); done
set -- "$WORKENV_MACHINE" /bin/sh -c "$WORKENV_INSIDE" workenv \
  "$WORKENV_TAG" "$WORKENV_COUNT" "$WORKENV_WORKSPACE" "$WORKENV_PATH" "$@"

values() {
  for WORKENV_NAME in $WORKENV_NAMES; do
    printf '%s ' "$WORKENV_NAME"
    eval "printf %s \"\$$WORKENV_NAME\"" | base64 | tr -d '\n'
    printf '\n'
  done
}

exec 3<&0
WORKENV_FEED=
if [ -n "$WORKENV_NAMES" ]; then
  WORKENV_PIPE=$WORKENV_KEPT/input-$WORKENV_TAG
  mkfifo -m 600 "$WORKENV_PIPE" || lost "this exec's input could not be made" true
  "$WORKENV_RUNTIME" exec -i "$@" <"$WORKENV_PIPE" 3<&- &
  WORKENV_CLIENT=$!
  # It holds the caller's input until it is ended, below, and none of its other streams.
  {
    values
    exec cat <&3 3<&-
  } >"$WORKENV_PIPE" 2>/dev/null &
  WORKENV_FEED=$!
else
  "$WORKENV_RUNTIME" exec -i "$@" <&3 3<&- &
  WORKENV_CLIENT=$!
fi
exec 3<&-
trap '[ -z "$WORKENV_FEED" ] || { kill "$WORKENV_FEED" 2>/dev/null; rm -f "$WORKENV_PIPE"; }' EXIT
wait "$WORKENV_CLIENT"
WORKENV_CODE=$?
[ "$WORKENV_CODE" != 0 ] || exit 0

# Any other code can be the command's own or Tart's, so ask whether the guest still answers.
[ ! -e "$WORKENV_KEPT/destroyed" ] || refused id "this environment was destroyed"
if "$WORKENV_RUNTIME" exec "$WORKENV_MACHINE" /usr/bin/true </dev/null >/dev/null 2>&1; then exit "$WORKENV_CODE"; fi
WORKENV_ABOUT=$("$WORKENV_RUNTIME" get "$WORKENV_MACHINE" --format json 2>&1 </dev/null)
case $(printf %s "$WORKENV_ABOUT" | tr -d ' \n') in
  *'"State":"suspended"'*) lost "the environment is paused" true ;;
  *'"State":"stopped"'*) lost "the environment has stopped" false ;;
  *'"State":"running"'*) lost "the guest does not answer" true ;;
  *'doesnotexist'*) refused id "no such environment" ;;
esac
lost "$WORKENV_RUNTIME does not answer" true
