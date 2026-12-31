# The arguments every exec face takes, read into its own positional parameters:
#   . exec-arguments.sh   with   [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# After it, the command's words are what is left, WORKENV_ID names the
# environment and WORKENV_NAMES the variables, each checked to have a value.
#
# A shell keeps exporting a variable it was given when a script sets it again,
# so each name here is one --env refuses: any other would replace the value
# the caller sent under it.
WORKENV_FAILURE_FILE=
WORKENV_NAMES=

fail() {
  if [ -n "$WORKENV_FAILURE_FILE" ]; then printf '%s' "$1" >"$WORKENV_FAILURE_FILE"; else printf '%s\n' "$1" >&2; fi
  exit 125
}
# Every argument is a script's own words, so none needs escaping.
refused() { fail "{\"kind\":\"spec\",\"field\":\"$1\",\"message\":\"$2\"}"; }
lost() { fail "{\"kind\":\"provider\",\"message\":\"$1\",\"retry\":$2}"; }

while :; do
  case $1 in
    --env)
      case $2 in '' | [0-9]* | *[!A-Za-z0-9_]*) refused env "this is not a variable's name" ;; esac
      WORKENV_NAMES="$WORKENV_NAMES $2"
      shift 2
      ;;
    --failure-file)
      WORKENV_FAILURE_FILE=$2
      shift 2
      ;;
    *) break ;;
  esac
done
WORKENV_ID=$1
if [ -z "$WORKENV_ID" ] || [ "$2" != -- ] || [ $# -lt 3 ]; then
  echo "exec takes an id, -- and a command" >&2
  exit 64
fi
shift 2

for WORKENV_NAME in $WORKENV_NAMES; do
  # Names a driver's own programs read: one set for the command would steer the program instead.
  case $WORKENV_NAME in
    DOCKER_* | BUILDKIT_* | PODMAN_* | CONTAINER_* | CONTAINERS_* | REGISTRY_* | LD_* | DYLD_* | XDG_* | TART_* | WORKENV_* | \
      NODE_OPTIONS | PATH | HOME | TMPDIR | SSH_AUTH_SOCK)
      refused "env.$WORKENV_NAME" "this name steers the driver"
      ;;
    # Names a shell sets for itself, here and inside, whatever the caller sent.
    IFS | PWD | OLDPWD | SHLVL | _ | OPTIND | OPTERR | PPID | RANDOM | SRANDOM | LINENO | EPOCHSECONDS | EPOCHREALTIME | \
      HISTCMD | COMP_WORDBREAKS | PS1 | PS2 | PS4 | POSIXLY_CORRECT | SHELLOPTS | \
      BASH | BASHOPTS | BASHPID | BASH_VERSION | BASH_VERSINFO | BASH_ARGV0 | BASH_COMMAND | BASH_SUBSHELL)
      refused "env.$WORKENV_NAME" "a shell sets this name itself"
      ;;
  esac
  eval "WORKENV_SET=\${$WORKENV_NAME+yes}"
  [ -n "$WORKENV_SET" ] || refused "env.$WORKENV_NAME" "it has no value here"
done
