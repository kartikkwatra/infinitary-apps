import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { LeftProgram } from "@shared/leftoverPrograms";
import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import { cutText } from "@shared/textCut";
import { crewGroupsSettled, sliceOwnerOf, slicePrograms } from "../crewGroups";
import { hostEnv } from "../hostEnv";
import { type FolderHolder, findFolderHolders, sharedOnLinux } from "../placed/folderHolders";
import { descendsFrom, readProcesses } from "../placed/processResources";
import { prefixesOf } from "../placed/workingFolders";
import { readKept } from "./leftBehind";

/**
 * The programs of a closed task's own group (docs/leftover-programs.md, "A
 * task's own group"): on Linux with crew groups on, everything a task starts
 * stays in its systemd slice, detached or not and wherever it works, so the
 * slice names a program's task without a guess. Which of them may still be
 * needed is read from their connections; everything else is the close's to end.
 * Elsewhere there is no slice, and the close ends folder holders alone.
 */

const exec = promisify(execFile);

/** One end of an established connection held by programs of this computer. */
export type ConnectionEnd = {
  pids: readonly number[];
  /** Who holds the other end; empty when it is another computer's or another user's. */
  peers: readonly number[];
  /** Whether this end is the one that was connected to. */
  inbound: boolean;
  /** Whether the other end is a display server's: a program with a window. */
  display: boolean;
  /** Where a TCP connection's other end is, when no holder of it could be read. */
  to?: string;
};

const pidsIn = (users: string | undefined): number[] =>
  [...(users ?? "").matchAll(/",pid=(\d+),fd=/g)].map((match) => Number(match[1]));

/** Java's sockets name IPv4 peers in IPv6 form, and a bound device rides on the address. */
const plainAddress = (address: string): string =>
  address.replace(/^\[::ffff:([\d.]+)\]/, "$1").replace(/%[^:\]]+/, "");

const portOf = (address: string): string => address.slice(address.lastIndexOf(":") + 1);

const TCP_ROW = /^(\S+)\s+\d+\s+\d+\s+(\S+)\s+(\S+)(?:\s+users:\((.*)\))?\s*$/;
const UNIX_ROW = /^\S+\s+(\S+)\s+\d+\s+\d+\s+(.*?)\s+(\d+)\s+\S+\s+(\d+)(?:\s+users:\((.*)\))?\s*$/;
const DISPLAY = /(?:^|\/)wayland-\d+$|\.X11-unix\/X\d+$/;

/** The established connections in `ss -Htanp` and `ss -Hxap`. */
export function connectionsFromSs(tcp: string, unix: string): ConnectionEnd[] {
  const tcpRows = tcp.split("\n").flatMap((line) => {
    const [, state, local, peer, users] = TCP_ROW.exec(line) ?? [];
    return state && local && peer
      ? [{ state, local: plainAddress(local), peer: plainAddress(peer), pids: pidsIn(users) }]
      : [];
  });
  const listening = new Set(
    tcpRows.filter((row) => row.state === "LISTEN").map((row) => portOf(row.local)),
  );
  const tcpEnds = new Map(tcpRows.map((row) => [`${row.local} ${row.peer}`, row.pids]));
  const unixRows = unix.split("\n").flatMap((line) => {
    const [, state, name = "*", inode, peer, users] = UNIX_ROW.exec(line) ?? [];
    return state && inode && peer ? [{ state, name, inode, peer, pids: pidsIn(users) }] : [];
  });
  const served = new Set(unixRows.filter((row) => row.state === "LISTEN").map((row) => row.name));
  const unixEnds = new Map(unixRows.map((row) => [row.inode, row]));
  return [
    ...tcpRows
      .filter((row) => row.state === "ESTAB")
      .map((row) => {
        const peers = tcpEnds.get(`${row.peer} ${row.local}`) ?? [];
        return {
          pids: row.pids,
          peers,
          inbound: listening.has(portOf(row.local)),
          display: false,
          ...(peers.length === 0 ? { to: row.peer } : {}),
        };
      }),
    ...unixRows
      .filter((row) => row.state === "ESTAB")
      .map((row) => ({
        pids: row.pids,
        peers: unixEnds.get(row.peer)?.pids ?? [],
        inbound: served.has(row.name),
        display: DISPLAY.test(unixEnds.get(row.peer)?.name ?? ""),
      })),
  ];
}

export async function readConnections(): Promise<ConnectionEnd[] | null> {
  const list = (args: string[]) =>
    exec("ss", args, {
      env: hostEnv({ LC_ALL: "C" }),
      encoding: "utf8",
      timeout: RESOURCE_READ_TIMEOUT_MS * 4,
      maxBuffer: 64 * 1024 * 1024,
    });
  try {
    const [tcp, unix] = await Promise.all([list(["-Htanp"]), list(["-Hxap"])]);
    return connectionsFromSs(tcp.stdout, unix.stdout);
  } catch {
    return null;
  }
}

/** The programs tied to `pid` by birth or by a connection inside the group. */
function tiedTo(pid: number, ties: ReadonlyMap<number, ReadonlySet<number>>): Set<number> {
  const found = new Set([pid]);
  for (const next of found) for (const tied of ties.get(next) ?? []) found.add(tied);
  return found;
}

/** The strongest reason first: a program keeps the first that reaches it. */
const WHYS = ["job", "task", "window", "connected", "unchecked"] as const;

export type GroupSweep = {
  /** The tasks whose groups the close ends: its own, and those whose work it carried on. */
  owners: readonly string[];
  /** Whether a task, by its id, is still open. */
  isOpen: (task: string) => boolean;
  /** The kept folders of the jobs that go on past the close. */
  keptFolders: readonly string[];
  /** The task's own folders: a machine that writes only there is its own, any other may be shared. */
  folders?: readonly string[];
  appPid?: number;
  /** The task whose group a program is in; read from the system when absent. */
  ownerOf?: (pid: number) => Promise<string | undefined>;
  /** How long a lone connection from outside gets to close before it counts. */
  settleMs?: number;
};

export type GroupPrograms = {
  /** Nothing says these are needed. */
  end: FolderHolder[];
  left: LeftProgram[];
  /** The kept jobs' own programs, which their Kept running line already names. */
  jobs: FolderHolder[];
};

/** A closed browser's idle connections go within a server's usual five-second keep-alive. */
const SETTLE_MS = 6000;

/**
 * Sorts the groups' programs into those to end and those left, or null when
 * a group could not be read. A program is left with every program tied to
 * it, so a build daemon keeps the compiler it works through.
 */
export async function taskGroupPrograms(input: GroupSweep): Promise<GroupPrograms | null> {
  const first = await readGroup(input);
  if (!first?.left.some((program) => program.why === "connected")) return first;
  await new Promise((resolve) => setTimeout(resolve, input.settleMs ?? SETTLE_MS));
  return readGroup(input);
}

/** The programs still running in a closed task's group that its kept file does not name yet. */
export async function closedGroupPrograms(
  input: GroupSweep,
  taskFolder: string,
): Promise<LeftProgram[]> {
  const found = await taskGroupPrograms({ ...input, settleMs: 0 });
  const known = new Set(
    readKept(taskFolder).programs.map(({ pid, started }) => `${pid} ${started}`),
  );
  return [
    ...(found?.left ?? []),
    ...(found?.end ?? []).map((program) => ({ ...program, why: "closed" as const })),
  ].filter(({ pid, started }) => !known.has(`${pid} ${started}`));
}

async function readGroup(input: GroupSweep): Promise<GroupPrograms | null> {
  const none: GroupPrograms = { end: [], left: [], jobs: [] };
  const groups = await crewGroupsSettled();
  if (groups.kind !== "on") return none;
  const listed = await Promise.all(
    input.owners.map((owner) => slicePrograms(groups.crewFolder, owner)),
  );
  if (listed.includes(null)) return null;
  const members = new Set(listed.flatMap((pids) => pids ?? []));
  if (members.size === 0) return none;
  const rows = await readProcesses();
  if (!rows) return null;
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const appPid = input.appPid ?? process.pid;
  const inApp = (pid: number) => pid === appPid || descendsFrom(pid, appPid, byPid) === true;
  const group = rows.filter((row) => members.has(row.pid) && !row.exited && !inApp(row.pid));
  if (group.length === 0) return none;
  const pids = new Set(group.map((row) => row.pid));
  const named = await Promise.all(
    group.map(async (row): Promise<FolderHolder> => {
      const name = await readFile(`/proc/${row.pid}/comm`, "utf8").catch(() => "");
      return { pid: row.pid, started: row.started, name: cutText(name.trim(), 64) };
    }),
  );

  const needed = new Map<(typeof WHYS)[number], Set<number>>(WHYS.map((why) => [why, new Set()]));
  const jobs = await Promise.all(
    input.keptFolders.map((folder) => findFolderHolders([folder], { appPid })),
  );
  for (const reading of jobs)
    if (reading.status === "checked")
      for (const { pid } of reading.holders) if (pids.has(pid)) needed.get("job")?.add(pid);
  // A job with no program in its kept folder may be any program of the group.
  const jobUnplaced = jobs.some(
    (reading) => reading.status !== "checked" || reading.holders.length === 0,
  );

  const connections = await readConnections();
  const ties = new Map<number, Set<number>>();
  const tie = (one: number, other: number) => {
    if (!pids.has(one) || !pids.has(other)) return;
    ties.set(one, (ties.get(one) ?? new Set()).add(other));
    ties.set(other, (ties.get(other) ?? new Set()).add(one));
  };
  for (const row of group) tie(row.pid, row.parent);
  for (const end of connections ?? []) {
    const mine = end.pids.filter((pid) => pids.has(pid));
    if (mine.length === 0) continue;
    for (const pid of mine) for (const peer of end.peers) tie(pid, peer);
    if (end.peers.some((pid) => pids.has(pid))) continue;
    const owners = await Promise.all(end.peers.map(input.ownerOf ?? sliceOwnerOf));
    const why = owners.some(
      (owner) => owner !== undefined && !input.owners.includes(owner) && input.isOpen(owner),
    )
      ? "task"
      : end.inbound
        ? "connected"
        : end.display && !end.peers.some(inApp)
          ? "window"
          : undefined;
    if (why) for (const pid of mine) needed.get(why)?.add(pid);
  }

  // What else a shared machine runs cannot be told from here, so it stays with its containers.
  const prefixes = await prefixesOf(input.folders ?? []);
  for (const { pid, name } of named)
    if (await sharedOnLinux(pid, name, prefixes)) needed.get("unchecked")?.add(pid);

  const whyOf = new Map<number, (typeof WHYS)[number]>();
  for (const why of WHYS)
    for (const pid of needed.get(why) ?? [])
      for (const tied of tiedTo(pid, ties)) if (!whyOf.has(tied)) whyOf.set(tied, why);
  const sorted: GroupPrograms = { end: [], left: [], jobs: [] };
  for (const program of named) {
    const why = whyOf.get(program.pid);
    if (why === "job") sorted.jobs.push(program);
    else if (why) sorted.left.push({ ...program, why });
    else if (!connections) sorted.left.push({ ...program, why: "unchecked" });
    else if (jobUnplaced) sorted.left.push({ ...program, why: "kept-job" });
    else sorted.end.push(program);
  }
  return sorted;
}
