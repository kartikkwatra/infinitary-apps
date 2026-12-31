import { randomUUID } from "node:crypto";
import { providerFailed } from "../../lib/protocol.ts";
import type { Provider, Stream } from "./provider.ts";
import { LostOrOwn, quoted } from "./ssh.ts";

/**
 * Reads one line from its input and runs it as a script. That line holds the
 * command and its variables, so no value is on a command line, here or
 * inside, and none is in what a provider keeps of the commands it started.
 * `read` takes a byte at a time, so the rest of the input is the command's.
 */
const READER = 'IFS= read -r l && eval "$(printf %s "$l" | base64 -d)"';

/** The mark of the driver's own commands, which no sweep takes for a caller's. */
const OWN = "own";
/** A caller's mark, in hexadecimal digits, among a process's variables. */
const MARKED = "WORKENV_EXEC=[0-9a-f]";

export type Command = {
  words: readonly string[];
  values?: Readonly<Record<string, string>>;
  /** Marks everything the command starts, so that `endMarked` finds it. */
  mark: string;
  workspace?: string;
};

/**
 * Starts a command inside. `ended` gives the command's own code, and rejects
 * with a provider's failure when the connection was lost before it ended.
 */
export async function startInside(
  provider: Provider,
  handle: string,
  command: Command,
): Promise<Stream> {
  const record = `/tmp/.workenv-255-${randomUUID()}`;
  const stream = await begin(provider, handle, command, record);
  const ended = stream.ended.catch(async (error: unknown) => {
    if (!(error instanceof LostOrOwn)) throw error;
    const asked = await begin(provider, handle, { words: ["rm", record], mark: OWN })
      .then(outputOf)
      .catch(() => undefined);
    if (asked?.code === 0) return error.code;
    throw providerFailed("the connection was lost", true);
  });
  ended.catch(() => {});
  return { ...stream, ended };
}

/**
 * `ssh` ends with 255 for a lost connection and for a command that ended with
 * it, so a command's own 255 leaves `record` behind. The shell that writes it
 * outlives a command that ends its whole process group, and its own variables
 * carry no mark, so a sweep leaves it to tell the command's code.
 */
async function begin(
  provider: Provider,
  handle: string,
  { words, values = {}, mark, workspace }: Command,
  record?: string,
): Promise<Stream> {
  const variables = {
    WORKENV_EXEC: mark,
    ...(workspace && { WORKENV_WORKSPACE: workspace }),
    ...values,
  };
  const script = [
    ...Object.entries(variables).map(([name, value]) => `export ${name}=${quoted(value)}`),
    ...(workspace ? [`cd -- ${quoted(workspace)} || exit 1`] : []),
    "trap : TERM",
    // A shell gives a command that is missing its usual 127.
    `(exec ${words.map(quoted).join(" ")})`,
    "code=$?",
    ...(record ? [`[ "$code" -ne ${LostOrOwn.CODE} ] || : >${record}`] : []),
    'exit "$code"',
  ].join("\n");
  const stream = await provider.open(handle, READER);
  stream.stdin.write(`${Buffer.from(script).toString("base64")}\n`);
  return stream;
}

/** Ends every process whose variables carry `$1`, politely and then not. Ends with 1 when it found none. */
const END_MARKED = `
sweep() {
  hit=1
  for process in /proc/[0-9]*; do
    if grep -qs "WORKENV_EXEC=$1" "$process/environ"; then
      kill "-$2" "\${process#/proc/}" 2>/dev/null && hit=0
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
`;

export async function endMarked(
  provider: Provider,
  handle: string,
  mark: string,
): Promise<boolean> {
  const { code } = await runInside(provider, handle, {
    words: ["/bin/sh", "-c", END_MARKED, "workenv", mark],
    mark: OWN,
  });
  return code === 0;
}

export type Output = { code: number; stdout: string; stderr: string };

export async function runInside(
  provider: Provider,
  handle: string,
  command: Command,
): Promise<Output> {
  return outputOf(await startInside(provider, handle, command));
}

async function outputOf({ stdin, stdout, stderr, ended }: Stream): Promise<Output> {
  stdin.end();
  const said = { stdout: "", stderr: "" };
  stdout.setEncoding("utf8").on("data", (text: string) => (said.stdout += text));
  stderr.setEncoding("utf8").on("data", (text: string) => (said.stderr += text));
  const closed = (stream: typeof stdout) =>
    new Promise<void>((resolve) => {
      if (stream.readableEnded || stream.destroyed) resolve();
      else stream.once("end", resolve).once("close", resolve);
    });
  const [code] = await Promise.all([ended, closed(stdout), closed(stderr)]);
  return { code, ...said };
}

/** The lease's end, where the program that keeps it inside reads it. */
const LEASE_FILE = "/tmp/.workenv-lease";

/**
 * Keeps a lease inside, for a provider that keeps none. When the time is over
 * it ends every command the driver started, again and again, so that nothing
 * holds the machine awake. A command inside can remove or spoil the file, which
 * leaves the last end it read to count. It never ends itself: a machine that slept starts
 * again with it running, and a new time is all it needs.
 */
const KEEPER = `
last=0
while :; do
  end=$(cat ${LEASE_FILE} 2>/dev/null)
  case $end in
    "" | *[!0-9]* | ????????????*) ;;
    *) last=$end ;;
  esac
  if [ "$(date +%s)" -ge "$last" ]; then
    for process in /proc/[0-9]*; do
      if grep -qs "${MARKED}" "$process/environ"; then kill -KILL "\${process#/proc/}" 2>/dev/null; fi
    done
  fi
  sleep 1
done
`;

/** Sets the lease's end, and starts the keeper if none runs. */
const KEEP = `
echo $(($(date +%s) + $1)) >${LEASE_FILE}.next && mv ${LEASE_FILE}.next ${LEASE_FILE} || exit 1
for process in /proc/[0-9]*; do
  if grep -qs "WORKENV_KEEPER=yes" "$process/environ"; then exit 0; fi
done
WORKENV_KEEPER=yes setsid /bin/sh -c "$2" </dev/null >/dev/null 2>&1 &
exit 0
`;

export const keepLeaseInside = (provider: Provider, handle: string, seconds: number) =>
  runInside(provider, handle, {
    words: ["/bin/sh", "-c", KEEP, "workenv", String(seconds), KEEPER],
    mark: OWN,
  });
