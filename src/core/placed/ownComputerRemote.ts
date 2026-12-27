import { machineName, shellQuote as quote, type RunMachine, scriptOn } from "./codespaces";

/**
 * How a sent run is held on one of the person's own computers
 * (docs/heavy-runs.md, "Running on another of your computers"). Other work of
 * theirs is there, so setup and command each run in a systemd user unit: its
 * memory has a ceiling, the kernel takes its programs first when memory runs
 * out, and it stops itself while the computer still has memory left.
 */

/** Under the person's cache folder, which nothing there minds losing. */
export const OWN_RUNS_FOLDER = '"$HOME"/.cache/infinitary-runs';
/** The folder in it that holds the checkouts, `RunMachine.root` there. */
export const OWN_CHECKOUTS = "checkout";
/** With less memory than this left on the whole computer, the run ends to give its own back. */
const MEMORY_FLOOR_KB = 1024 * 1024;
/**
 * The unit ends itself after this, past the app's own limit on a run: the
 * backstop for an app that quit and never came back for it.
 */
const UNIT_MINUTES = 70;

export type Capped = {
  id: string;
  /** Where its scripts, log and exit code are, quoted for a shell there. */
  folder: string;
  memoryBytes: number;
};

/** It needed more memory than its ceiling. */
export class MemoryCeiling extends Error {}

const PARTS = {
  setup: { log: "setup.log", exit: "setup.exit" },
  run: { log: "log", exit: "exit" },
} as const;
type Part = keyof typeof PARTS;

const unit = (run: Capped, part: Part) =>
  `infinitary-run-${run.id}${part === "setup" ? "-setup" : ""}.service`;

/** The user's own systemd is found through this, which an SSH session without a login does not set. */
// i18n-exempt: a shell command for the person's own computer
export const USER_SYSTEMD = `export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"`;

/** A path of this computer's checkout as a word names it, moved to where the copy sits there. */
export function underRoot(word: string, top: string, root: string | undefined): string {
  if (!root) return word;
  const path = top.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The end is held, so `/work/app` in `/work/apple` stays as it is.
  return word.replace(new RegExp(`${path}(?![\\w.-])`, "g"), () => `${root}${top}`);
}

/**
 * Runs the script and writes how it ended: its exit code, `yielded` when the
 * computer was running out of memory, or `memory` when the kernel stopped one
 * of its programs at the ceiling. It is the unit's main process, so its end
 * takes everything the script left running with it.
 */
// i18n-exempt: a shell script for the person's own computer
const GUARD = `folder=$1 script=$2 log=$3 exit=$4
setsid bash -l "$folder/$script" >"$folder/$log" 2>&1 </dev/null &
child=$!
end() { echo "$1" >"$folder/$exit.tmp"; mv "$folder/$exit.tmp" "$folder/$exit"; exit 0; }
while kill -0 "$child" 2>/dev/null; do
  left=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)
  [ "$left" -ge ${MEMORY_FLOOR_KB} ] || end yielded
  sleep 1
done
wait "$child"
code=$?
group=$(sed -n 's/^0:://p' /proc/self/cgroup)
killed=$(awk '$1 == "oom_kill" { print $2 }' "/sys/fs/cgroup$group/memory.events" 2>/dev/null)
[ "$code" -eq 0 ] || [ "\${killed:-0}" -eq 0 ] || end memory
end "$code"
`;

/** Starts the script in its own unit, and for `setup` waits for it, refusing when it fails. */
export async function runCapped(
  machine: RunMachine,
  run: Capped,
  part: Part,
  script: string,
  signal: AbortSignal,
): Promise<void> {
  const { log, exit } = PARTS[part];
  const named = machineName(machine);
  const properties = [
    `MemoryMax=${Math.floor(run.memoryBytes)}`,
    // Swapping would slow everything else there; past the ceiling the run ends instead.
    "MemorySwapMax=0",
    // The guard outlives a program the kernel stops, to say so.
    "OOMPolicy=continue",
    "OOMScoreAdjust=1000",
    "Nice=10",
    // The files are a copy, so nothing there needs time to end.
    "KillSignal=SIGKILL",
    `RuntimeMaxSec=${UNIT_MINUTES}min`,
  ].map((property) => `-p ${property}`);
  // A Gradle daemon started by the computer's own work would take the build
  // into its own process, outside this unit's ceiling.
  // i18n-exempt: a shell script for the person's own computer; its failure is served to the crewmate
  const text = `export GRADLE_OPTS="\${GRADLE_OPTS:-} -Dorg.gradle.daemon=false"\n${script}`;
  // i18n-exempt: a shell script for the person's own computer; its failure is served to the crewmate
  const stdout = await scriptOn(
    machine,
    `exec 2>&1
set -e
${USER_SYSTEMD}
d=${run.folder}
mkdir -p "$d"
rm -f "$d/${exit}"
printf '%s\\n' ${quote(text)} >"$d/${part}.sh"
printf '%s' ${quote(GUARD)} >"$d/guard.sh"
systemd-run --user --collect --quiet --unit=${unit(run, part)} ${properties.join(" ")}${part === "setup" ? " --wait" : ""} bash "$d/guard.sh" "$d" ${part}.sh ${log} ${exit}
${part === "setup" ? `printf 'ended %s\\n' "$(cat "$d/${exit}")"; tail -n 3 "$d/${log}"` : ""}`,
    signal,
    part === "setup" ? `${named} could not be set up` : `${named} could not start the command`,
  );
  if (part !== "setup") return;
  const [, ended, last] = /^ended (\S*)\n([\s\S]*)$/m.exec(stdout) ?? [];
  if (ended === "0") return;
  // i18n-exempt: served to the crewmate by the load command
  if (ended === "memory") throw new MemoryCeiling(`its setup needs more memory than ${named} has`);
  // i18n-exempt: served to the crewmate by the load command
  const said = ended === "yielded" ? "it was running out of memory" : (last ?? "").trim();
  throw new Error(
    // i18n-exempt: served to the crewmate by the load command
    `${named} could not be set up${said ? ` (${said.replaceAll("\n", " ").slice(-300)})` : ""}`,
  );
}

/**
 * What a poll prints: how it ended, `running` with the bytes its programs hold,
 * or `gone`. File cache is left out, since the computer counts it as free.
 */
export const cappedState = (run: Capped): string =>
  // i18n-exempt: a shell script for the person's own computer
  `${USER_SYSTEMD}
d=${run.folder}
if [ -f "$d/exit" ]; then cat "$d/exit"
elif systemctl --user --quiet is-active ${unit(run, "run")}; then
  group=$(systemctl --user show -p ControlGroup --value ${unit(run, "run")})
  echo "running $([ -z "$group" ] || awk '$1 == "anon" || $1 == "shmem" { sum += $2 } END { printf "%.0f", sum }' "/sys/fs/cgroup$group/memory.stat" 2>/dev/null)"
elif [ -f "$d/exit" ]; then cat "$d/exit"
else echo gone; fi`;

export async function stopCapped(machine: RunMachine, run: Capped): Promise<void> {
  // One stop each: systemd refuses a stop of several units whole when one of
  // them has gone, as the setup's has once the command runs.
  // i18n-exempt: a shell script for the person's own computer
  await machine.run(
    `${USER_SYSTEMD}
for unit in ${unit(run, "setup")} ${unit(run, "run")}; do
  systemctl --user stop "$unit" 2>/dev/null || true
done`,
  );
}

/**
 * The first thing a sent run needs that is not there, or none: what lays the
 * files and holds the run, then `program`.
 */
export async function missingOn(
  machine: RunMachine,
  program: string | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  // i18n-exempt: a shell script for the person's own computer
  const script = `export PATH="$HOME/.local/bin:$PATH"
for tool in git rsync tar setsid flock systemd-run ${program ? quote(program) : ""}; do
  command -v "$tool" >/dev/null || { printf 'missing:%s\\n' "$tool"; exit 0; }
done
systemctl --user show-environment >/dev/null 2>&1 || printf 'missing:a systemd user session\\n'`;
  // The run itself starts in a login shell, whose profile can add to where programs are found.
  // i18n-exempt: a shell script for the person's own computer
  const stdout = await scriptOn(
    machine,
    `${USER_SYSTEMD}\nbash -lc ${quote(script)} 2>/dev/null`,
    signal,
    `${machineName(machine)} could not be read`,
  );
  return /^missing:(.+)$/m.exec(stdout)?.[1];
}

/**
 * Whether the run could open KVM there. Asked from a unit, as the run will be:
 * the user's systemd keeps the groups it started with, so a sign-in can reach
 * KVM where a unit cannot.
 */
export async function reachesKvm(machine: RunMachine, signal: AbortSignal): Promise<boolean> {
  // i18n-exempt: a shell script for the person's own computer
  const stdout = await scriptOn(
    machine,
    `${USER_SYSTEMD}
if systemd-run --user --collect --quiet --wait bash -c ': <>/dev/kvm' >/dev/null 2>&1; then echo kvm; fi`,
    signal,
    `${machineName(machine)} could not be read`,
  );
  return stdout.trim() === "kvm";
}
