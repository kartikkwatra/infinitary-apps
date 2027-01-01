# The cloud driver's exec face:
#   sh exec.sh <gate socket> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# A shell script, so that an orchestrator needs no Node program for each
# command it runs. The driver's gate (gate.ts) holds the provider's key and the
# stream inside; curl carries this process's own streams to and from it.
#
# Every name this script sets is one --env refuses, as exec-arguments.sh says.
WORKENV_GATE=$1
if [ "$2" != exec ]; then
  echo "sh exec.sh <gate socket> exec ..." >&2
  exit 64
fi
shift 2
. "${0%/*}/../exec-arguments.sh"

WORKENV_CURL=/usr/bin/curl
[ -x "$WORKENV_CURL" ] || WORKENV_CURL=curl
# -q comes first, so that no settings file or proxy of the person's has a say.
gate() {
  WORKENV_PATH=$1
  shift
  "$WORKENV_CURL" -q --silent --no-buffer --noproxy '*' --unix-socket "$WORKENV_GATE" "$@" "http://gate/$WORKENV_PATH"
}
line() { printf %s "$1" | base64 | tr -d '\n' && echo; }

# Values go by a pipe, so none is on a command line here.
# shellcheck disable=SC2016
request() {
  line "$WORKENV_ID"
  echo "$#"
  for WORKENV_WORD in "$@"; do line "$WORKENV_WORD"; done
  for WORKENV_NAME in $WORKENV_NAMES; do
    echo "$WORKENV_NAME"
    eval "line \"\$$WORKENV_NAME\""
  done
}

WORKENV_OUT=
WORKENV_ERR=
WORKENV_IN=
WORKENV_STOPPED=
# The input's curl waits for more of an input that may never end.
quiet() {
  [ -z "$WORKENV_IN" ] || { kill -9 "$WORKENV_IN" && wait "$WORKENV_IN"; } 2>/dev/null
}
stop() {
  trap '' TERM INT HUP
  gate "stop/$WORKENV_TOKEN" --request POST >/dev/null 2>&1 </dev/null
  quiet
  # The gate closes both once the command has ended, so its last output is through.
  wait "$WORKENV_OUT" "$WORKENV_ERR" 2>/dev/null
  exit "$1"
}

# A signal while the gate starts the command waits for its token, without which nothing could end it.
trap 'WORKENV_STOPPED=143' TERM
trap 'WORKENV_STOPPED=130' INT
trap 'WORKENV_STOPPED=129' HUP
exec 3<&0
WORKENV_TOKEN=$(request "$@" | gate exec --request POST --data-binary @- 2>/dev/null)
case $WORKENV_TOKEN in
  '') lost "the driver does not answer" true ;;
  '{'*) fail "$WORKENV_TOKEN" ;;
esac
trap 'stop 143' TERM
trap 'stop 130' INT
trap 'stop 129' HUP
[ -z "$WORKENV_STOPPED" ] || stop "$WORKENV_STOPPED"

gate "out/$WORKENV_TOKEN" </dev/null 3<&- &
WORKENV_OUT=$!
gate "err/$WORKENV_TOKEN" </dev/null >&2 3<&- &
WORKENV_ERR=$!
# A background command loses its input unless it is named.
gate "in/$WORKENV_TOKEN" --header 'Expect:' --upload-file - <&3 3<&- >/dev/null 2>&1 &
WORKENV_IN=$!
exec 3<&-
wait "$WORKENV_OUT"
wait "$WORKENV_ERR"
WORKENV_END=$(gate "end/$WORKENV_TOKEN" 2>/dev/null </dev/null)
quiet
case $WORKENV_END in
  '') lost "the driver ended" true ;;
  '{'*) fail "$WORKENV_END" ;;
esac
exit "$WORKENV_END"
