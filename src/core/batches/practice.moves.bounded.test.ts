import { type BatchChange, type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { expect, it, vi } from "vitest";
import { AT, change, host, run } from "../../../tests/helpers/combineHost";
import type { Forge } from "../forge/forge";
import { combine } from "./combine";
import { combined } from "./line";
import { BatchPractice } from "./practice";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * Every step a practice waits on, one after another. Real git answers each question once and its
 * answer is kept for the next practice that asks the same, so every case below runs in memory.
 */
const steps = vi.hoisted(() => {
  const answers = new Map<string, Promise<unknown>>();
  return {
    /** Called as each step is waited on, where the rest of the app may change the record. */
    waited: () => {},
    async wait<T>(question: unknown[], read: () => Promise<T>): Promise<T> {
      const key = JSON.stringify(question);
      const answer = (answers.get(key) as Promise<T> | undefined) ?? read();
      answers.set(key, answer);
      const known = await answer;
      steps.waited();
      return known;
    },
  };
});

vi.mock("./combine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./combine")>();
  const waited =
    <A extends unknown[], T>(name: string, read: (...args: A) => Promise<T>) =>
    (...args: A) =>
      steps.wait([name, ...args], () => read(...args));
  return {
    ...actual,
    combine: waited("combine", actual.combine),
    fetchDefault: waited("fetchDefault", actual.fetchDefault),
    readable: waited("readable", actual.readable),
    versionsClash: waited("versionsClash", actual.versionsClash),
    deleteRef: waited("deleteRef", actual.deleteRef),
    // Asked by the version alone: each practice publishes under a name of its own.
    pushRef: (input: Parameters<typeof actual.pushRef>[0]) =>
      steps.wait(["pushRef", input.repoDir, input.head], () => actual.pushRef(input)),
  };
});

vi.mock("./ownEdits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ownEdits")>();
  return {
    ...actual,
    ownVersion: (...args: Parameters<typeof actual.ownVersion>) =>
      steps.wait(["ownVersion", ...args], () => actual.ownVersion(...args)),
    OwnEdits: class extends actual.OwnEdits {
      override clash(...pair: Parameters<InstanceType<typeof actual.OwnEdits>["clash"]>) {
        return steps.wait(["ownEdits", ...pair], () => super.clash(...pair));
      }
    },
  };
});

// Integration budget (docs/test-cohorts.md): real git answers each question once.
vi.setConfig({ testTimeout: 60_000 });

// Intent: INF-17168's ask, from INF-17152's finding that whole practices told nothing because
// something always moved while they ran, and INF-9159's approved answer that a replaced version is
// never told (docs/forge.md, "A change rebuilt while it waits"). As two rules: at the moment a
// change is told, it and every change its new version carries stand at the versions told and
// approved, on the open batch practiced; and what moves elsewhere never keeps a change from being
// told in the same practice.
// And INF-17282's approved plan: a change that moves during a check drops only its own reading from
// the counts the panel keeps, so every change no move touches keeps the one it had.
// Bounded check: every move below, alone and with any other, at every step a practice waits on.

const REPORT = "src/report.ts";
const TITLE = "src/title.ts";
const BRANCH = "infinitary-batch/1";

/**
 * An open batch of `task-member`, and four changes waiting for the next one: `task-legend`
 * clashes with the member, and `task-heading`, rebuilt on a version carrying the member and
 * `task-rows`, clashes with `task-title`. The heading's version carries the member's lines, so it
 * also clashes with the legend's, over lines the heading never edited.
 */
async function project() {
  const at = host();
  const edit = (taskId: string, path: string, text: string, approvedAt: number, from?: string) =>
    change(at, {
      taskId,
      title: `feat(page): ${taskId}`,
      files: { [path]: `export const text = "${text}";\n` },
      approvedAt,
      ...(from ? { from } : {}),
    });
  const member = edit("task-member", REPORT, "member", 500);
  const batch = await combine({
    repoDir: at.home,
    defaultBranch: "main",
    changes: [member],
    at: AT,
  });
  run(at.home, "push", "--quiet", "origin", `${batch.head}:refs/heads/${BRANCH}`);
  const start = combined(EMPTY_BATCH_RECORD, batch, { branch: BRANCH, at: AT });
  const rows = edit("task-rows", "src/rows.ts", "rows", 3_000);
  const carrying = await combine({
    repoDir: at.home,
    defaultBranch: "main",
    changes: [rows],
    onto: batch.head,
    at: AT,
  });
  run(at.home, "push", "--quiet", "origin", `${carrying.head}:refs/heads/practiced`);
  const members = [member, rows].map(({ taskId, head }) => ({ taskId, head }));
  const heading = (text: string) => ({
    ...edit("task-heading", TITLE, text, 4_000, carrying.head),
    onBatch: { head: carrying.head, members },
  });
  const line: BatchChange[] = [
    edit("task-title", TITLE, "title", 1_000),
    edit("task-legend", REPORT, "legend", 2_000),
    rows,
    heading("heading"),
  ];
  const joins = edit("task-joins", "src/joins.ts", "joins", 5_000);
  /** Each change's next version, pushed over its first one once git has read that. */
  const again = () => ({
    "task-title": edit("task-title", TITLE, "title again", 1_000),
    "task-legend": edit("task-legend", REPORT, "legend again", 2_000),
    "task-rows": edit("task-rows", "src/rows.ts", "rows again", 3_000),
    "task-heading": heading("heading again"),
  });
  return { at, record: { ...start, line } as BatchRecord, joins, again };
}

type Project = Awaited<ReturnType<typeof project>>;
type Again = ReturnType<Project["again"]>;
type Waiting = keyof Again;
type TaskId = Waiting | "task-member";
const WAITING: Waiting[] = ["task-title", "task-legend", "task-rows", "task-heading"];

type Move =
  | { kind: "replaced"; taskId: Waiting }
  | { kind: "unapproved"; taskId: TaskId }
  | { kind: "joins" }
  | { kind: "batch merges" }
  | { kind: "batch goes stale" };

const MOVES: Move[] = [
  ...WAITING.map((taskId): Move => ({ kind: "replaced", taskId })),
  ...[...WAITING, "task-member" as const].map((taskId): Move => ({ kind: "unapproved", taskId })),
  { kind: "joins" },
  { kind: "batch merges" },
  { kind: "batch goes stale" },
];

/** Each clashing change, and every change its new version is told to carry. */
const CARRIES: { taskId: Waiting; members: TaskId[] }[] = [
  { taskId: "task-legend", members: ["task-member", "task-title", "task-rows"] },
  { taskId: "task-heading", members: ["task-member", "task-title", "task-rows"] },
];

/** The clashing changes no move touches, which the same practice therefore still tells. */
const untouched = (moves: readonly Move[]): TaskId[] =>
  moves.some((move) => move.kind === "batch merges" || move.kind === "batch goes stale")
    ? []
    : CARRIES.filter(({ taskId, members }) =>
        moves.every((move) => !("taskId" in move) || ![taskId, ...members].includes(move.taskId)),
      ).map(({ taskId }) => taskId);

type Told = { taskId: string; members: string[] };

const FITTING: Waiting[] = ["task-title", "task-rows"];

/** One practice of the project, with each move made as the step it names is waited on. */
async function practiced(
  { at, record: start, joins }: Project,
  moves: readonly { move: Move; step: number }[] = [],
  again?: Again,
) {
  let record = start;
  const unapproved = new Set<string>();
  const approved = (taskId: string, head: string) => !unapproved.has(`${taskId} ${head}`);
  const told: Told[] = [];
  /** What was told that did not stand at that moment. */
  const wrong: string[] = [];
  const stands = ({ taskId, head }: { taskId: string; head: string }) =>
    approved(taskId, head) &&
    [...(record.open?.members ?? []), ...record.line].some(
      (entry) => entry.taskId === taskId && entry.head === head,
    );
  const practice = new BatchPractice({
    options: {
      combine,
      forgeFor: () => ({ defaultBranch: async () => "main" }) as unknown as Forge,
      live: () => true,
      now: () => AT,
      rebuild: ({ change: { taskId, head }, told: { members } }) => {
        told.push({ taskId, members: members.map((member) => member.taskId) });
        for (const each of [{ taskId, head }, ...members])
          if (!stands(each)) wrong.push(`${taskId} told with ${each.taskId}`);
        if (!record.open || record.open.stale) wrong.push(`${taskId} told once the batch moved`);
      },
      taskNote: () => {},
    },
    approved,
    record: () => record,
    save: (_id, next) => {
      record = next;
      return next;
    },
    stillAt: () => true,
    tellOpen: (_id, { taskId }) => wrong.push(`${taskId} told to rebuild without the line`),
  });
  const make = (move: Move) => {
    if (move.kind === "joins") record = { ...record, line: [...record.line, joins] };
    else if (move.kind === "batch merges") {
      const { open: _open, ...rest } = record;
      record = rest;
    } else if (move.kind === "batch goes stale")
      record = { ...record, ...(record.open ? { open: { ...record.open, stale: true } } : {}) };
    else if (move.kind === "replaced")
      record = {
        ...record,
        line: record.line.map((entry) =>
          entry.taskId === move.taskId && again ? again[move.taskId] : entry,
        ),
      };
    else
      for (const { taskId, head } of [...(record.open?.members ?? []), ...record.line])
        if (taskId === move.taskId) unapproved.add(`${taskId} ${head}`);
  };
  let step = 0;
  steps.waited = () => {
    for (const one of moves) if (one.step === step) make(one.move);
    step += 1;
  };
  await practice.run({ id: "repo-meter", path: at.home, origin: null } as unknown as RepoView);
  const kept = record.checked?.entries.map(({ taskId, state }) => `${taskId} ${state}`) ?? [];
  const stale = (record.checked?.entries ?? [])
    .filter(({ taskId, head }) => !record.line.some((c) => c.taskId === taskId && c.head === head))
    .map(({ taskId }) => taskId);
  return { told, wrong, steps: step, kept, stale };
}

it("tells and keeps the reading of every change nothing touched, and only versions that stand, whatever moves at any step of a practice", async () => {
  const world = await project();
  const still = await practiced(world);
  expect(still).toMatchObject({
    told: CARRIES,
    wrong: [],
    kept: [
      "task-title fits",
      "task-legend rebuilding",
      "task-rows fits",
      "task-heading rebuilding",
    ],
  });
  const again = world.again();
  const wrong: string[] = [];
  let cases = 0;
  const check = async (moves: { move: Move; step: number }[]) => {
    cases += 1;
    const { told, ...one } = await practiced(world, moves, again);
    const ids = told.map(({ taskId }) => taskId);
    const missed = untouched(moves.map(({ move }) => move)).filter((id) => !ids.includes(id));
    const batchMoved = moves.some(({ move }) => move.kind.startsWith("batch"));
    const lost = [
      ...FITTING.filter(
        (id) => !batchMoved && !moves.some(({ move }) => "taskId" in move && move.taskId === id),
      ).map((id) => `${id} fits`),
      ...untouched(moves.map(({ move }) => move)).map((id) => `${id} rebuilding`),
    ].filter((reading) => !one.kept.includes(reading));
    // One that would carry a change that moved still has a reading of its own.
    if (!batchMoved)
      for (const id of WAITING)
        if (
          !moves.some(({ move }) => "taskId" in move && move.taskId === id) &&
          !one.kept.some((reading) => reading.startsWith(`${id} `))
        )
          lost.push(`${id} has no reading`);
    if (
      lost.length ||
      one.stale.length ||
      missed.length ||
      one.wrong.length ||
      new Set(ids).size !== ids.length
    )
      wrong.push(JSON.stringify({ moves, told: ids, missed, lost, ...one }));
  };
  for (const [i, move] of MOVES.entries())
    for (let step = 0; step < still.steps; step += 1) {
      await check([{ move, step }]);
      for (const other of MOVES.slice(i + 1))
        for (let at = 0; at < still.steps; at += 1)
          await check([
            { move, step },
            { move: other, step: at },
          ]);
    }
  // Twelve moves at each of nineteen steps, and every two of them at every two steps.
  expect({ steps: still.steps, cases }).toEqual({ steps: 19, cases: 24_054 });
  expect(wrong).toEqual([]);
});
