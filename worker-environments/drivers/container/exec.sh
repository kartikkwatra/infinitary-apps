# The container driver's exec face:
#   sh exec.sh <runtime> <state folder> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# A shell script, so that an orchestrator needs no Node program for each
# command it runs. This process's own streams become the command's, and its
# exit code comes back.
# shellcheck source=worker-environments/drivers/exec-face.sh
. "${0%/*}/../exec-face.sh"

WORKENV_USER=
[ ! -e "$WORKENV_KEPT/user" ] || WORKENV_USER=$(cat "$WORKENV_KEPT/user")

# As the command's own user: root in a container cannot read the variables of
# another user's processes, so it would not find the tag.
sweep() {
  "$WORKENV_RUNTIME" exec ${WORKENV_USER:+--user "$WORKENV_USER"} "$WORKENV_CONTAINER" /bin/sh -c "$WORKENV_SWEEP" workenv "$WORKENV_TAG" \
    </dev/null >/dev/null 2>&1
}

# The shell inside gives a command that is missing its usual 127, where runtimes differ.
# shellcheck disable=SC2016
set -- "$WORKENV_CONTAINER" /bin/sh -c 'cd -- "$WORKENV_WORKSPACE" && exec "$@"' workenv "$@"
for WORKENV_NAME in $WORKENV_NAMES; do set -- --env "$WORKENV_NAME" "$@"; done
[ -z "$WORKENV_USER" ] || set -- --user "$WORKENV_USER" "$@"

# A background command loses its input unless it is named.
exec 3<&0
"$WORKENV_RUNTIME" exec --interactive --env "WORKENV_EXEC=$WORKENV_TAG" "$@" <&3 3<&- &
WORKENV_CLIENT=$!
exec 3<&-
wait "$WORKENV_CLIENT"
WORKENV_CODE=$?
[ "$WORKENV_CODE" != 0 ] || exit 0

# Any other code can be the command's own or the runtime's, so ask whether the environment is still there.
[ ! -e "$WORKENV_KEPT/destroyed" ] || refused id "this environment was destroyed"
if WORKENV_ABOUT=$("$WORKENV_RUNTIME" inspect "$WORKENV_CONTAINER" 2>&1 </dev/null); then
  # Docker and Podman write "Running": true, and Apple's runtime "state": "running".
  if printf %s "$WORKENV_ABOUT" | grep -Eq '"Running": ?true|"state" ?: ?"running"'; then exit "$WORKENV_CODE"; fi
  lost "the environment has stopped" false
fi
if printf %s "$WORKENV_ABOUT" | grep -Eiq 'no such (container|object)|not found'; then
  refused id "no such environment"
fi
lost "$WORKENV_RUNTIME does not answer" true
