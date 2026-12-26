import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "../helper/placedTasks";
import { crewmateJobEndWake, type JobExit } from "../jobs/jobManager";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { InboxStore } from "../storage/inboxStore";
import { JobStore } from "../storage/jobStore";
import { JobEnds, type JobRowStore, type Told } from "./conversationRules";

/**
 * The rule INF-8738 states (INF-8661's plan, part 9): a background job's
 * end reaches its crewmate exactly once across any restart of either
 * computer. Checked by a seeded property test over the real stores - the
 * home's `jobs` table and inbox, a computer's `jobs.json` - through the
 * real `JobEnds` on both sides, with the link between them, the clocks and
 * the stops and crashes generated. The link behaves as `HomeLink` does: a
 * request waits while the home is out of reach and is asked again on each
 * new connection until the home answers it, so an answer lost on the way
 * back means the home hears the request again; only this computer's own
 * stop, or a request's deadline, leaves it unanswered.
 */

const SEED = 0x8738;
const CASES = 300;
const STEPS = 40;

/** mulberry32: the same seed gives the same cases. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const HOME_TASKS = ["h1", "h2"];
const WORK_TASKS = ["t1", "t2"];

/**
 * A job's end as the home keeps it on its crewmate's lane, by the wake the
 * home's crew delivers (`CrewWatch.deliverJobEnd`; its own test,
 * crewSteer.inbox.test.ts, shows a live task's lane keeps it once).
 */
function hear(inbox: InboxStore, end: JobExit): Told {
  inbox.enqueueOnce(end.ownerId, crewmateJobEndWake(end));
  return "kept";
}

/** The ends each lane holds, by job id. */
function heard(db: AppDatabase): Map<string, number> {
  const inbox = new InboxStore(db);
  const counts = new Map<string, number>();
  for (const owner of [...HOME_TASKS, ...WORK_TASKS])
    for (const row of inbox.allFor(owner))
      if (row.facts?.kind === "job-exit")
        counts.set(row.facts.jobId, (counts.get(row.facts.jobId) ?? 0) + 1);
  return counts;
}

type Call = {
  end: JobExit;
  answer: (told: Told) => void;
};

/** One generated history of both computers, and what each job's end must come to. */
class World {
  readonly dir = scratchDir("infinitary-job-ends-");
  clock = 1_000;
  /** Jobs each crewmate's end is owed for (1), or none, since its client said it ended (0). */
  readonly owed = new Map<string, number>();
  private serial = 0;
  /** What happened, for a failing case's message. */
  readonly trace: string[] = [];

  homeUp = true;
  home: ReturnType<World["startHome"]>;
  /** Lets the home's start tell its next page of the last run's ends, while one waits. */
  homeTurn: (() => void) | undefined;
  /** Each run of the home: the rows its start found, and every end it told, in order. */
  readonly homeRuns: { found: string[]; told: string[] }[] = [];
  homeRunning = new Map<string, string>();

  workUp = true;
  work: ReturnType<World["startWork"]>;
  workRunning = new Map<string, string>();
  /** Requests waiting on the home's answer, each asked again on every new connection. */
  wire: Call[] = [];
  /** Requests a stopped run had already sent: the home may still hear each, and its answer goes nowhere. */
  inFlight: JobExit[] = [];

  constructor(
    readonly db: AppDatabase,
    private readonly random: () => number,
  ) {
    this.home = this.startHome();
    this.work = this.startWork();
  }

  private pick<T>(items: readonly T[]): T | undefined {
    return items.length === 0 ? undefined : items[Math.floor(this.random() * items.length)];
  }

  /**
   * The home's start tells the last run's ends as the app's does
   * (`recoverAtBoot`), a page per turn, here one end a page, with the
   * generated steps between pages; a stop between them abandons the rest.
   */
  private startHome(): { ends: JobEnds; store: JobStore; inbox: InboxStore } {
    const store = new JobStore(this.db);
    const inbox = new InboxStore(this.db);
    const run = { found: store.rows().map((row) => row.id), told: [] as string[] };
    this.homeRuns.push(run);
    const ends = new JobEnds({
      store,
      tell: (end) => {
        run.told.push(end.jobId);
        return hear(inbox, end);
      },
      now: () => this.clock,
    });
    this.homeTurn = undefined;
    void ends.recoverInTurns(
      () =>
        new Promise<void>((go) => {
          this.homeTurn = go;
        }),
      1,
    );
    return { ends, store, inbox };
  }

  /** The home's start tells its next page, if one waits. */
  homeNextTurn(): void {
    const go = this.homeTurn;
    if (!this.homeUp || !go) return;
    this.trace.push("home's next turn");
    this.homeTurn = undefined;
    go();
  }

  private startWork(): { ends: JobEnds; store: JobRowStore } {
    const tasks = new PlacedTasks(this.dir);
    // A task's folder exists while it is held there.
    for (const task of WORK_TASKS) tasks.writeState(task, tasks.state(task));
    const ends = new JobEnds({
      store: tasks.jobRowStore,
      tell: (end) =>
        new Promise<Told>((answer) => {
          this.wire.push({ end, answer });
        }),
      now: () => this.clock,
    });
    ends.recover();
    return { ends, store: tasks.jobRowStore };
  }

  private side(work: boolean) {
    return work
      ? { up: this.workUp, ends: this.work.ends, store: this.work.store, running: this.workRunning }
      : {
          up: this.homeUp,
          ends: this.home.ends,
          store: this.home.store,
          running: this.homeRunning,
        };
  }

  step(): void {
    this.clock += 1 + Math.floor(this.random() * 5_000);
    const work = this.random() < 0.5;
    const side = this.side(work);
    const owners = work ? WORK_TASKS : HOME_TASKS;
    const roll = this.random();
    if (roll < 0.16) {
      if (!side.up) return;
      // A shell job starts: `JobManager` keeps its row.
      const owner = this.pick(owners) as string;
      const id = `j${++this.serial}`;
      side.store.keep({ id, ownerId: owner, command: `pnpm job ${id}`, startedAt: this.clock });
      this.trace.push(`start ${id} for ${owner}`);
      side.running.set(id, owner);
      this.owed.set(id, 1);
    } else if (roll < 0.3) {
      const id = this.pick([...side.running.keys()]);
      if (!side.up || !id) return;
      const owner = side.running.get(id) as string;
      side.running.delete(id);
      this.trace.push(`exit ${id}`);
      side.ends.exited({
        jobId: id,
        ownerId: owner,
        command: `pnpm job ${id}`,
        exitCode: this.random() < 0.8 ? 0 : 1,
        durationMs: 10,
        tail: "done",
      });
    } else if (roll < 0.44) {
      if (!side.up) return;
      // The owner's Claude client names its background tasks now: some it
      // named before, some new; one it no longer names ended in its sight.
      const owner = this.pick(owners) as string;
      const before = [...side.ends.clientTasks(owner).values()];
      const kept = before.filter(() => this.random() < 0.6);
      const named = kept.map((row) => ({ id: row.id, description: row.command }));
      while (this.random() < 0.4) {
        const id = `c${++this.serial}`;
        named.push({ id, description: `task ${id}` });
      }
      // A source that names none changes nothing.
      const said = this.random() < 0.1 ? undefined : named;
      for (const task of said ?? []) if (!this.owed.has(task.id)) this.owed.set(task.id, 1);
      this.trace.push(
        `${owner}'s client names ${said ? said.map((task) => task.id).join(",") || "none" : "nothing"}`,
      );
      if (said) for (const row of before) if (!kept.includes(row)) this.owed.set(row.id, 0);
      side.ends.clientNamed(owner, said);
    } else if (roll < 0.5) {
      const owner = this.pick(owners) as string;
      if (!side.up) return;
      this.trace.push(`${owner}'s client ends`);
      side.ends.clientEnded(owner);
    } else if (roll < 0.66) {
      this.deliver();
    } else if (roll < 0.74) {
      this.homeNextTurn();
    } else if (roll < 0.76) {
      this.expire();
    } else if (roll < 0.86) {
      this.stop(work, this.random() < 0.5);
    } else {
      this.start(work);
    }
  }

  /**
   * The home hears one waiting request, if it runs. Its answer may be lost
   * as the connection drops: the request stays waiting, and the link asks
   * it again on the next connection.
   */
  deliver(lose = this.random() < 0.3): void {
    if (this.homeUp && this.inFlight.length > 0 && this.random() < 0.3) {
      const end = this.inFlight.shift() as JobExit;
      this.trace.push(`home hears ${end.jobId}, sent before a stop`);
      hear(this.home.inbox, end);
      return;
    }
    const call = this.pick(this.wire);
    if (!this.homeUp || !this.workUp || !call) return;
    this.trace.push(`home hears ${call.end.jobId}${lose ? ", answer lost" : ""}`);
    const told = hear(this.home.inbox, call.end);
    if (lose) return;
    this.wire.splice(this.wire.indexOf(call), 1);
    call.answer(told);
  }

  /** A request's deadline withdraws it unanswered (`SessionHostAsks.withDeadline`). */
  expire(): void {
    const call = this.pick(this.wire);
    if (!this.workUp || !call) return;
    this.trace.push(`${call.end.jobId} withdrawn by its deadline`);
    this.wire.splice(this.wire.indexOf(call), 1);
    call.answer("later");
  }

  /** A computer stops: by its own stop (`clean`), which marks what it kills, or by a crash. */
  stop(work: boolean, clean: boolean): void {
    const side = this.side(work);
    if (!side.up) return;
    this.trace.push(`${work ? "work" : "home"} ${clean ? "stops" : "crashes"}`);
    if (clean) {
      for (const owner of work ? WORK_TASKS : HOME_TASKS) side.ends.clientStopping(owner);
      for (const [id, owner] of side.running) side.store.markStopped(id, owner, this.clock);
    }
    side.running.clear();
    if (work) {
      this.workUp = false;
      // Every waiting request ends with its run: its own stop answers each
      // as unanswered, and a crash answers nothing. One already sent may
      // still reach the home.
      for (const call of this.wire.splice(0)) {
        if (this.random() < 0.5) this.inFlight.push(call.end);
        if (clean) call.answer("later");
      }
    } else {
      this.homeUp = false;
      this.homeTurn = undefined;
    }
  }

  start(work: boolean): void {
    if (work) {
      if (this.workUp) return;
      this.trace.push("work starts");
      this.workUp = true;
      this.work = this.startWork();
    } else {
      if (this.homeUp) return;
      this.trace.push("home starts");
      this.homeUp = true;
      this.home = this.startHome();
    }
  }

  /** Every job ends and both computers settle: what was owed is now heard. */
  async drain(): Promise<void> {
    this.start(false);
    this.start(true);
    for (const work of [false, true]) {
      const side = this.side(work);
      for (const id of [...side.running.keys()]) {
        const owner = side.running.get(id) as string;
        side.running.delete(id);
        side.ends.exited({
          jobId: id,
          ownerId: owner,
          command: `pnpm job ${id}`,
          exitCode: 0,
          durationMs: 1,
          tail: "",
        });
      }
      for (const owner of work ? WORK_TASKS : HOME_TASKS) side.ends.clientEnded(owner);
    }
    for (let round = 0; round < 50 && this.homeTurn; round++) {
      this.homeNextTurn();
      await new Promise((go) => setImmediate(go));
    }
    // What its deadline left unanswered goes at the work computer's next start.
    for (let round = 0; round < 50 && (this.wire.length > 0 || this.workRows() > 0); round++) {
      for (const end of this.inFlight.splice(0)) hear(this.home.inbox, end);
      while (this.wire.length > 0) this.deliver(false);
      await new Promise((go) => setImmediate(go));
      if (this.wire.length === 0 && this.workRows() > 0) {
        this.stop(true, false);
        this.start(true);
      }
    }
  }

  workRows(): number {
    return this.work.store.rows().length;
  }

  /** The next case starts from nothing kept on either computer. */
  close(): void {
    this.db.exec("DELETE FROM jobs; DELETE FROM inbox; DELETE FROM inbox_once;");
    rmSync(this.dir, { recursive: true, force: true });
  }
}

describe("a background job's end", () => {
  const worlds: World[] = [];
  afterEach(() => {
    for (const world of worlds.splice(0)) world.close();
  });

  it(`reaches its crewmate exactly once across any restart of either computer (seed ${SEED}, ${CASES} cases)`, async () => {
    const random = seeded(SEED);
    // One database for every case (opening one runs every migration), emptied between them.
    const db = openInMemoryDatabase();
    for (let at = 0; at < CASES; at++) {
      const world = new World(db, random);
      worlds.push(world);
      for (let step = 0; step < STEPS; step++) {
        world.step();
        // Answers land between steps, as the event loop lands them.
        await new Promise((go) => setImmediate(go));
      }
      await world.drain();
      const counts = heard(world.db);
      const wrong = [...world.owed]
        .filter(([id, owed]) => (counts.get(id) ?? 0) !== owed)
        .map(([id, owed]) => `${id}: owed ${owed}, heard ${counts.get(id) ?? 0}`);
      expect(wrong, `case ${at}: ${world.trace.join("; ")}`).toEqual([]);
      // Each run of the home told the rows its start found first, oldest
      // first, whatever this run saw meanwhile (INF-17511's ask).
      for (const run of world.homeRuns) {
        const found = run.told.slice(0, run.found.length);
        expect(found, `case ${at}: ${world.trace.join("; ")}`).toEqual(
          run.found.slice(0, found.length),
        );
      }
      // Nothing is left to tell on either computer.
      expect(world.home.store.rows(), `case ${at}`).toEqual([]);
      expect(world.work.store.rows(), `case ${at}: ${world.trace.join("; ")}`).toEqual([]);
      world.close();
      worlds.pop();
    }
  }, 60_000);
});
