import { countedAs, countsAsWorking, nowGroupOf, workingCountsOf } from "@shared/nowPanel";
import type { TaskView } from "@shared/tasks";
import type { WorkPosture } from "@shared/workPosture";
import { describe, expect, it } from "vitest";
import { seedCrew } from "./crewSignal";
import { CrewOrbit } from "./orbit";

// INF-9261's plan, the captain's "Split by color: ember counts crew working
// now, cyan the rest". Two rules, checked across generated boards:
// 1. Each task the pill and the Tasks summary count lands in exactly one of
//    waiting on you, working now and idle, and the three numbers add up to
//    every task Waiting on you lists plus every task that counts as working.
// 2. Among the crew Working counts, a crewmate counts as working now exactly
//    when the stage paints it ember.

/** A small seeded generator (mulberry32), so every run tries the same cases. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pickFrom = <T>(next: () => number, items: readonly T[]): T =>
  items[Math.floor(next() * items.length)] as T;

const SEED = 9261;
const CASES = 300;

const REASONS: readonly WorkPosture["reason"][] = [
  "turn",
  "job",
  "checks",
  "guidance",
  "settlement",
  "timed-wait",
  "captain",
  "inactive",
  "access",
  "dependency",
  "unobserved",
];

/** A posture as the host shapes one: the extra facts only where it sets them. */
function posture(next: () => number): WorkPosture | undefined {
  if (next() < 0.15) return undefined;
  const reason = pickFrom(next, REASONS);
  const state: WorkPosture["state"] =
    reason === "access"
      ? "paused"
      : reason === "unobserved"
        ? "unknown"
        : ["turn", "job", "guidance", "settlement"].includes(reason)
          ? "active"
          : reason === "checks" || reason === "timed-wait"
            ? // A hold or a check-back is active, a put-off until a date idle (issue #1174).
              pickFrom(next, ["active", "idle"] as const)
            : "idle";
  const extra: Partial<WorkPosture> = {};
  if (reason === "checks" && next() < 0.4)
    extra.batch = pickFrom(next, ["waiting", "in-batch", "paused"] as const);
  if (reason === "checks" && next() < 0.2) extra.maintainers = true;
  if (state === "idle" && ["captain", "timed-wait", "inactive"].includes(reason)) {
    const roll = next();
    if (roll < 0.25) extra.putOff = "word";
    else if (roll < 0.4) extra.putOff = "date";
    else if (roll < 0.55) extra.outside = "the caterer";
  }
  return { state, reason, ...extra };
}

function task(next: () => number, i: number): TaskView {
  const status = pickFrom(next, ["open", "active", "active", "active", "done", "dropped"] as const);
  const workPosture = status === "active" ? posture(next) : undefined;
  return {
    id: `t${i}`,
    key: `INF-${i}`,
    projectId: pickFrom(next, ["p-app", "p-site"]),
    parentId: null,
    kind: next() < 0.85 ? "work" : "question",
    title: "a task",
    goal: null,
    priority: 2,
    status,
    activity:
      status === "active" ? pickFrom(next, ["running", "idle", "idle", "starting"] as const) : null,
    closedReason: null,
    startPolicy: pickFrom(next, ["when-ready", "on-request"] as const),
    flags: { blocked: false, held: false, needsYou: false, ready: false },
    blockedBy: [],
    blocks: [],
    children: { total: 0, closed: 0 },
    assignee: status === "active" ? `crewmate ${i}` : null,
    model: null,
    tier: null,
    repo: null,
    delivery: null,
    outcomeSummary: null,
    waitingCardId: status !== "dropped" && next() < 0.15 ? `card-${i}` : null,
    createdAt: 0,
    updatedAt: 0,
    startedAt: status === "open" ? null : 0,
    closedAt: null,
    ...(workPosture ? { workPosture } : {}),
    ...(status === "open" && next() < 0.2 ? { firstmate: "handed" as const } : {}),
    ...(status === "active" && workPosture?.state === "idle" && next() < 0.1
      ? { backlogSince: 1 }
      : {}),
  } as TaskView;
}

function boards(): TaskView[][] {
  const next = seededRandom(SEED);
  return Array.from({ length: CASES }, () =>
    Array.from({ length: 1 + Math.floor(next() * 12) }, (_, i) => task(next, i)),
  );
}

describe("the counts split by each row's mark (INF-9261)", () => {
  it("counts each listed task in exactly one of waiting, working now and idle", () => {
    for (const board of boards()) {
      const counts = workingCountsOf(board);
      const listed = board.filter(
        (task) => nowGroupOf(task) === "waiting" || countsAsWorking(task),
      ).length;
      expect(counts.waiting + counts.working + counts.idle).toBe(listed);
      for (const task of board) {
        const memberships = [
          nowGroupOf(task) === "waiting",
          countedAs(task) === "working",
          countedAs(task) === "idle",
        ].filter(Boolean).length;
        expect(memberships, JSON.stringify(task)).toBe(
          nowGroupOf(task) === "waiting" || countsAsWorking(task) ? 1 : 0,
        );
      }
    }
  });

  it("counts a crewmate as working now exactly when the stage paints it ember", () => {
    let ember = 0;
    let banked = 0;
    for (const board of boards()) {
      const model = new CrewOrbit(0);
      seedCrew(model, board, 0);
      const frame = model.update(0, true);
      for (const task of board) {
        if (task.kind !== "work" || task.status !== "active" || !countsAsWorking(task)) continue;
        const crewmate = frame.crew.find((c) => c.id === task.id);
        expect(crewmate, task.id).toBeDefined();
        if (!crewmate) continue;
        // crewmateLight's heat: the working blend, or a wait's share of local work.
        const heat = Math.max(crewmate.work, (crewmate.wait ?? 0) * (crewmate.job ?? 0));
        const paintedEmber = heat > 0.99;
        if (paintedEmber) ember += 1;
        else banked += 1;
        expect(countedAs(task) === "working", JSON.stringify(task)).toBe(paintedEmber);
      }
    }
    // Both sides of the rule were tried.
    expect(ember).toBeGreaterThan(50);
    expect(banked).toBeGreaterThan(50);
  });
});
