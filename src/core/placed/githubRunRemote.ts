import { shellQuote as quote, type RunMachine } from "./codespaces";

/**
 * What a sent run does on GitHub's machine: the copy is laid at the
 * checkout's own absolute path, so tools that record paths agree with this
 * computer, and the command runs in its own process group.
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
};

const at = (machine: RunMachine, path: string) => quote(`${machine.root ?? ""}${path}`);
const home = (run: SentRun) => `"$HOME"/.infinitary-run/${run.id}`;

async function done(
  machine: RunMachine,
  script: string,
  signal: AbortSignal | undefined,
  what: string,
): Promise<string> {
  const { code, stdout } = await machine.run(script, signal);
  if (code !== 0) {
    const last = stdout.trim().split("\n").slice(-3).join(" ").slice(-300);
    throw new Error(`${what}${last ? ` (${last})` : ""}`);
  }
  return stdout;
}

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
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  await done(
    machine,
    `exec 2>&1
set -e
mkdir -p ${d}
mkdir -p ${top} 2>/dev/null || { sudo mkdir -p ${top} && sudo chown "$(id -u):$(id -g)" ${top}; }
cd ${top}
runs="$HOME"/.infinitary-run
find "$runs" -mindepth 1 -maxdepth 1 -type d -mtime +0 -exec rm -rf {} +
here=$(pwd -P)
if [ "$(df -Pk . | awk 'NR == 2 { print $4 }')" -lt ${LOW_DISK_KB} ] && [ -f "$runs/checkouts" ]; then
  while IFS= read -r other; do
    case "$here/" in "$other"/*) continue ;; esac
    rm -rf -- "$other" 2>/dev/null || sudo -n rm -rf -- "$other" || true
  done <"$runs/checkouts"
  : >"$runs/checkouts"
fi
grep -qxF -- "$here" "$runs/checkouts" 2>/dev/null || printf '%s\n' "$here" >>"$runs/checkouts"
[ -d .git ] || git init -q
if git rev-parse -q --verify HEAD >/dev/null; then git reset -q --hard; fi
git clean -fdq`,
    signal,
    "GitHub's machine could not take the files",
  );
  await machine.send(folder, `${machine.root ?? ""}${run.top}`, files, signal);
  const list = files.map(quote).join(" ");
  const outputs = run.outputs.map(quote).join(" ");
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  await done(
    machine,
    `exec 2>&1
set -e
d=${d}
cd ${top}
printf '%s\\0' ${list} | LC_ALL=C sort -z >"$d/files"
git ls-files -z | LC_ALL=C sort -z | LC_ALL=C comm -z -23 - "$d/files" | xargs -0 -r rm -f --
git add -A
[ ! -s "$d/files" ] || git --literal-pathspecs add -f --pathspec-from-file="$d/files" --pathspec-file-nul
git -c user.name=Infinitary -c user.email=runs@infinitary.invalid -c core.hooksPath=/dev/null commit -q --allow-empty -m run
${outputs ? `rm -rf -- ${outputs}\ngit checkout -q -- . || true` : ""}
export PATH="$HOME/.local/bin:$PATH"
cd ${at(machine, run.cwd)}
if [ -f ${top}/mise.toml ] || [ -f ${top}/.mise.toml ] || [ -f ${top}/.tool-versions ]; then
  command -v mise >/dev/null || curl -fsSL https://mise.jdx.dev/install.sh | MISE_VERSION=${MISE_VERSION} sh
  mise trust -q ${top} || mise trust -q
  mise install -y
  if mise tasks ls 2>/dev/null | grep -q '^setup[[:space:]]'; then mise run setup; fi
  mise exec -- bash -c 'command -v "$0"' ${quote(command)} >/dev/null || { echo "${command.replaceAll(/["$`\\]/g, "")} is not on GitHub's machine"; exit 1; }
else
  command -v ${quote(command)} >/dev/null || { echo "${command.replaceAll(/["$`\\]/g, "")} is not on GitHub's machine"; exit 1; }
fi`,
    signal,
    "GitHub's machine could not be set up",
  );
}

/** Starts the command there, answering its process group. */
export async function launchRemote(
  machine: RunMachine,
  run: SentRun,
  argv: string[],
  signal: AbortSignal,
): Promise<number> {
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  const script = [
    `cd ${at(machine, run.cwd)} || exit 127`,
    'export PATH="$HOME/.local/bin:$PATH"',
    `if command -v mise >/dev/null && mise current >/dev/null 2>&1; then exec mise exec -- ${argv.map(quote).join(" ")}; fi`,
    `exec ${argv.map(quote).join(" ")}`,
  ].join("\n");
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  const stdout = await done(
    machine,
    `set -e
d=${home(run)}
mkdir -p "$d"
rm -f "$d/exit"
printf '%s\\n' ${quote(script)} >"$d/run.sh"
setsid bash -c 'bash -l "$0/run.sh" >"$0/log" 2>&1; echo $? >"$0/exit.tmp"; mv "$0/exit.tmp" "$0/exit"' "$d" </dev/null >/dev/null 2>&1 &
echo $!`,
    signal,
    "GitHub's machine could not start the command",
  );
  const pid = Number(stdout.trim().split("\n").at(-1));
  if (!Number.isInteger(pid) || pid <= 1)
    throw new Error("GitHub's machine did not say it started");
  return pid;
}

/** The exit code, `running`, or `gone` when the process ended without one. */
export async function pollRemote(
  machine: RunMachine,
  run: SentRun,
  pid: number,
  signal: AbortSignal,
): Promise<number | "running" | "gone"> {
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  const stdout = await done(
    machine,
    `d=${home(run)}
if [ -f "$d/exit" ]; then cat "$d/exit"
elif kill -0 -- -${pid} 2>/dev/null; then echo running
elif [ -f "$d/exit" ]; then cat "$d/exit"
else echo gone; fi`,
    signal,
    "GitHub's machine could not be read",
  );
  const said = stdout.trim();
  if (said === "running") return "running";
  return /^\d{1,3}$/.test(said) ? Number(said) : "gone";
}

export async function killRemote(machine: RunMachine, pid: number): Promise<void> {
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  await machine.run(`kill -TERM -- -${pid} 2>/dev/null || exit 0
for _ in 1 2 3 4 5; do kill -0 -- -${pid} 2>/dev/null || exit 0; sleep 1; done
kill -KILL -- -${pid} 2>/dev/null || true`);
}

export async function remoteLog(
  machine: RunMachine,
  run: SentRun,
  signal: AbortSignal,
): Promise<string> {
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  return done(
    machine,
    `tail -c ${LOG_MAX_BYTES} ${home(run)}/log`,
    signal,
    "The log could not be read from GitHub",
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
  // i18n-exempt: a shell script for GitHub's machine; its failure is served to the crewmate
  const stdout = await done(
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
