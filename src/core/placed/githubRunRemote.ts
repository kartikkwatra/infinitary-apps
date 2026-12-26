import { machineName, shellQuote as quote, type RunMachine, scriptOn } from "./codespaces";
import {
  type Capped,
  cappedState,
  OWN_CHECKOUTS,
  OWN_RUNS_FOLDER,
  runCapped,
  stopCapped,
  underRoot,
} from "./ownComputerRemote";

/**
 * What a sent run does on the machine that takes it. On GitHub's the copy is
 * laid at the checkout's own absolute path, so tools that record paths agree
 * with this computer, and the command runs in its own process group. On one
 * of the person's own computers both sit under `RunMachine.root`, and setup
 * and command run under a memory ceiling (`ownComputerRemote.ts`).
 */

/** A longer run is stopped there and waits here instead. */
export const REMOTE_RUN_MINUTES = 60;
const LOG_MAX_BYTES = 20 * 1024 * 1024;
const OUTPUTS_MAX_BYTES = 1024 ** 3;
/** Below this much free disk, other working copies' files there are removed. */
const LOW_DISK_KB = 10 * 1024 * 1024;
export const MISE_VERSION = "v2026.12.16";

export type SentRun = {
  id: string;
  /** This computer's checkout and working folder. */
  top: string;
  cwd: string;
  /** Declared output paths under `top`. */
  outputs: string[];
  /** The memory it may use on one of the person's own computers. Absent on GitHub's machine. */
  memoryBytes?: number;
};

/** The run as `ownComputerRemote.ts` takes it, on one of the person's own computers alone. */
const cappedOf = (run: SentRun): Capped | undefined =>
  run.memoryBytes === undefined
    ? undefined
    : { id: run.id, folder: home(run), memoryBytes: run.memoryBytes };

export type RemoteState = number | "running" | "gone" | "yielded" | "memory";

const at = (machine: RunMachine, path: string) => quote(`${machine.root ?? ""}${path}`);
const runsFolder = (run: SentRun) =>
  run.memoryBytes === undefined ? '"$HOME"/.infinitary-run' : OWN_RUNS_FOLDER;
const home = (run: SentRun) => `${runsFolder(run)}/${run.id}`;

/**
 * Removes the checkouts no run used for two days, and refuses a disk still
 * short after it: on the person's own computer the space is not the app's alone.
 */
// i18n-exempt: a shell script for the person's own computer; its failure is served to the crewmate
const pruneUnused = (root: string, named: string) => `if [ -f "$runs/checkouts" ]; then
  cp "$runs/checkouts" "$runs/checkouts.was"
  while IFS= read -r other; do
    case "$here/" in "$other"/*) continue ;; esac
    case "$other" in ${quote(root)}/*) ;; *) continue ;; esac
    [ -z "$(find "$other/.git" -maxdepth 0 -mtime -2 2>/dev/null)" ] || continue
    rm -rf -- "$other"
    grep -vxF -- "$other" "$runs/checkouts" >"$runs/checkouts.new" || true
    mv "$runs/checkouts.new" "$runs/checkouts"
  done <"$runs/checkouts.was"
fi
[ "$(df -Pk . | awk 'NR == 2 { print $4 }')" -ge ${LOW_DISK_KB} ] || { echo ${quote(`${named} is short of disk space`)}; exit 1; }`;

/** Lays the copy in `folder` over the machine's checkout and installs its tools. */
export async function prepareRemote(
  machine: RunMachine,
  run: SentRun,
  folder: string,
  files: string[],
  command: string,
  signal: AbortSignal,
): Promise<void> {
  const top = at(machine, run.top);
  const d = home(run);
  const named = machineName(machine);
  const capped = cappedOf(run);
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  await scriptOn(
    machine,
    `exec 2>&1
set -e
mkdir -p ${d}
mkdir -p ${top}${capped ? "" : ` 2>/dev/null || { sudo mkdir -p ${top} && sudo chown "$(id -u):$(id -g)" ${top}; }`}
cd ${top}
runs=${runsFolder(run)}
${
  capped
    ? // Several runs are laid there at once: none removes a checkout another is taking up.
      `exec 9>"$runs/lock"
flock 9
[ ! -d .git ] || touch .git
`
    : ""
}find "$runs" -mindepth 1 -maxdepth 1 -type d ! -name ${OWN_CHECKOUTS} -mtime +0 -exec rm -rf {} +
here=$(pwd -P)
${
  capped
    ? pruneUnused(machine.root ?? "", named)
    : `if [ "$(df -Pk . | awk 'NR == 2 { print $4 }')" -lt ${LOW_DISK_KB} ] && [ -f "$runs/checkouts" ]; then
  while IFS= read -r other; do
    case "$here/" in "$other"/*) continue ;; esac
    rm -rf -- "$other" 2>/dev/null || sudo -n rm -rf -- "$other" || true
  done <"$runs/checkouts"
  : >"$runs/checkouts"
fi`
}
grep -qxF -- "$here" "$runs/checkouts" 2>/dev/null || printf '%s\n' "$here" >>"$runs/checkouts"
${capped ? "exec 9>&-\n" : ""}[ -d .git ] || git init -q
if git rev-parse -q --verify HEAD >/dev/null; then git reset -q --hard; fi
git clean -fdq`,
    signal,
    `${named} could not take the files`,
  );
  await machine.send(folder, `${machine.root ?? ""}${run.top}`, files, signal);
  const list = files.map(quote).join(" ");
  const outputs = run.outputs.map(quote).join(" ");
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  const missing = `{ echo "${command.replaceAll(/["$`\\]/g, "")} is not on ${named.replaceAll(/["$`\\]/g, "")}"; exit 1; }`;
  const word = quote(underRoot(command, run.top, machine.root));
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  const tools = `cd ${at(machine, run.cwd)}
if [ -f ${top}/mise.toml ] || [ -f ${top}/.mise.toml ] || [ -f ${top}/.tool-versions ]; then
  ${capped ? "" : `command -v mise >/dev/null || curl -fsSL https://mise.jdx.dev/install.sh | MISE_VERSION=${MISE_VERSION} sh\n  `}mise trust -q ${top} || mise trust -q
  mise install -y
  if mise tasks ls 2>/dev/null | grep -q '^setup[[:space:]]'; then mise run setup; fi
  mise exec -- bash -c 'command -v "$0"' ${word} >/dev/null || ${missing}
else
  command -v ${word} >/dev/null || ${missing}
fi`;
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  await scriptOn(
    machine,
    `exec 2>&1
set -e
d=${d}
cd ${top}
printf '%s\\0' ${list} | LC_ALL=C sort -z >"$d/files"
git ls-files -z | LC_ALL=C sort -z | LC_ALL=C comm -z -23 - "$d/files" | xargs -0 -r rm -f --
git add -A
[ ! -s "$d/files" ] || git --literal-pathspecs add -f --pathspec-from-file="$d/files" --pathspec-file-nul
git -c user.name=Infinitary -c user.email=runs@infinitary.invalid -c core.hooksPath=/dev/null -c commit.gpgSign=false commit -q --allow-empty -m run
${outputs ? `rm -rf -- ${outputs}\ngit checkout -q -- . || true` : ""}
${capped ? "" : `export PATH="$HOME/.local/bin:$PATH"\n${tools}`}`,
    signal,
    `${named} could not be set up`,
  );
  if (!capped) return;
  // i18n-exempt: a shell script for the person's own computer
  await runCapped(machine, capped, "setup", `set -e\n${tools}`, signal);
}

/** Starts the command there, answering its process group, or none where a unit of its own holds it. */
export async function launchRemote(
  machine: RunMachine,
  run: SentRun,
  argv: string[],
  signal: AbortSignal,
): Promise<number | undefined> {
  const words = argv.map((word) => quote(underRoot(word, run.top, machine.root))).join(" ");
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  const script = [
    `cd ${at(machine, run.cwd)} || exit 127`,
    'export PATH="$HOME/.local/bin:$PATH"',
    `if command -v mise >/dev/null && mise current >/dev/null 2>&1; then exec mise exec -- ${words}; fi`,
    `exec ${words}`,
  ].join("\n");
  const capped = cappedOf(run);
  if (capped) {
    await runCapped(machine, capped, "run", script, signal);
    return undefined;
  }
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  const stdout = await scriptOn(
    machine,
    `set -e
d=${home(run)}
mkdir -p "$d"
rm -f "$d/exit"
printf '%s\\n' ${quote(script)} >"$d/run.sh"
setsid bash -c 'bash -l "$0/run.sh" >"$0/log" 2>&1; echo $? >"$0/exit.tmp"; mv "$0/exit.tmp" "$0/exit"' "$d" </dev/null >/dev/null 2>&1 &
echo $!`,
    signal,
    `${machineName(machine)} could not start the command`,
  );
  const pid = Number(stdout.trim().split("\n").at(-1));
  if (!Number.isInteger(pid) || pid <= 1)
    throw new Error("GitHub's machine did not say it started");
  return pid;
}

/**
 * The exit code, `running`, or `gone` when the process ended without one. On
 * one of the person's own computers also why the app stopped it there, and
 * while it runs the memory it holds.
 */
export async function pollRemote(
  machine: RunMachine,
  run: SentRun,
  pid: number | undefined,
  signal: AbortSignal,
): Promise<{ state: RemoteState; usedBytes?: number }> {
  const capped = cappedOf(run);
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  const stdout = await scriptOn(
    machine,
    capped
      ? cappedState(capped)
      : `d=${home(run)}
if [ -f "$d/exit" ]; then cat "$d/exit"
elif kill -0 -- -${pid} 2>/dev/null; then echo running
elif [ -f "$d/exit" ]; then cat "$d/exit"
else echo gone; fi`,
    signal,
    `${machineName(machine)} could not be read`,
  );
  const said = stdout.trim();
  const [, used] = /^running (\d+)$/.exec(said) ?? [];
  if (used !== undefined) return { state: "running", usedBytes: Number(used) };
  if (said === "running" || said === "yielded" || said === "memory") return { state: said };
  return { state: /^\d{1,3}$/.test(said) ? Number(said) : "gone" };
}

/** Stops what a run started there: its unit with everything in it, or its process group. */
export async function killRemote(
  machine: RunMachine,
  run: SentRun,
  pid: number | undefined,
): Promise<void> {
  const capped = cappedOf(run);
  if (capped) return stopCapped(machine, capped);
  if (pid === undefined) return;
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  await machine.run(`kill -TERM -- -${pid} 2>/dev/null || exit 0
for _ in 1 2 3 4 5; do kill -0 -- -${pid} 2>/dev/null || exit 0; sleep 1; done
kill -KILL -- -${pid} 2>/dev/null || true`);
}

export async function remoteLog(
  machine: RunMachine,
  run: SentRun,
  signal: AbortSignal,
): Promise<string> {
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  return scriptOn(
    machine,
    `tail -c ${LOG_MAX_BYTES} ${home(run)}/log`,
    signal,
    `The log could not be read from ${machine.label ?? "GitHub"}`,
  );
}

/** Copies what the run left at its declared outputs into `staging`. */
export async function fetchOutputs(
  machine: RunMachine,
  run: SentRun,
  staging: string,
  signal: AbortSignal,
): Promise<void> {
  if (run.outputs.length === 0) return;
  // i18n-exempt: a shell script for the other machine; its failure is served to the crewmate
  const stdout = await scriptOn(
    machine,
    `cd ${at(machine, run.top)} || exit 1
for p in ${run.outputs.map(quote).join(" ")}; do if [ -e "$p" ]; then du -sb -- "$p"; fi; done`,
    signal,
    "The result files could not be listed",
  );
  const found = stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => [Number(line.slice(0, line.indexOf("\t"))), line.slice(line.indexOf("\t") + 1)]);
  if (found.reduce((sum, [bytes]) => sum + (bytes as number), 0) > OUTPUTS_MAX_BYTES)
    throw new Error("The result files are over 1 GB");
  if (found.length === 0) return;
  await machine.fetch(
    `${machine.root ?? ""}${run.top}`,
    found.map(([, path]) => path as string),
    staging,
    signal,
  );
}
