import type { Held } from "./loadRunCalls";
import { descendsFrom, type ProcessReading } from "./processResources";

/**
 * A program that serves one of a run's programs over a connection. In a
 * container, `container` lists all of that container's programs, which count
 * for the run only when every one began after the run was admitted: an older
 * container is not the run's own.
 */
export type ServedBy = { client: number; server: number; container?: readonly number[] };

/** Finds what serves these programs (`usedServers`); null when it could not be read. */
export type FindServers = (clients: ReadonlySet<number>) => Promise<ServedBy[] | null>;

/** The runs a program is part of, each with its steps from that run's own group: one for each start or connection. */
type Known = { started: string; steps: Map<string, number> };

/** Reading every connection takes about a tenth of a second of processor time on a busy computer. */
const LOOK_MS = 10_000;
/** A run's first readings each look, so a short build through a warm daemon still finds it. */
const FIRST_READINGS = 4;

/**
 * Which running or waiting run each program belongs to, wherever it moved
 * (docs/heavy-runs.md, "Programs outside the group"). A program is a run's
 * from the first reading that shows it so until it ends, since a daemon loses
 * its parent once the build that started it exits.
 */
export class RunPrograms {
  private known = new Map<number, Known>();
  private readonly readings = new Map<string, number>();
  private lookedAt = -Infinity;
  private looking = false;
  private containerRuns = new Set<string>();

  constructor(private readonly find?: FindServers) {}

  /** The runs a container served since this was last asked. */
  takeContainerRuns(): string[] {
    const runs = [...this.containerRuns];
    this.containerRuns.clear();
    return runs;
  }

  /**
   * Each program's runs, the one the line counts it for first. A program of
   * runs that have all left the line has an empty list until it ends: its
   * memory is no longer theirs, nor growth another run may be credited with.
   */
  read(rows: readonly ProcessReading[], held: readonly Held[], at: number): Map<number, string[]> {
    const groups = new Map(held.map((run) => [run.pid, run.id]));
    const order = new Map(held.map((run, index) => [run.id, index]));
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const next = new Map<number, Known>();
    const knownOf = (row: ProcessReading): Known => {
      const read = next.get(row.pid);
      if (read) return read;
      const before = this.known.get(row.pid);
      const same = before?.started === row.started ? before : undefined;
      const known: Known = { started: row.started, steps: new Map(same?.steps) };
      next.set(row.pid, known);
      const group = groups.get(row.group);
      const parent = byPid.get(row.parent);
      if (group) known.steps.set(group, 0);
      else if (parent)
        for (const [run, steps] of knownOf(parent).steps)
          known.steps.set(run, Math.min(steps + 1, known.steps.get(run) ?? Infinity));
      return known;
    };
    const runs = new Map<number, string[]>();
    for (const row of rows) {
      const { steps } = knownOf(row);
      if (steps.size === 0) next.delete(row.pid);
      else
        runs.set(
          row.pid,
          [...steps.keys()]
            .filter((run) => order.has(run))
            .sort(
              (a, b) =>
                Number(groups.get(row.group) === b) - Number(groups.get(row.group) === a) ||
                (order.get(a) ?? 0) - (order.get(b) ?? 0),
            ),
        );
    }
    this.known = next;
    void this.look(byPid, held, at);
    return runs;
  }

  private async look(
    byPid: ReadonlyMap<number, ProcessReading>,
    held: readonly Held[],
    at: number,
  ): Promise<void> {
    const running = new Map(
      held.filter((run) => run.state === "running").map((run) => [run.id, run]),
    );
    for (const id of this.readings.keys()) if (!running.has(id)) this.readings.delete(id);
    if (!this.find || running.size === 0) return;
    let early = false;
    for (const id of running.keys()) {
      const count = (this.readings.get(id) ?? 0) + 1;
      this.readings.set(id, count);
      early ||= count <= FIRST_READINGS;
    }
    if (this.looking || (!early && at - this.lookedAt < LOOK_MS)) return;
    this.looking = true;
    this.lookedAt = at;
    try {
      const clients = new Set(
        [...this.known].flatMap(([pid, { steps }]) =>
          [...steps.keys()].some((run) => running.has(run)) ? [pid] : [],
        ),
      );
      for (const served of (await this.find(clients)) ?? []) this.use(served, byPid, running);
    } catch (error) {
      console.warn("[load] a run's servers could not be read", error);
    } finally {
      this.looking = false;
    }
  }

  private use(
    { client, server, container }: ServedBy,
    byPid: ReadonlyMap<number, ProcessReading>,
    running: ReadonlyMap<string, Held>,
  ): void {
    const row = byPid.get(server);
    // The run's own crewmate, reached back over a connection, is not its server.
    if (!row || row.exited || descendsFrom(client, server, byPid)) return;
    const known = this.known.get(server) ?? { started: row.started, steps: new Map() };
    if (known.started !== row.started) return;
    const nearest = Math.min(
      ...[...known.steps].flatMap(([run, steps]) => (running.has(run) ? [steps] : [])),
    );
    for (const [id, steps] of this.known.get(client)?.steps ?? []) {
      const run = running.get(id);
      if (run && container) this.containerRuns.add(id);
      if (!run || known.steps.has(id)) continue;
      // A Kotlin daemon two builds share calls back to both builds' daemons:
      // following it there would give each build the other's daemon.
      if (nearest < steps) continue;
      const since = run.admitted ?? Infinity;
      if (container?.some((pid) => (byPid.get(pid)?.bornMs ?? 0) < since)) continue;
      known.steps.set(id, steps + 1);
    }
    if (known.steps.size > 0) this.known.set(server, known);
  }
}
