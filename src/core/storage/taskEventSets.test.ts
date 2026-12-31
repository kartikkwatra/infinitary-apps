import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { RecordReadEngine } from "../recordReads/recordEngine";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { AppDatabase } from "./db";
import { openCheckedDatabase, openDatabase } from "./db";
import {
  fillTaskEventSets,
  scheduleTaskEventSets,
  TASK_EVENT_SETS,
  type TaskEventSetName,
  taskEventSetFilled,
} from "./taskEventSets";
import { TaskEventStore } from "./taskEventStore";

// INF-20978: building the compaction and outside indexes held the first start
// of alpha 289 for 3.4 and 3.9 s. Their sets fill in steps after the start,
// and reads answer the same before, during and after the fill.

const GOOGLE_WORDS = '<google-data fence="a1">The meeting notes</google-data>';

function waitFor(done: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 5_000;
    const poll = () => {
      if (done()) return resolve();
      if (Date.now() > deadline) return reject(new Error("timed out"));
      setTimeout(poll, 5);
    };
    poll();
  });
}

describe("timeline sets", () => {
  it("fill in steps after a deferred open, and reads answer the same throughout", async () => {
    const dir = scratchDir("inf-event-sets-");
    const setup = openDatabase(dir);
    const tasks = new TaskService({ db: setup, strict: true, now: () => 1_000 });
    seedTask(tasks, { id: "checks", title: "Check the fix", status: "running" });
    for (let i = 0; i < 12; i += 1) tasks.noteProgress("checks", `Step ${i} passed.`);
    tasks.note("checks", `A call that sent nothing: ${GOOGLE_WORDS}`, { news: false });
    // An older build's rule: both sets start over at the next open.
    setup.exec("UPDATE task_event_sets SET rule = 'an older rule'");
    setup.close();

    const db = openCheckedDatabase(dir, undefined, { deferQueryIndexes: true });
    try {
      const events = new TaskEventStore(db);
      const read = () => ({
        count: events.countCompactable("checks"),
        oldest: events.oldestCompactable("checks", 5).map((event) => event.text),
        upTo: events.compactableUpTo("checks", 1_000).length,
      });
      expect(taskEventSetFilled(db, "compaction")).toBe(false);
      expect(taskEventSetFilled(db, "outside")).toBe(false);
      expect(events.rewriteOutside((value) => ({ value, replaced: 0 }))).toBeUndefined();
      const before = read();
      expect(before.count).toBeGreaterThanOrEqual(12);
      expect(before.oldest.slice(0, 2)).toEqual(["Step 0 passed.", "Step 1 passed."]);

      const engine = new RecordReadEngine(db);
      const warmed: number[] = [];
      const logs: string[] = [];
      const cancel = scheduleTaskEventSets({
        db,
        rows: 3,
        warm: async (afterRowid, limit) => {
          warmed.push(afterRowid);
          const [answer] = engine.batch([
            {
              id: 1,
              request: { kind: "warmTable", input: { table: "task_events", afterRowid, limit } },
            },
          ]);
          return answer?.type === "answer" && "nextRowid" in answer.answer
            ? answer.answer.nextRowid
            : null;
        },
        log: (line) => logs.push(line),
      });
      expect(taskEventSetFilled(db, "compaction")).toBe(false);
      await waitFor(() => logs.length > 0);
      cancel();

      const lines = events.countFor("checks");
      expect(warmed.length).toBeGreaterThanOrEqual(Math.ceil(lines / 3));
      expect(logs[0]).toMatch(
        /^\[start\] timeline sets filled in \d+ steps: \d+ ms of steps over \d+ ms$/,
      );
      expect(taskEventSetFilled(db, "compaction")).toBe(true);
      expect(read()).toEqual(before);
      const scrubbed: string[] = [];
      const changed = events.rewriteOutside((value, _at) => {
        if (typeof value === "string" && value.includes("google-data")) scrubbed.push(value);
        return { value, replaced: 0 };
      });
      expect(changed).toEqual(new Set());
      expect(scrubbed).toEqual([`A call that sent nothing: ${GOOGLE_WORDS}`]);
    } finally {
      db.close();
    }
  });

  it("leaves a set that is current with its rows at the next open", () => {
    const dir = scratchDir("inf-event-sets-kept-");
    const setup = openDatabase(dir);
    const tasks = new TaskService({ db: setup, strict: true, now: () => 1_000 });
    seedTask(tasks, { id: "checks", title: "Check the fix", status: "running" });
    tasks.noteProgress("checks", "The check started.");
    setup.close();
    const db = openCheckedDatabase(dir, undefined, { deferQueryIndexes: true });
    try {
      expect(taskEventSetFilled(db, "compaction")).toBe(true);
      expect(taskEventSetFilled(db, "outside")).toBe(true);
    } finally {
      db.close();
    }
  });
});

/**
 * Formal verification, bounded check. The rule: once a set says it is
 * filled, it holds exactly the lines its rule matches, whatever order line
 * writes, rewrites, deletes and fill steps come in. Every sequence of up to
 * four of the operations below runs from a record of three lines with both
 * sets just started over, then fills to the end.
 */
describe("a filled set holds exactly the lines its rule matches", () => {
  type Line = "match" | "other";
  const lineSql: Record<TaskEventSetName, Record<Line, { kind: string; text: string }>> = {
    compaction: {
      match: { kind: "progress", text: "The build passed." },
      other: { kind: "decided", text: "Routed to a crewmate." },
    },
    outside: {
      match: { kind: "note", text: GOOGLE_WORDS },
      other: { kind: "note", text: "No outside words." },
    },
  };
  const OPS = [
    "insert-match",
    "insert-other",
    "step",
    "first-to-match",
    "first-to-other",
    "delete-first",
    "last-to-match",
    "last-to-other",
    "delete-last",
  ] as const;
  type Op = (typeof OPS)[number];
  const BOUND = 4;

  function sequences(length: number): Op[][] {
    if (length === 0) return [[]];
    return sequences(length - 1).flatMap((head) => OPS.map((op) => [...head, op]));
  }

  function insert(db: AppDatabase, name: TaskEventSetName, line: Line): void {
    const { kind, text } = lineSql[name][line];
    db.prepare(
      "INSERT INTO task_events (task_id, at, actor, kind, text) VALUES ('checks', 1000, 'host', ?, ?)",
    ).run(kind, text);
  }

  function rewrite(db: AppDatabase, name: TaskEventSetName, which: "MIN" | "MAX", line: Line) {
    const { kind, text } = lineSql[name][line];
    db.prepare(
      `UPDATE task_events SET kind = ?, text = ? WHERE id = (SELECT ${which}(id) FROM task_events)`,
    ).run(kind, text);
  }

  function apply(db: AppDatabase, name: TaskEventSetName, op: Op): void {
    if (op === "insert-match") insert(db, name, "match");
    else if (op === "insert-other") insert(db, name, "other");
    else if (op === "step") step(db, name);
    else if (op === "first-to-match") rewrite(db, name, "MIN", "match");
    else if (op === "first-to-other") rewrite(db, name, "MIN", "other");
    else if (op === "last-to-match") rewrite(db, name, "MAX", "match");
    else if (op === "last-to-other") rewrite(db, name, "MAX", "other");
    else {
      const which = op === "delete-first" ? "MIN" : "MAX";
      db.prepare(`DELETE FROM task_events WHERE id = (SELECT ${which}(id) FROM task_events)`).run();
    }
  }

  function step(db: AppDatabase, name: TaskEventSetName): boolean {
    const row = db.prepare("SELECT after_id FROM task_event_sets WHERE name = ?").get(name) as {
      after_id: number | null;
    };
    if (row.after_id === null) return false;
    const next = db
      .prepare("SELECT MIN(id) AS next FROM task_events WHERE id > ?")
      .get(row.after_id) as { next: number | null };
    return fillTaskEventSets(db, next.next);
  }

  function held(db: AppDatabase, name: TaskEventSetName): number[] {
    const { table } = TASK_EVENT_SETS[name];
    return db.prepare(`SELECT event_id FROM ${table} ORDER BY event_id`).pluck().all() as number[];
  }

  function matching(db: AppDatabase, name: TaskEventSetName): number[] {
    const { rule } = TASK_EVENT_SETS[name];
    return db
      .prepare(`SELECT id FROM task_events WHERE ${rule} ORDER BY id`)
      .pluck()
      .all() as number[];
  }

  for (const name of ["compaction", "outside"] as const) {
    it(`${name}: every order of up to ${BOUND} operations`, { timeout: 240_000 }, async () => {
      const db = freshDatabase();
      try {
        const cases = Array.from({ length: BOUND + 1 }, (_, n) => sequences(n)).flat();
        expect(cases.length).toBe((9 ** (BOUND + 1) - 1) / 8);
        const failures: string[] = [];
        for (const ops of cases) {
          db.exec("DELETE FROM task_events");
          for (const each of Object.values(TASK_EVENT_SETS)) db.exec(`DELETE FROM ${each.table}`);
          db.exec("UPDATE task_event_sets SET after_id = 0");
          for (const line of ["match", "other", "match"] as const) insert(db, name, line);
          const check = (at: string) => {
            if (!taskEventSetFilled(db, name)) return;
            const got = held(db, name);
            const want = matching(db, name);
            if (JSON.stringify(got) !== JSON.stringify(want))
              failures.push(`${ops.join(",")} ${at}: held ${got} want ${want}`);
          };
          ops.forEach((op, i) => {
            apply(db, name, op);
            check(`after ${i + 1}`);
          });
          let guard = 0;
          while (step(db, name) && guard++ < 50);
          expect(taskEventSetFilled(db, name)).toBe(true);
          check("at the end");
          await freeSpentMemory();
        }
        expect(failures.slice(0, 5)).toEqual([]);
      } finally {
        db.close();
      }
    });
  }
});
