import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RecordReadEngine } from "../recordReads/recordEngine";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { CardStore } from "./cardStore";
import { openCheckedDatabase, openDatabase } from "./db";
import {
  createQueryIndexes,
  findPendingQueryIndexes,
  hasQueryIndex,
  indexedBy,
  schedulePendingQueryIndexes,
} from "./queryIndexes";
import { tasksWithPendingAwayCopies } from "./savedWork";
import { TaskEventStore } from "./taskEventStore";

// INF-9443 / INF-9464: build new or changed optional query indexes after the
// core starts running instead of inside database open, while keeping every
// INDEXED BY read working during the brief window before the build finishes.

describe("deferred query indexes", () => {
  it("skips building missing or outdated indexes during deferred open and keeps reads working", () => {
    const dir = scratchDir("inf-defer-indexes-");
    const setup = openDatabase(dir);
    let now = 1_000;
    const tasks = new TaskService({ db: setup, strict: true, now: () => ++now });
    const cards = new CardStore(setup);
    cards.upsert({
      id: "card-1",
      author: "firstmate",
      priority: 0,
      title: "Origin card",
      meta: "firstmate",
      body: "<p>Body.</p>",
      actions: [],
      status: "ready",
      createdAt: ++now,
    });
    const reply = cards.appendMessage({
      cardId: "card-1",
      who: "captain",
      text: "start from card reply",
      at: ++now,
    });
    seedTask(tasks, { id: "t-1", title: "Origin task", status: "idle" });
    tasks.capture.recordStartedFromCard("t-1", { cardId: "card-1", reply: reply.id });
    // Simulate an upgrade from an older build: outdated task_events_origin + missing task_events_stop_line.
    setup.exec("DROP INDEX task_events_origin");
    setup.exec(
      `CREATE INDEX task_events_origin ON task_events (task_id, at, id)
       WHERE (kind = 'ask' OR (kind = 'note'
         AND CASE WHEN json_valid(data_json) THEN json_type(data_json, '$.origin') END = 'object'))`,
    );
    setup.exec("DROP INDEX task_events_stop_line");
    setup.close();

    const db = openCheckedDatabase(dir, undefined, { deferQueryIndexes: true });
    try {
      const pending = findPendingQueryIndexes(db);
      expect(pending.create.map((def) => def.name)).toEqual([
        "task_events_origin",
        "task_events_stop_line",
      ]);
      // Only missing/outdated indexes are deferred; unchanged indexes stay active immediately.
      expect(hasQueryIndex(db, "task_events_origin")).toBe(false);
      expect(hasQueryIndex(db, "task_events_stop_line")).toBe(false);
      expect(hasQueryIndex(db, "task_events_restart_outcome")).toBe(true);
      expect(indexedBy(db, "task_events_origin")).toBe("");
      expect(indexedBy(db, "task_events_restart_outcome")).toBe(
        "INDEXED BY task_events_restart_outcome",
      );

      // Reads whose indexes are pending fall back cleanly without throwing.
      const events = new TaskEventStore(db);
      const originEvents = events.listOriginEvents("t-1");
      expect(originEvents.some((event) => event.kind === "note")).toBe(true);
      expect(events.latestStopLine("t-1")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  /** INF-20701: boot can find abandoned return staging before optional indexes have been built. */
  it("reads only tasks with pending away copies before and after their query index is available", () => {
    const dir = scratchDir("inf-defer-away-copies-");
    const setup = openDatabase(dir);
    const now = Date.UTC(2026, 11, 1);
    const tasks = new TaskService({ db: setup, strict: true, now: () => now });
    for (const id of ["pending", "removed", "no-copy"]) {
      seedTask(tasks, { id, title: `Move ${id}`, status: "idle" });
    }
    const copy = { from: "studio", head: "405a65fb7519517f1fdf73bdb6ac5bcbf1cf22aa", at: now - 2 };
    tasks.placement.setAwayCopies("pending", [copy]);
    tasks.placement.setAwayCopies("removed", [{ ...copy, kept: { at: now - 1, removed: now } }]);
    setup.exec("DROP INDEX task_placement_requests_away_copies");
    setup.close();

    const db = openCheckedDatabase(dir, undefined, { deferQueryIndexes: true });
    try {
      expect(hasQueryIndex(db, "task_placement_requests_away_copies")).toBe(false);
      expect(tasksWithPendingAwayCopies(db)).toEqual(["pending"]);
      createQueryIndexes(db);
      expect(hasQueryIndex(db, "task_placement_requests_away_copies")).toBe(true);
      expect(tasksWithPendingAwayCopies(db)).toEqual(["pending"]);
    } finally {
      db.close();
    }
  });

  it("warms tables, builds pending indexes after start, drops obsolete ones, and logs completion", async () => {
    const dir = scratchDir("inf-defer-schedule-");
    const setup = openDatabase(dir);
    const tasks = new TaskService({ db: setup, strict: true, now: () => 2_000 });
    seedTask(tasks, { id: "t-warm", title: "Warm task", status: "idle" });
    setup.exec("DROP INDEX task_events_stop_line");
    setup.exec("CREATE INDEX task_contracts_issue ON tasks (id)");
    setup.close();

    const db = openCheckedDatabase(dir, undefined, { deferQueryIndexes: true });
    try {
      const engine = new RecordReadEngine(db);
      const warmed: string[] = [];
      const logs: string[] = [];
      const cancel = schedulePendingQueryIndexes({
        db,
        warmTable: async (table, afterRowid, limit) => {
          warmed.push(`${table}:${afterRowid}`);
          const [answer] = engine.batch([
            { id: 1, request: { kind: "warmTable", input: { table, afterRowid, limit } } },
          ]);
          if (answer?.type === "answer" && "nextRowid" in answer.answer) {
            return answer.answer.nextRowid;
          }
          return null;
        },
        log: (line) => logs.push(line),
      });

      // Deferred work has not run synchronously before the event loop yields.
      expect(hasQueryIndex(db, "task_events_stop_line")).toBe(false);

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5_000;
        const poll = () => {
          if (logs.length > 0) return resolve();
          if (Date.now() > deadline)
            return reject(new Error("timed out waiting for deferred index"));
          setTimeout(poll, 10);
        };
        poll();
      });
      cancel();

      expect(warmed[0]).toBe("task_events:0");
      expect(hasQueryIndex(db, "task_events_stop_line")).toBe(true);
      expect(findPendingQueryIndexes(db)).toEqual({ create: [], drop: [] });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatch(
        /^\[start\] deferred query indexes \(task_events_stop_line\): warmed \d+ ms, built \d+ ms$/,
      );
    } finally {
      db.close();
    }
  });

  it("cancels scheduled index builds cleanly on dispose", async () => {
    const dir = scratchDir("inf-defer-cancel-");
    const setup = openDatabase(dir);
    setup.exec("DROP INDEX task_events_stop_line");
    setup.close();

    const db = openCheckedDatabase(dir, undefined, { deferQueryIndexes: true });
    try {
      const logs: string[] = [];
      const cancel = schedulePendingQueryIndexes({
        db,
        log: (line) => logs.push(line),
      });
      cancel();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(hasQueryIndex(db, "task_events_stop_line")).toBe(false);
      expect(logs).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("reports nothing pending once createQueryIndexes has run", () => {
    const dir = scratchDir("inf-defer-current-");
    const db = openDatabase(dir);
    try {
      createQueryIndexes(db);
      expect(findPendingQueryIndexes(db)).toEqual({ create: [], drop: [] });
    } finally {
      db.close();
    }
  });
});
