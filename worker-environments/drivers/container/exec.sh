# The container driver's exec face:
#   sh exec.sh <runtime> <state folder> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# A shell script, so that an orchestrator needs no Node program for each
# command it runs. This process's own streams become the command's, and its
# exit code comes back.
runtime=$1
state=$2
if [ "$3" != exec ]; then
  echo "sh exec.sh <runtime> <state folder> exec ..." >&2
  exit 64
fi
shift 3
failure_file=
names=

# Every argument is this script's own words, so none needs escaping.
fail() {
  if [ -n "$failure_file" ]; then printf '%s' "$1" >"$failure_file"; else printf '%s\n' "$1" >&2; fi
  exit 125
}
refused() { fail "{\"kind\":\"spec\",\"field\":\"$1\",\"message\":\"$2\"}"; }
lost() { fail "{\"kind\":\"provider\",\"message\":\"$1\",\"retry\":$2}"; }

while :; do
  case $1 in
    --env)
      case $2 in '' | [0-9]* | *[!A-Za-z0-9_]*) refused env "this is not a variable's name" ;; esac
      names="$names $2"
      shift 2
      ;;
    --failure-file)
      failure_file=$2
      shift 2
      ;;
    *) break ;;
  esac
done
id=$1
if [ -z "$id" ] || [ "$2" != -- ] || [ $# -lt 3 ]; then
  echo "exec takes an id, -- and a command" >&2
  exit 64
fi
shift 2

for name in $names; do
  # Names the runtime's own program reads: one set for the command would steer the program instead.
  case $name in
    DOCKER_* | BUILDKIT_* | PODMAN_* | CONTAINER_* | CONTAINERS_* | REGISTRY_* | LD_* | DYLD_* | XDG_* | WORKENV_* | \
      NODE_OPTIONS | PATH | HOME | TMPDIR | SSH_AUTH_SOCK)
      refused "env.$name" "this name steers the driver"
      ;;
  esac
  eval "set_here=\${$name+yes}"
  [ -n "$set_here" ] || refused "env.$name" "it has no value here"
done

# The name and the files are the ledger's (ledger.ts, nameOf and FileLedger).
container=workenv-$(printf %s "$id" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-32)
kept=$state/$container
[ ! -e "$kept/destroyed" ] || refused id "this environment was destroyed"
user=
[ ! -e "$kept/user" ] || user=$(cat "$kept/user")
tag=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')

# Ends every process that carries this exec's tag. A runtime's client leaves
# its command running when the client ends, and a command can have children,
# which inherit the tag.
# shellcheck disable=SC2016
SWEEP='
sweep() {
  hit=1
  for process in /proc/[0-9]*; do
    if grep -qs "WORKENV_EXEC=$1" "$process/environ"; then
      kill "-$2" "${process#/proc/}" 2>/dev/null && hit=0
    fi
  done
  return $hit
}
sweep "$1" TERM || exit 1
for turn in 1 2 3 4 5 6 7 8 9 10; do
  sleep 0.1
  sweep "$1" 0 || exit 0
done
sweep "$1" KILL
exit 0
'
# As the command's own user: root in a container cannot read the variables of
# another user's processes, so it would not find the tag.
sweep() {
  "$runtime" exec ${user:+--user "$user"} "$container" /bin/sh -c "$SWEEP" workenv "$tag" \
    </dev/null >/dev/null 2>&1
}

stop() {
  trap '' TERM INT HUP
  sweep
  found=$?
  # A moment for the client to pass on the command's last output.
  for turn in 1 2 3 4 5; do
    kill -0 "$client" 2>/dev/null || break
    sleep 0.1
  done
  kill -9 "$client" 2>/dev/null
  # The runtime may still have been starting the command.
  [ "$found" = 0 ] || sweep
  exit "$1"
}

# The shell inside gives a command that is missing its usual 127, where runtimes differ.
# shellcheck disable=SC2016
set -- "$container" /bin/sh -c 'cd -- "$WORKENV_WORKSPACE" && exec "$@"' workenv "$@"
for name in $names; do set -- --env "$name" "$@"; done
[ -z "$user" ] || set -- --user "$user" "$@"

client=
trap 'stop 143' TERM
trap 'stop 130' INT
trap 'stop 129' HUP
# A background command loses its input unless it is named.
exec 3<&0
"$runtime" exec --interactive --env "WORKENV_EXEC=$tag" "$@" <&3 3<&- &
client=$!
exec 3<&-
wait "$client"
code=$?
[ "$code" != 0 ] || exit 0

# Any other code can be the command's own or the runtime's, so ask whether the environment is still there.
[ ! -e "$kept/destroyed" ] || refused id "this environment was destroyed"
if about=$("$runtime" inspect "$container" 2>&1 </dev/null); then
  # Docker and Podman write "Running": true, and Apple's runtime "state": "running".
  if printf %s "$about" | grep -Eq '"Running": ?true|"state" ?: ?"running"'; then exit "$code"; fi
  lost "the environment has stopped" false
fi
if printf %s "$about" | grep -Eiq 'no such (container|object)|not found'; then
  refused id "no such environment"
fi
lost "$runtime does not answer" true
