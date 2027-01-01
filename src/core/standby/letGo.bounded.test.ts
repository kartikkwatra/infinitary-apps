import { mkdirSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  STANDBY_APPLY_ORDER,
  STANDBY_FULL_ORDER,
  STANDBY_HELLO_ORDER,
  STANDBY_LACKS_ORDER,
  type StandbyView,
} from "@shared/standby";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { StandbyStream } from "./stream";
import type { WatchHeard } from "./watchThread";

// INF-23465 (outside issue #3610): once full copies had failed for a while and
// one succeeded, the home let go of every waiting change in one turn and the
// app answered nothing for seconds to minutes. Two rules, over the home's real
// stream, database and files (docs/devices.md, "One numbered stream"):
// - letting go of waiting changes, for whatever reason, leaves the main thread
//   its turns;
// - a kept change goes only once no copy still needs it.
// The test stands in for the computers' answers, the system's watch and a full disk.

const watching = vi.hoisted(() => ({ heard: null as WatchHeard | null }));
vi.mock("./watchThread", async (load) => ({
  ...(await load<typeof import("./watchThread")>()),
  watchHere: (_places: unknown, _ignored: unknown, heard: WatchHeard) => {
    watching.heard = heard;
    return () => {};
  },
}));

/** While full, the disk takes no new file, as one with no room left. */
const disk = vi.hoisted(() => ({ full: false, refused: 0 }));
vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  const writeFileSync = ((...args: Parameters<typeof actual.writeFileSync>) => {
    if (disk.full) {
      disk.refused += 1;
      throw new Error("ENOSPC: no space left on device");
    }
    return actual.writeFileSync(...args);
  }) as typeof actual.writeFileSync;
  return { ...actual, writeFileSync };
});

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0).reverse()) close();
});

type Computer = {
  id: string;
  reach: boolean;
  /** Each full copy fails there as it is put in place. */
  failing: boolean;
  stream: string | null;
  seq: number;
  fulls: number;
};

function home(ids: string[]) {
  const userData = scratchDir("infinitary-standby-let-go-");
  const stagingDir = join(scratchDir("infinitary-standby-let-go-staging-"), "standby-stream");
  const db = new Database(join(userData, "firstmate.db"));
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)");
  const insert = db.prepare("INSERT INTO notes (text) VALUES (?)");
  const task = join(userData, "crewmates", "t1");
  mkdirSync(task, { recursive: true });
  const computers = ids.map(
    (id): Computer => ({ id, reach: true, failing: false, stream: null, seq: 0, fulls: 0 }),
  );
  const there = (id: string) => computers.find((each) => each.id === id);
  const listeners = new Set<(id: string) => void>();
  const logged: string[] = [];
  /** Each full copy taken by a computer whose copy already followed that stream. */
  const needless: string[] = [];
  let views: StandbyView[] = [];
  const s = new StandbyStream({
    userData,
    claudeDir: null,
    stagingDir,
    watchApart: false,
    pagesDatabases: () => [{ path: "firstmate.db", connection: () => db }],
    inReach: (id) => there(id)?.reach ?? false,
    speaksCopy: (id) => there(id)?.reach ?? false,
    onReach: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (next) => {
      views = next;
    },
    log: (line) => logged.push(line),
    ask: async (id, channel, args) => {
      const copy = there(id);
      if (!copy) throw new Error(`no computer ${id}`);
      const [order] = args as [Record<string, unknown>];
      if (channel === STANDBY_HELLO_ORDER)
        return { stream: copy.stream, seq: copy.seq, at: copy.stream ? 1 : null };
      if (channel === STANDBY_LACKS_ORDER) return { lacks: [] };
      if (channel === STANDBY_FULL_ORDER) {
        copy.fulls += 1;
        if (copy.failing) throw new Error("the full copy could not be put in place");
        if (copy.stream === order.stream) needless.push(id);
        copy.stream = order.stream as string;
        copy.seq = order.seq as number;
        return { ok: true };
      }
      if (channel === STANDBY_APPLY_ORDER) {
        if (copy.stream !== order.stream || copy.seq !== order.from)
          return { ok: false, stream: copy.stream, seq: copy.seq };
        copy.seq = order.through as number;
        return { ok: true, stream: copy.stream, seq: copy.seq };
      }
      return { ok: true };
    },
  });
  opened.push(
    () => s.dispose(),
    () => db.close(),
  );
  return {
    s,
    task,
    stagingDir,
    computers,
    logged,
    needless,
    save: () => {
      insert.run("a note");
      s.flush();
    },
    /** A save the home cannot keep on its disk, which starts the stream anew. */
    loseSave: () => {
      disk.full = true;
      disk.refused = 0;
      try {
        insert.run("a note not kept");
        s.flush();
      } finally {
        disk.full = false;
      }
      if (!disk.refused) throw new Error("the home kept a save on a full disk");
    },
    /** Each computer is heard as come into reach or gone, which also ends a wait after a failure. */
    hear: () => {
      for (const { id } of computers) for (const listener of listeners) listener(id);
    },
    inSync: () =>
      views.length === computers.length && views.every((view) => view.state === "in-sync"),
  };
}

/** Every kept change on the home's disk, on its way out or not; a folder that goes while it is read holds none. */
function keptOnDisk(dir: string): number {
  let kept = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) kept += keptOnDisk(join(dir, entry.name));
      else if (!/\.(db|file|pack)(-\w+)?$/.test(entry.name)) kept += 1;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return kept;
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

vi.setConfig({ testTimeout: 60_000 });

describe("letting go of the changes that wait for a copy", () => {
  const DATABASE_CHANGES = 2_000;
  const FILE_CHANGES = 100_000;
  /** The line the freeze journey holds the main thread to (docs/testing.md), as its own work, which a busy host does not stretch. */
  const LONGEST_TURN_MS = 250;
  /** Far below the queue and far above the one or two removals that end between two turns. */
  const MOST_REMOVED_A_TURN = 50;

  /** A home whose only copy failed every full copy while changes that keep a file and changes that keep none queued. */
  async function longQueue(fileChanges: number) {
    const at = home(["one"]);
    const [one] = at.computers;
    if (!one) throw new Error("no computer");
    // The record's size bounds the queue, so it is larger than all that waits; nothing is written to disk for it.
    writeFileSync(join(at.task, "large.bin"), "");
    truncateSync(join(at.task, "large.bin"), 256 * 1024 * 1024);
    const files = Array.from({ length: 1_000 }, (_, index) => join(at.task, `${index}.txt`));
    for (const file of files) writeFileSync(file, "a line\n");
    one.failing = true;
    at.s.start();
    at.s.name("one", true);
    await vi.waitFor(() => expect(one.fulls).toBeGreaterThan(0), { interval: 10 });
    for (let index = 0; index < DATABASE_CHANGES; index++) at.save();
    const { heard } = watching;
    if (!heard) throw new Error("the home does not listen to the stand-in watch");
    for (let index = 0; index < fileChanges; index += files.length) {
      heard.touched(files);
      await turn();
    }
    expect(keptOnDisk(at.stagingDir)).toBe(DATABASE_CHANGES);
    return { at, one };
  }

  /** Runs `act` and watches every turn until no kept change is left on disk. */
  async function watchTurns(stagingDir: string, act: () => void) {
    let longestMs = 0;
    let mostRemoved = 0;
    let left = keptOnDisk(stagingDir);
    let since = process.threadCpuUsage();
    act();
    while (left > 0) {
      await turn();
      const { user, system } = process.threadCpuUsage(since);
      longestMs = Math.max(longestMs, (user + system) / 1_000);
      const now = keptOnDisk(stagingDir);
      mostRemoved = Math.max(mostRemoved, left - now);
      left = now;
      since = process.threadCpuUsage();
    }
    return { longestMs, mostRemoved };
  }

  it("a full copy that succeeds after many failed leaves the main thread its turns while the queue goes", async () => {
    const { at, one } = await longQueue(FILE_CHANGES);
    const { longestMs, mostRemoved } = await watchTurns(at.stagingDir, () => {
      one.failing = false;
      at.hear();
    });
    expect(mostRemoved).toBeLessThan(MOST_REMOVED_A_TURN);
    expect(longestMs).toBeLessThan(LONGEST_TURN_MS);
    await vi.waitFor(() => expect(at.inSync()).toBe(true), { interval: 10 });
  });

  it.each([
    ["the failing copy is turned off", (at: ReturnType<typeof home>) => at.s.name("one", false)],
    ["the stream begins anew", (at: ReturnType<typeof home>) => at.loseSave()],
  ])("when %s, the kept changes go over many turns", async (_when, act) => {
    const { at } = await longQueue(0);
    const { mostRemoved } = await watchTurns(at.stagingDir, () => act(at));
    expect(mostRemoved).toBeLessThan(MOST_REMOVED_A_TURN);
  });

  it("what a stop left is gone after the next start with no copy named, a staged copy at once", async () => {
    const at = home([]);
    for (const folder of ["log", "going-left"]) {
      mkdirSync(join(at.stagingDir, folder), { recursive: true });
      writeFileSync(join(at.stagingDir, folder, "1"), "pages");
    }
    // Windows refuses a read-only staged copy to any but the removal done at once (issue #2801).
    mkdirSync(join(at.stagingDir, "now"));
    writeFileSync(join(at.stagingDir, "now", "a.pack"), "pack", { mode: 0o444 });
    at.s.start();
    expect(readdirSync(at.stagingDir)).not.toContain("now");
    await vi.waitFor(() => expect(readdirSync(at.stagingDir)).toEqual([]), { interval: 10 });
  });
});

describe("a kept change another copy still needs", () => {
  const BOUND = 3;
  const STEPS = ["save", "reach one", "reach two", "name one", "name two", "lose"] as const;
  type Step = (typeof STEPS)[number];

  const orders = (length: number): Step[][] =>
    length === 0
      ? [[]]
      : orders(length - 1).flatMap((order) => STEPS.map((step) => [...order, step]));

  it(`is there when that copy takes it, for every order of up to ${BOUND} steps, all in one turn or a turn apart`, async () => {
    const at = home(["one", "two"]);
    at.s.start();
    const play = (step: Step) => {
      if (step === "save") return at.save();
      // With no copy named there is no stream to lose.
      if (step === "lose") return at.s.named().length ? at.loseSave() : undefined;
      const [what, id] = step.split(" ") as ["reach" | "name", string];
      const computer = at.computers.find((each) => each.id === id);
      if (!computer) throw new Error(`no computer ${id}`);
      if (what === "name") {
        // Turned off, a copy is dropped, and nothing is kept for it any more.
        computer.stream = null;
        return at.s.name(id, !at.s.named().includes(id));
      }
      computer.reach = !computer.reach;
      at.hear();
    };
    /** Both computers named, in reach and caught up, with nothing kept any more. */
    const settle = async (label: string) => {
      for (const computer of at.computers) {
        computer.reach = true;
        at.s.name(computer.id, true);
      }
      at.hear();
      await vi.waitFor(
        () => {
          // A step may have cut an order short, which the stream waits seconds after.
          if (!at.inSync()) at.hear();
          expect(at.inSync(), `in sync after ${label}`).toBe(true);
          expect(keptOnDisk(at.stagingDir), `kept after ${label}`).toBe(0);
        },
        { interval: 1 },
      );
      expect(at.needless, `a copy that could follow was taken whole after ${label}`).toEqual([]);
      expect(
        at.logged.filter((line) => line.includes("ENOENT")),
        `a kept change was gone after ${label}`,
      ).toEqual([]);
      at.logged.length = 0;
    };
    await settle("the start");
    for (const order of Array.from({ length: BOUND }, (_, index) => orders(index + 1)).flat())
      for (const apart of [false, true]) {
        at.save();
        for (const step of order) {
          play(step);
          if (apart) await turn();
        }
        at.save();
        await settle(`${order.join(", ")}${apart ? ", a turn apart" : ""}`);
      }
  });
});
