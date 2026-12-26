import { describe, expect, it, vi } from "vitest";
import { prose, repair, story, validation } from "../../../tests/e2e/captainSizedRecord";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { taskProtocolFixture } from "../../../tests/helpers/taskProtocol";
import type { TaskRecord } from "../storage/taskRecords";
import { boardRecordOf } from "./boardRecords";
import { seedTask } from "./seedTask";
import { graphFor, type LiveFacts, viewOf } from "./taskView";

/**
 * INF-15579's approved plan, part board-cache: the board's row cache keeps
 * only the fields its rows read, and reads the rest from the record when
 * something asks, so "every screen, phone and first mate read of the board
 * must still get the fields it shows; a dropped field shows blank" never
 * happens. A bounded check over every row shape the lean copy branches on
 * (`SHAPES`: 3 brief sizes x 2 intents x 3 report shapes x 8 sets of
 * delivery words x 3 closes = 432), each built by the app's own writers with
 * the saved words of a long-used home's rows (`tests/e2e/captainSizedRecord.ts`):
 *
 * 1. Every field of a kept closed row reads back as the saved record's.
 * 2. A kept closed row's view equals the whole record's view, and building
 *    it reads nothing back from the record.
 * 3. The board's row for a closed task, built and then refreshed, equals the
 *    task's view built from its whole record (`byKeys`), and the board reads
 *    none of the words it left out of its closed rows back from the record.
 */

const NO_FACTS: LiveFacts = {
  waits: undefined,
  repo: undefined,
  posture: undefined,
  place: undefined,
  lineWait: undefined,
  computerMove: undefined,
  startAttempt: undefined,
};

/**
 * The row and its delivery as plain fields, read now: a failure's message
 * would otherwise read a lean delivery's words after the fixture closed.
 */
function plain(record: TaskRecord): TaskRecord {
  return { ...record, delivery: record.delivery ? { ...record.delivery } : record.delivery };
}

type Shape = {
  prompt: number;
  intent: boolean;
  outcome: "none" | "plain" | "intent-lead";
  delivery: readonly string[];
  close: "done" | "dropped" | "live";
};

const DELIVERY_SETS = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) =>
  ["presentation", "liveValidation", "ciRepair"].filter((_, at) => bits & (1 << at)),
);

const SHAPES: Shape[] = [0, 40, 2_000].flatMap((prompt) =>
  [false, true].flatMap((intent) =>
    (["none", "plain", "intent-lead"] as const).flatMap((outcome) =>
      DELIVERY_SETS.flatMap((delivery) =>
        (["done", "dropped", "live"] as const).map((close) => ({
          prompt,
          intent,
          outcome,
          delivery,
          close,
        })),
      ),
    ),
  ),
);

function seedRow(f: ReturnType<typeof taskProtocolFixture>, shape: Shape, index: number): string {
  const id = `row${index}`;
  const at = f.clock();
  const report =
    shape.outcome === "plain"
      ? prose(2_000, index)
      : shape.outcome === "intent-lead"
        ? `Intent: ${prose(120, index)}\n\nWhat changed: ${prose(900, index + 1)}`
        : undefined;
  seedTask(f.tasks, {
    id,
    title: `Keep the board current ${index}`,
    repoId: "r1",
    goal: prose(300, index + 2),
    prompt: prose(shape.prompt, index + 3),
    ...(shape.intent ? { intent: { goal: prose(300, index + 4), userWords: "" } } : {}),
    status: "completed",
    ...(report ? { outcome: report } : {}),
  });
  if (shape.delivery.length > 0)
    seedDelivery(f.tasks, id, {
      mode: "local-only",
      headSha: `${id}-head`,
      ...(shape.delivery.includes("presentation") ? { presentation: story(id, 6_000) } : {}),
      ...(shape.delivery.includes("liveValidation")
        ? { liveValidation: validation(id, 3_000, at) }
        : {}),
      ...(shape.delivery.includes("ciRepair") ? { ciRepair: repair(id, 1_500, at) } : {}),
    });
  if (shape.close === "done")
    f.tasks.close(id, { status: "done", reason: "landed", actor: "captain" });
  if (shape.close === "dropped")
    f.tasks.close(id, { status: "dropped", reason: "discarded", actor: "captain" });
  f.tick(1_000);
  return id;
}

describe("the board's lean closed rows (INF-15579, part board-cache)", () => {
  it("covers every row shape the lean copy branches on", () => {
    expect(SHAPES).toHaveLength(432);
    expect(new Set(SHAPES.map((shape) => JSON.stringify(shape))).size).toBe(432);
  });

  it("read back every saved field and give each closed row the view of its whole record", () => {
    const f = taskProtocolFixture();
    try {
      const ids = SHAPES.map((shape, index) => seedRow(f, shape, index));
      const options = { tasks: f.tasks, cards: { listOpen: () => [], snapshot: () => [] } };
      SHAPES.forEach((shape, index) => {
        const label = JSON.stringify(shape);
        const whole = f.tasks.get(ids[index] as string) as TaskRecord;
        const read = vi.fn((id: string) => f.tasks.get(id));
        const lean = boardRecordOf(whole, read);
        if (shape.close === "live") {
          expect(lean, label).toBe(whole);
          return;
        }
        // Not `not.toBe`: vitest compares the two field by field to word its
        // message, which reads the left-out words back.
        expect(lean === whole, label).toBe(false);
        const graph = graphFor(options, [whole]);
        const tiers = new Map();
        // 2: the view, before any field is read back.
        expect(viewOf(options, lean, graph, tiers, NO_FACTS), label).toEqual(
          viewOf(options, whole, graph, tiers, NO_FACTS),
        );
        expect(read, label).not.toHaveBeenCalled();
        // 1: every field, the left-out words read back from the record,
        // also inside a read projection the board's rows are handed to.
        expect(plain(lean), label).toEqual(plain(whole));
        expect(read, label).toHaveBeenCalled();
        expect(
          f.tasks.readProjection(() => plain(lean), [lean]),
          label,
        ).toEqual(plain(whole));
      });
    } finally {
      f.protocol.dispose();
      f.db.close();
    }
  });

  it("builds and refreshes each closed row as its whole record's view, reading no left-out word", () => {
    SHAPES.forEach((shape, index) => {
      const label = JSON.stringify(shape);
      const f = taskProtocolFixture();
      try {
        const id = seedRow(f, shape, index);
        // Only the board's own builds are watched: the writer reads the row too.
        const get = vi.spyOn(f.tasks, "get");
        f.protocol.board();
        const firstReads = get.mock.calls.filter(([read]) => read === id);
        get.mockRestore();
        // The refresh keeps the row again from what the writer saved; a live
        // row reaches the cache closed this way.
        if (shape.close === "live")
          f.tasks.close(id, { status: "done", reason: "landed", actor: "captain" });
        else
          f.tasks.updateFields(
            id,
            { title: `Keep the board current ${index}, renamed` },
            "firstmate",
          );
        const again = vi.spyOn(f.tasks, "get");
        const board = f.protocol.board();
        const refreshReads = again.mock.calls.filter(([read]) => read === id);
        again.mockRestore();
        expect([...firstReads, ...refreshReads], label).toEqual([]);
        expect(board.tasks, label).toHaveLength(1);
        const [row] = board.tasks;
        expect(row?.status, label).toBe(shape.close === "dropped" ? "dropped" : "done");
        expect(row, label).toEqual(f.protocol.byKeys([row?.key as string])[0]);
      } finally {
        f.protocol.dispose();
        f.db.close();
      }
    });
  });
});
