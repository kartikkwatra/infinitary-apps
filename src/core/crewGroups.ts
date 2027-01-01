import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { hostEnv } from "./hostEnv";
import { HIGH_SHARE } from "./placed/resourceCapacity";
import { hostPlatform } from "./platform";

/**
 * On Linux, where the person's own systemd runs and hands the memory controller
 * to them, each program the app starts for a task runs in a group of its own:
 * a transient scope in that task's slice, inside one crew slice (#480, INF-11789's
 * plan, part 2). The app's own processes, and the first mate's model client, stay
 * in the app's group outside it.
 *
 *   infinitary.slice                 CPUWeight
 *   └ infinitary-crew.slice          CPUWeight, MemoryHigh, MemoryMax, MemorySwapMax
 *     └ infinitary-crew-<task>.slice  one per task, its programs' memory counted together
 *       └ infinitary-crew-<task>-relief.slice  where the app limits that task (`reliefSlice`)
 *         └ infinitary-task-<task>-<n>.scope   one per program the app started
 *
 * Where systemd-oomd watches the person's session for memory pressure (Ubuntu's
 * default), it watches the crew slice too, at a lower limit (`watchCrewPressure`):
 * otherwise it picks among the app's group and the crew's by what the kernel
 * scanned last, and that is often the app (#759).
 *
 * The crew slice runs at a lower processor weight, Linux's counterpart of the
 * Mac's below-the-UI clamp (`atUtilityQos`), and holds every task program under
 * one memory ceiling: the computer's memory less a reserve for the app and the
 * desktop (`crewCeiling`). At 90% of it the kernel slows the crew's programs
 * rather than stopping one; only once that fails does it stop one, inside the
 * crew. The kernel never sees that slowing failed: past `MemoryHigh` it holds
 * a crew it can free nothing more from for as long as that lasts, so the memory
 * watch sees it, and holds the one task with the most memory to a limit of its
 * own while the others run again (`liftCrew`). A scope carries
 * `OOMPolicy=continue` where systemd takes it (253 and later; an older one
 * already behaves so), so a stopped program leaves its task's other programs
 * running.
 *
 * Without a user systemd that delegates memory (a container, WSL without
 * systemd, an older system), or when systemd refuses the slice or a scope at
 * startup, nothing here applies and part 1's higher out-of-memory score alone
 * keeps the app running (`asTaskProgram`).
 */

export const CREW_SLICE = "infinitary-crew.slice";
const CREW_PARENT_SLICE = "infinitary.slice";
/** Below the default 100 every other user slice and service runs at. */
export const CREW_CPU_WEIGHT = 20;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
/** The least kept back for the app and the desktop, and the least share of memory. */
export const RESERVE_FLOOR_BYTES = 1.5 * GIB;
export const RESERVE_SHARE = 0.2;
/** What the desktop and the person's other programs need beside the app's own peak. */
export const DESKTOP_RESERVE_BYTES = 1 * GIB;
/**
 * Swap the crew may use, as a share of its ceiling: task programs page out idle
 * memory, and take what runs past their line reservations need at once. With
 * compressed swap (zswap, zram) each GiB swapped still keeps about 0.28 GiB in
 * memory. A larger share lets a runaway stall the computer longer before it is
 * stopped (#759's comment, about 12 minutes).
 */
export const SWAP_SHARE = 1 / 3;
/**
 * The most of the computer's swap the crew may use, so a runaway task leaves the
 * desktop the rest and cannot by itself bring free swap near the 10% at which
 * earlyoom acts.
 */
export const SWAP_TOTAL_MAX_SHARE = 0.5;
/**
 * The most of memory the app's own share of the reserve may claim, so a
 * ceiling sized from a growing app never comes down far enough to stop every
 * task program rather than one.
 */
export const APP_RESERVE_MAX_SHARE = 0.5;
/** A reserve that grew by less than this leaves the slice as it is. */
export const RESERVE_STEP_BYTES = 64 * MIB;
/**
 * The crew slice's memory pressure limit, as a share of the lowest one
 * systemd-oomd holds the person's session to: 25% under Ubuntu's 50%.
 *
 * Too high, and the session's own limit makes the pick. systemd-oomd acts on a group after 20 seconds
 * above its limit, but skips one whose memory was last scanned over 30 seconds
 * ago, and the kernel stops scanning a runaway once its swap share is full. So
 * the crew has to pass its limit within 10 seconds of that. A crew stalled for
 * just the session's limit passes half of it in 7 seconds and four fifths in
 * 16, the kernel's average being over 10.
 *
 * Too low, and a second task's program is stopped after the runaway is gone:
 * systemd-oomd acts again after 15 seconds, when that average has only come
 * down to about 21% (docs/helper/memory-guard.md).
 */
export const OOMD_LIMIT_SHARE = 0.5;

export type CrewCeiling = {
  /** Installed memory, or the lower limit of a container or slice above the person's systemd. */
  totalBytes: number;
  reserveBytes: number;
  ceilingBytes: number;
  highBytes: number;
  swapMaxBytes: number;
};

/**
 * The crew's ceiling on a computer with `totalBytes` of memory whose app has
 * measured `appPeakBytes` at most: the computer's memory less a reserve of the
 * larger of 1.5 GiB, a fifth of memory, or the app's peak with room for the
 * desktop beside it, that last share never past half of memory (INF-11789,
 * the captain's "Hold them at a ceiling"). `swapTotalBytes` is the computer's
 * swap, which bounds the crew's.
 */
export function crewCeiling(totalBytes: number, appPeakBytes = 0, swapTotalBytes = 0): CrewCeiling {
  const appShare = Math.min(
    appPeakBytes + DESKTOP_RESERVE_BYTES,
    totalBytes * APP_RESERVE_MAX_SHARE,
  );
  const reserveBytes = Math.ceil(
    Math.max(RESERVE_FLOOR_BYTES, totalBytes * RESERVE_SHARE, appShare),
  );
  return atCeiling(
    totalBytes,
    Math.max(0, Math.floor(totalBytes - reserveBytes)),
    swapTotalBytes,
    reserveBytes,
  );
}

function atCeiling(
  totalBytes: number,
  ceilingBytes: number,
  swapTotalBytes: number,
  reserveBytes = totalBytes - ceilingBytes,
): CrewCeiling {
  return {
    totalBytes,
    reserveBytes,
    ceilingBytes,
    highBytes: Math.floor(ceilingBytes * HIGH_SHARE),
    swapMaxBytes: Math.floor(
      Math.min(ceilingBytes * SWAP_SHARE, swapTotalBytes * SWAP_TOTAL_MAX_SHARE),
    ),
  };
}

/** The properties the crew slice carries, as `systemctl set-property` takes them. */
export function crewSliceProperties(ceiling: CrewCeiling, lifted = false): string[] {
  return [
    `CPUWeight=${CREW_CPU_WEIGHT}`,
    `MemoryHigh=${lifted ? ceiling.ceilingBytes : ceiling.highBytes}`,
    `MemoryMax=${ceiling.ceilingBytes}`,
    `MemorySwapMax=${ceiling.swapMaxBytes}`,
  ];
}

/**
 * A task's word in unit names. A dash in a slice's name makes a level of
 * nesting, so only letters, digits and underscores pass as they are; any other
 * owner is named by a digest of it.
 */
export function ownerWord(owner: string): string {
  if (/^[A-Za-z0-9_]{1,64}$/.test(owner)) return owner;
  let hash = 0x811c9dc5;
  for (const char of owner) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return `x${hash.toString(16).padStart(8, "0")}`;
}

export function taskSlice(owner: string): string {
  return `infinitary-crew-${ownerWord(owner)}.slice`;
}

/**
 * The level inside a task's slice that holds its programs, which only the app
 * limits (`liftCrew`). A person can limit the task's slice itself, and systemd
 * does not say who set a limit. The kernel keeps programs to the lower of the
 * two, so the app never has to tell whose one is, and taking its own off
 * leaves the person's (#3173).
 */
export function reliefSlice(slice: string): string {
  return `${slice.slice(0, -".slice".length)}-relief.slice`;
}

export type CrewGroupsOff =
  | "not-linux"
  | "no-user-systemd"
  | "memory-not-delegated"
  | "no-systemd-run"
  | "slice-refused"
  | "scope-refused";

export type CrewGroups =
  | ({
      kind: "on";
      /** The crew slice's folder in the cgroup file system. */
      crewFolder: string;
      /** The app's own group's folder, whose memory sizes the reserve. */
      appFolder?: string;
      systemdRun: string;
      runtimeDir: string;
      /** Whether systemd takes OOMPolicy on a scope; before version 253 it refuses. */
      oomPolicy: boolean;
    } & CrewCeiling)
  | { kind: "off"; why: CrewGroupsOff };

/** What the detection reads and runs; tests and the lab give their own. */
export type CrewHost = {
  platform: NodeJS.Platform;
  uid: number;
  env: NodeJS.ProcessEnv;
  read: (path: string) => string | undefined;
  exists: (path: string) => boolean;
  run: (
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv,
  ) => Promise<{ ok: boolean; out: string }>;
};

export const CGROUP_ROOT = "/sys/fs/cgroup";

const localHost = (): CrewHost => ({
  platform: hostPlatform(),
  uid: process.getuid?.() ?? -1,
  env: hostEnv(),
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  exists: existsSync,
  run: (file, args, env) =>
    new Promise((resolve) => {
      execFile(file, args, { env, timeout: 10_000, encoding: "utf8" }, (error, stdout) =>
        resolve({ ok: !error, out: stdout }),
      );
    }),
});

let current: CrewGroups = { kind: "off", why: "not-linux" };
let starting: Promise<CrewGroups> | undefined;
let readLimit: CrewHost["read"] | undefined;

/** A timed-out refresh can still lower the hard ceiling after systemctl returns.
 * Reconcile it for both admission and the watch, never raising a known limit. */
export function crewGroups(): CrewGroups {
  if (current.kind === "on" && readLimit) {
    const max = numberIn(readLimit(join(current.crewFolder, "memory.max")));
    if (max !== undefined && max < current.ceilingBytes)
      current = {
        ...current,
        ...atCeiling(current.totalBytes, max, meminfo({ read: readLimit }, "SwapTotal") ?? 0),
      };
  }
  return current;
}

/** The groups once a start under way has finished; a run that starts none answers at once. */
export function crewGroupsSettled(): Promise<CrewGroups> {
  return starting ?? Promise.resolve(current);
}

/** The crew's memory ceiling where the groups are on. */
export function crewCeilingBytes(): number | undefined {
  const groups = crewGroups();
  return groups.kind === "on" ? groups.ceilingBytes : undefined;
}

/**
 * The most memory the heavy-run line gives out where the groups are on: up to
 * where the kernel starts slowing the crew, since a run admitted past it slows
 * every task's programs. A lift leaves it as it is.
 */
export function crewLineBytes(): number | undefined {
  const groups = crewGroups();
  return groups.kind === "on" ? groups.highBytes : undefined;
}

/**
 * Finds whether this computer can hold task programs in groups, and sets the
 * crew slice's ceiling. Launches before it finishes, and every launch when it
 * finds no way, start as part 1 alone starts them. One start per process.
 */
export function startCrewGroups(host: CrewHost = localHost()): Promise<CrewGroups> {
  starting ??= detect(host).then((found) => {
    current = found;
    readLimit = host.read;
    console.info(
      found.kind === "on"
        ? `[crew-groups] on: ceiling ${Math.round(found.ceilingBytes / MIB)} MiB of ${Math.round(found.totalBytes / MIB)} MiB`
        : `[crew-groups] off: ${found.why}`,
    );
    return found;
  });
  return starting;
}

/** Tests only: forget what a start found. */
export function resetCrewGroups(groups: CrewGroups = { kind: "off", why: "not-linux" }): void {
  current = groups;
  readLimit = undefined;
  starting = undefined;
  setting = Promise.resolve();
  appMost = 0;
}

const numberIn = (text: string | undefined): number | undefined => {
  const value = Number(text?.trim());
  return text !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
};

/** `/proc/self/cgroup`'s unified line, `0::<path>`. */
function ownCgroup(host: CrewHost): string | undefined {
  return host
    .read("/proc/self/cgroup")
    ?.split("\n")
    .find((line) => line.startsWith("0::"))
    ?.slice(3)
    .trim();
}

function meminfo(
  host: Pick<CrewHost, "read">,
  field: "MemTotal" | "SwapTotal",
): number | undefined {
  // i18n-exempt: a pattern for a line of the kernel's memory file
  const line = new RegExp(`^${field}:\\s+(\\d+) kB`, "m");
  const kib = host.read("/proc/meminfo")?.match(line)?.[1];
  return kib ? Number(kib) * 1024 : undefined;
}

/**
 * The memory the groups below `cgroup` can have: installed memory, or the
 * lowest limit set on the way down to it, such as a container's.
 */
function memoryAbove(host: CrewHost, cgroup: string): number | undefined {
  let total = meminfo(host, "MemTotal");
  const parts = cgroup.split("/").filter(Boolean);
  for (let depth = 0; depth <= parts.length; depth++) {
    const limit = numberIn(host.read(join(CGROUP_ROOT, ...parts.slice(0, depth), "memory.max")));
    if (limit !== undefined) total = total === undefined ? limit : Math.min(total, limit);
  }
  return total;
}

function findSystemdRun(host: CrewHost): string | undefined {
  const dirs = ["/usr/bin", "/bin", ...(host.env.PATH ?? "").split(delimiter).filter(Boolean)];
  return dirs.map((dir) => join(dir, "systemd-run")).find((path) => host.exists(path));
}

async function detect(host: CrewHost): Promise<CrewGroups> {
  if (host.platform !== "linux") return { kind: "off", why: "not-linux" };
  const runtimeDir = host.env.XDG_RUNTIME_DIR || `/run/user/${host.uid}`;
  // A service or a desktop launch has these; a launch from elsewhere may not.
  const env = { ...host.env, XDG_RUNTIME_DIR: runtimeDir };
  const manager = await host.run(
    "systemctl",
    ["--user", "show", "--property=ControlGroup", "--value"],
    env,
  );
  const managerGroup = manager.ok ? manager.out.trim() : "";
  if (!managerGroup.startsWith("/")) return { kind: "off", why: "no-user-systemd" };
  const delegated = host.read(join(CGROUP_ROOT, managerGroup, "cgroup.subtree_control"));
  if (!delegated?.split(/\s+/).includes("memory"))
    return { kind: "off", why: "memory-not-delegated" };
  const systemdRun = findSystemdRun(host);
  if (!systemdRun) return { kind: "off", why: "no-systemd-run" };
  const totalBytes = memoryAbove(host, managerGroup);
  if (totalBytes === undefined) return { kind: "off", why: "memory-not-delegated" };
  const app = ownCgroup(host);
  const appFolder = app ? join(CGROUP_ROOT, app) : undefined;
  const ceiling = crewCeiling(totalBytes, appMemory(host, appFolder), meminfo(host, "SwapTotal"));
  const set = await host.run(
    "systemctl",
    ["--user", "set-property", "--runtime", CREW_SLICE, ...crewSliceProperties(ceiling)],
    env,
  );
  // Processor weight divides time only among siblings, and the crew slice is
  // its parent's only child: the parent carries the weight beside the app's
  // and the desktop's slices.
  const parent = await host.run(
    "systemctl",
    ["--user", "set-property", "--runtime", CREW_PARENT_SLICE, `CPUWeight=${CREW_CPU_WEIGHT}`],
    env,
  );
  if (!set.ok || !parent.ok) return { kind: "off", why: "slice-refused" };
  // One scope started and ended proves every later start can make one. A
  // systemd before 253 refuses OOMPolicy on a scope, and never stops a
  // scope's other programs after one is stopped, so its scopes start without it.
  let oomPolicy = true;
  let probe = await host.run(
    systemdRun,
    [...scopeArgs(CREW_SLICE, "infinitary-probe", true), "true"],
    env,
  );
  if (!probe.ok) {
    oomPolicy = false;
    probe = await host.run(
      systemdRun,
      [...scopeArgs(CREW_SLICE, "infinitary-probe", false), "true"],
      env,
    );
  }
  if (!probe.ok) return { kind: "off", why: "scope-refused" };
  await watchCrewPressure(host, env, managerGroup);
  return {
    kind: "on",
    crewFolder: join(CGROUP_ROOT, managerGroup, CREW_PARENT_SLICE, CREW_SLICE),
    ...(appFolder ? { appFolder } : {}),
    systemdRun,
    runtimeDir,
    oomPolicy,
    ...ceiling,
  };
}

/** What systemd-oomd holds a group to that is watched with no limit of its own, in percent. */
const OOMD_DEFAULT_LIMIT = 60;

/**
 * The lowest memory pressure limit, in percent, systemd-oomd is asked to hold
 * any of the units `systemctl show` answered for to; undefined where none is
 * watched. systemd prints a limit as a share of 2^32, and 0 where none is set.
 */
export function oomdPressureLimit(shown: string): number | undefined {
  const limits = shown.split(/\n\s*\n/).flatMap((unit) => {
    if (!/^ManagedOOMMemoryPressure=kill$/m.test(unit)) return [];
    const set = Number(unit.match(/^ManagedOOMMemoryPressureLimit=(\d+)$/m)?.[1] ?? 0);
    return [set > 0 ? (set / 2 ** 32) * 100 : OOMD_DEFAULT_LIMIT];
  });
  return limits.length > 0 ? Math.min(...limits) : undefined;
}

/**
 * Has systemd-oomd watch the crew slice itself wherever it watches the session
 * around it. Where it watches nothing there the slice stays unwatched, so
 * systemd-oomd stops nothing it did not stop before; `liftCrew` can still
 * relieve a stall there. A call of its own, whose refusal leaves the ceiling
 * and the groups on; before systemd 250 a person's systemd takes the setting
 * and never tells systemd-oomd.
 *
 * The units are asked rather than `oomctl`: a systemd-oomd that started before
 * its bus policy loaded, as on a fresh install, never answers it, and each call
 * then waits 25 seconds.
 */
async function watchCrewPressure(
  host: CrewHost,
  env: NodeJS.ProcessEnv,
  managerGroup: string,
): Promise<void> {
  const units = ["-.slice", ...managerGroup.split("/").filter(Boolean)];
  const shown = await host.run(
    "systemctl",
    ["show", "--property=ManagedOOMMemoryPressure,ManagedOOMMemoryPressureLimit", "--", ...units],
    env,
  );
  const limit = shown.ok ? oomdPressureLimit(shown.out) : undefined;
  if (limit === undefined) return;
  // Never 0, which systemd reads as no limit of its own.
  const crewLimit = Math.max(1, Math.floor(limit * OOMD_LIMIT_SHARE));
  await host.run(
    "systemctl",
    [
      "--user",
      "set-property",
      "--runtime",
      CREW_SLICE,
      "ManagedOOMMemoryPressure=kill",
      `ManagedOOMMemoryPressureLimit=${crewLimit}%`,
    ],
    env,
  );
}

let appMost = 0;

/**
 * The most anonymous memory the app's own group held at any read so far.
 * Page cache from git and file reads in that group stays out: the kernel
 * reclaims it, yet `memory.peak` keeps it, which would lower the ceiling for good.
 */
function appMemory(host: CrewHost, appFolder: string | undefined): number {
  const anon = appFolder
    ? host.read(join(appFolder, "memory.stat"))?.match(/^anon (\d+)$/m)?.[1]
    : undefined;
  appMost = Math.max(appMost, anon ? Number(anon) : 0);
  return appMost;
}

type CrewGroupsOn = Extract<CrewGroups, { kind: "on" }>;
type SetSlice = (slice: string, properties: string[]) => Promise<boolean>;

/**
 * Whether slowing the crew has failed and starts at its ceiling for now
 * (`liftCrew`). The kernel's own figure answers, never what a set answered:
 * systemd can still apply one that ran past its time limit.
 */
export function crewLifted(groups: CrewGroupsOn, read: CrewHost["read"]): boolean {
  const high = read(join(groups.crewFolder, "memory.high"))?.trim();
  const max = numberIn(read(join(groups.crewFolder, "memory.max"))) ?? groups.ceilingBytes;
  return high === "max" || Number(high) >= max;
}

/**
 * A slice's memory limit: infinity where it has none, undefined where the kernel does
 * not say, as for a slice no program started in. Unlike an unlimited slice, a sub-page
 * limit that reads back as zero still needs taking off.
 */
export function sliceCapBytes(folder: string, read: CrewHost["read"]): number | undefined {
  const cap = read(join(folder, "memory.max"))?.trim();
  if (cap === "max") return Number.POSITIVE_INFINITY;
  return cap && /^\d+$/.test(cap) ? Number(cap) : undefined;
}

let setting: Promise<void> = Promise.resolve();

/**
 * A refresh, a lift and its end all set MemoryHigh. Serialize them so one
 * cannot restore an earlier slowing point while another is still writing.
 */
function setSlices(
  host: CrewHost,
  change: (groups: CrewGroupsOn, set: SetSlice) => Promise<void>,
): Promise<void> {
  const turn = setting.then(async () => {
    const groups = crewGroups();
    if (groups.kind !== "on") return;
    const env = { ...host.env, XDG_RUNTIME_DIR: groups.runtimeDir };
    await change(groups, async (slice, properties) => {
      const args = ["--user", "set-property", "--runtime", slice, ...properties];
      return (await host.run("systemctl", args, env)).ok;
    });
  });
  setting = turn.catch(() => undefined);
  return turn;
}

/**
 * Sizes the reserve again from the app's most memory so far: when the app has grown
 * past what the reserve allowed for, the crew's ceiling comes down. Never
 * raises it. Answers the ceiling now in force.
 */
export async function refreshCrewCeiling(
  host: CrewHost = localHost(),
): Promise<number | undefined> {
  await setSlices(host, async (groups, set) => {
    const next = crewCeiling(
      groups.totalBytes,
      appMemory(host, groups.appFolder),
      meminfo(host, "SwapTotal"),
    );
    if (next.reserveBytes < groups.reserveBytes + RESERVE_STEP_BYTES) return;
    const properties = crewSliceProperties(next, crewLifted(groups, host.read));
    if ((await set(CREW_SLICE, properties)) && current === groups) current = { ...groups, ...next };
  });
  return crewCeilingBytes();
}

/**
 * Ends a slowing that has failed (`CrewMemory`): the one task that holds the
 * most memory may hold no more than `taskMaxBytes`, set on its `reliefSlice`,
 * and the crew's slowing starts at its ceiling. At the task limit the kernel
 * can stop only that task's programs; at the crew ceiling it can still choose
 * across tasks.
 * Lifting the crew alone would let the kernel choose across every task, by
 * the memory a process maps: a small program filling an in-memory folder
 * maps none of it, so every task's model client would go before it.
 */
export async function liftCrew(
  slice: string,
  taskMaxBytes: number,
  host: CrewHost = localHost(),
): Promise<void> {
  await setSlices(host, async (groups, set) => {
    // A timed-out task write can land before the watch asks again. Never
    // loosen a cap or wait for the same write when the kernel confirms it.
    const relief = reliefSlice(slice);
    const cap = sliceCapBytes(join(groups.crewFolder, slice, relief), host.read);
    if (cap === undefined) return;
    if (cap > taskMaxBytes && !(await set(relief, [`MemoryMax=${taskMaxBytes}`]))) return;
    // Only a refresh owns the hard and swap limits. One may have landed while
    // systemd was applying the task cap.
    const ceiling = crewCeilingBytes();
    if (ceiling === undefined || !(await set(CREW_SLICE, [`MemoryHigh=${ceiling}`]))) return;
    console.info(
      `[crew-groups] slowing failed: ${slice} held to ${Math.round(taskMaxBytes / MIB)} MiB, the crew slowed from ${Math.round(ceiling / MIB)} MiB`,
    );
  });
}

/**
 * Slows the crew from 90% of its ceiling again, then takes the app's limits off
 * `slices`: the ones a lift set, or an app that quit during one left, since
 * systemd keeps them past the app. The crew first, always: systemd applies
 * sets in the order they came, so this undoes a lift it has yet to apply.
 */
export async function endLift(slices: string[], host: CrewHost = localHost()): Promise<void> {
  await setSlices(host, async (groups, set) => {
    if (!(await set(CREW_SLICE, [`MemoryHigh=${groups.highBytes}`]))) return;
    if (crewLifted(groups, host.read)) return;
    for (const slice of slices) await set(reliefSlice(slice), ["MemoryMax=infinity"]);
    console.info(`[crew-groups] slowing again from ${Math.round(groups.highBytes / MIB)} MiB`);
  });
}

function scopeArgs(slice: string, unit: string, oomPolicy: boolean): string[] {
  return [
    "--user",
    "--scope",
    "--quiet",
    "--collect",
    `--slice=${slice}`,
    `--unit=${unit}`,
    // A program the kernel stops leaves the rest of its scope running.
    ...(oomPolicy ? ["--property=OOMPolicy=continue"] : []),
    "--",
  ];
}

/** A program the app started in a task's group, for naming it when the system holds or stops it. */
export type CrewProgram = { owner: string; program: string; unit: string; started: number };

const MAX_LAUNCHED = 512;
const launched = new Map<string, CrewProgram>();

/** The programs started in groups, newest last, which the memory watch reads. */
export function crewPrograms(): CrewProgram[] {
  return [...launched.values()];
}

/** The memory watch forgets a program once its scope is gone and was read. */
export function forgetCrewProgram(unit: string): void {
  launched.delete(unit);
}

/**
 * The words that start `file args` in the task's group, or undefined where the
 * groups are off. `systemd-run` makes the scope, moves itself into it and execs
 * the program in its place. `runtimeDir` is where `systemd-run` reaches the
 * person's systemd, for a caller whose environment lacks `XDG_RUNTIME_DIR`.
 */
export function inTaskGroup(
  owner: string,
  program: string,
  file: string,
  args: readonly string[],
): { args: string[]; runtimeDir: string } | undefined {
  const groups = current;
  if (groups.kind !== "on") return undefined;
  const unit = `infinitary-task-${ownerWord(owner)}-${randomBytes(4).toString("hex")}`;
  if (launched.size >= MAX_LAUNCHED) {
    const oldest = launched.keys().next().value;
    if (oldest !== undefined) launched.delete(oldest);
  }
  launched.set(unit, { owner, program: program.slice(0, 200), unit, started: Date.now() });
  return {
    args: [
      groups.systemdRun,
      ...scopeArgs(reliefSlice(taskSlice(owner)), unit, groups.oomPolicy),
      file,
      ...args,
    ],
    runtimeDir: groups.runtimeDir,
  };
}

/** Where a task's slice and a program's scope sit in the cgroup file system. */
export function taskFolder(crewFolder: string, owner: string): string {
  return join(crewFolder, taskSlice(owner));
}

const TASK_SLICE = /^infinitary-crew-([A-Za-z0-9_]+)\.slice$/;

/** The tasks with a slice in the crew's folder, by the word their units carry (`ownerWord`). */
export async function sliceOwners(crewFolder: string): Promise<string[]> {
  const names = await readdir(crewFolder).catch(() => []);
  return names.flatMap((name) => TASK_SLICE.exec(name)?.[1] ?? []);
}

/**
 * Every program in the task's slice, however deep: one that detached, or
 * that made a group of its own inside, stays in it. Empty once the slice is
 * gone; null when it could not be read.
 */
export function slicePrograms(crewFolder: string, owner: string): Promise<number[] | null> {
  return groupPrograms(taskFolder(crewFolder, owner));
}

/** Every program in a cgroup folder, however deep, as `slicePrograms` answers it. */
export async function groupPrograms(group: string): Promise<number[] | null> {
  const pids: number[] = [];
  const walk = async (folder: string): Promise<void> => {
    const listed = await readFile(join(folder, "cgroup.procs"), "utf8");
    pids.push(...listed.split("\n").filter(Boolean).map(Number));
    for (const entry of await readdir(folder, { withFileTypes: true }))
      if (entry.isDirectory()) await walk(join(folder, entry.name)).catch(goneOnly);
  };
  try {
    await walk(group).catch(goneOnly);
    return pids;
  } catch {
    return null;
  }
}

/** A group systemd removed while it was read held no program any more. */
function goneOnly(error: unknown): void {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "ENOENT" && code !== "ENODEV") throw error;
}

/**
 * The task whose slice the program is in, by its word. The innermost one
 * counts: a crewmate that tests Infinitary itself has a crew inside its slice.
 */
export async function sliceOwnerOf(pid: number): Promise<string | undefined> {
  const path = await readFile(`/proc/${pid}/cgroup`, "utf8").catch(() => "");
  const words = path.split(/[/\n]/).flatMap((part) => TASK_SLICE.exec(part)?.[1] ?? []);
  return words.at(-1);
}

export function scopeFolder(crewFolder: string, program: CrewProgram): string {
  const relief = reliefSlice(taskSlice(program.owner));
  return join(taskFolder(crewFolder, program.owner), relief, `${program.unit}.scope`);
}
