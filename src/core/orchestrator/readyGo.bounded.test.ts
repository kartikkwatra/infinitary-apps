/**
 * The rule behind the captain's "shouldn't queued starts still go through
 * first mate?" and their answer "Start as is, with Activity saying no
 * directions were applied" (INF-9500's plan, part queued-start-go), as a
 * bounded check on a real CrewSupervisor through the crew harness:
 *
 *   No task's first start reaches placement without a go - the captain's
 *   Start or queue, the first mate's start, or the start as is that stands in
 *   when the first mate cannot answer, ends its turn without starting or
 *   holding it, or its turn fails, breaks or loses the ask - and a task the
 *   first mate held, by its start policy or a wait, never starts; the ready
 *   sweep asks the first mate at most once per first start, and never while
 *   the first mate's own card asks the captain about the task (the
 *   captain's pick on INF-9572's review, "Keep it queued until your answer
 *   is read or the card withdrawn"); reviews and program parts follow their
 *   builder or program and wait for no one.
 *
 * Every case up to the bound: seven ways a start comes (the ready sweep on
 * when-ready work, on work a close unblocked, on a set start time and on a
 * quota reset, the captain's Start, the captain's queue, the first mate's
 * start), four kinds of task (fresh, a program's part, a review, one that
 * already had a go), the first mate able to answer or not, seven ends of
 * its turn, and the first mate's own card asking about the task or not.
 * "Reaches placement" is the claim that hands the task to a crewmate; the
 * go each case gave is tracked from the moves the case itself made.
 */
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { firstmateCard } from "../../../tests/helpers/firstmateHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

const ORIGINS = [
  "when-ready",
  "unblocked",
  "at-time",
  "quota-reset",
  "captain-start",
  "captain-queue",
  "firstmate-start",
] as const;
const FLAVORS = ["fresh", "program-part", "review", "earlier-go"] as const;
const SEATS = ["answers", "cannot"] as const;
const TURNS = ["start_now", "hold", "link", "clean", "failed", "broke", "lost"] as const;
const CARDS = ["none", "asks"] as const;

type Case = {
  origin: (typeof ORIGINS)[number];
  flavor: (typeof FLAVORS)[number];
  seat: (typeof SEATS)[number];
  turn: (typeof TURNS)[number];
  card: (typeof CARDS)[number];
};

const CASES: Case[] = ORIGINS.flatMap((origin) =>
  FLAVORS.flatMap((flavor) =>
    SEATS.flatMap((seat) =>
      TURNS.flatMap((turn) => CARDS.map((card) => ({ origin, flavor, seat, turn, card }))),
    ),
  ),
);

async function run(c: Case): Promise<string[]> {
  const ctx = setup(fakeCrewmate(), { quotaGateCleared: () => true });
  const { supervisor, tasks, inbox } = ctx;
  let asks = 0;
  supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => {
      if (ref === "build" && typeof wake !== "string" && wake.facts?.kind === "ready-start") asks++;
      return inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref);
    },
    firstmateCannotAnswer: () => (c.seat === "cannot" ? "your first mate is paused" : undefined),
    retryConverse: vi.fn(),
  });
  const exempt = c.flavor === "program-part" || c.flavor === "review";
  // A seat that cannot answer is the start as is from the first moment.
  let go = c.flavor === "earlier-go" || c.seat === "cannot";
  let held = false;
  const broken: string[] = [];
  const claim = tasks.starts.claimForDispatch.bind(tasks.starts);
  vi.spyOn(tasks.starts, "claimForDispatch").mockImplementation((...args) => {
    if (args[0] === "build" && !exempt && !go) broken.push("reached placement with no go");
    if (args[0] === "build" && held) broken.push("a held task reached placement");
    return claim(...args);
  });
  // Each sweep a minute on, so a repeated ask is a new wake, never folded into the last.
  const sweep = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    await supervisor.watch.sweepGates(Date.now());
    await tick();
  };
  const cards =
    c.card === "asks"
      ? [
          firstmateCard("card-fm-1-ask", "build", "Start the gauge now?", [
            { id: "start", label: "Start it", default: true },
          ]),
        ]
      : [];
  vi.spyOn(supervisor.cards, "values").mockImplementation(() => cards.values());

  const gated = c.origin === "at-time" || c.origin === "quota-reset";
  const swept = c.origin === "when-ready" || c.origin === "unblocked" || gated;
  const blocked = c.origin === "unblocked" || c.origin === "captain-queue";
  if (blocked)
    seedTask(tasks, {
      id: "fixture",
      title: "Fix the fixture",
      status: "queued",
      startPolicy: "on-request",
    });
  seedTask(tasks, {
    id: "key",
    title: "Publish the key",
    status: "queued",
    startPolicy: "on-request",
  });
  seedTask(tasks, {
    id: "build",
    title: "Ship the gauge",
    status: "queued",
    // A start_after filing is on-request, held by its gate until it opens.
    startPolicy: swept && !gated ? "when-ready" : "on-request",
    ...(blocked ? { blockedBy: ["fixture"] } : {}),
    ...(c.origin === "at-time" ? { gate: { kind: "at-time", until: Date.now() - 1 } } : {}),
    ...(c.origin === "quota-reset" ? { gate: { kind: "quota-reset", ref: "bucket:premium" } } : {}),
    ...(c.flavor === "review" ? { shape: { kind: "review" } } : {}),
    ...(c.flavor === "program-part"
      ? { shape: { kind: "unclear", program_part: { call: 0, hash: "h0", label: "part" } } }
      : {}),
  });
  if (c.flavor === "earlier-go")
    tasks.starts.recordGo("build", "captain", { text: "an earlier go" }, false);

  if (c.origin === "captain-start") {
    go = true;
    supervisor.hostOps.runTaskOp("build", "start-task");
  } else if (c.origin === "captain-queue") {
    go = true;
    supervisor.hostOps.runTaskOp("build", "queue-task");
    tasks.close("fixture", { status: "done", reason: "finished", actor: "host", text: "done" });
  } else if (c.origin === "firstmate-start") {
    go = true;
    await supervisor.starts.startQueuedNow("build");
  } else if (c.origin === "unblocked") {
    tasks.close("fixture", { status: "done", reason: "finished", actor: "host", text: "done" });
  }
  await sweep();
  // While the first mate's own card asks, the sweep asks nothing and starts
  // nothing that waits for a go; withdrawn, the start goes on.
  const waitsForGo = swept && !exempt && c.flavor !== "earlier-go";
  if (c.card === "asks" && waitsForGo) {
    await sweep();
    if (asks > 0) broken.push("asked while its card asks");
    if (tasks.get("build")?.status !== "open") broken.push("started while its card asks");
    if (c.seat === "cannot") go = true;
    cards.length = 0;
    await sweep();
  }

  const row = inbox
    .allFor(FIRSTMATE_RECIPIENT)
    .find(
      (entry) =>
        entry.ref === "build" &&
        ["ready-start", "captain-start"].includes((entry.facts as { kind?: string }).kind ?? ""),
    );
  const ready = (row?.facts as { kind?: string } | undefined)?.kind === "ready-start";
  if (row) {
    if (c.turn === "start_now") {
      go = true;
      await supervisor.starts.startQueuedNow("build");
    } else if (c.turn === "hold" || c.turn === "link") {
      // Only the ready sweep's start may be held; the captain's Start is never declined.
      held = ready && !go;
      if (held && c.turn === "link") tasks.graph.link("key", "build", "blocks", "firstmate");
      else if (held || c.turn === "hold")
        tasks.updateFields("build", { startPolicy: "on-request" }, "firstmate");
      if (!held) go = true;
      supervisor.hostOps.firstmateTurnEnded([row.id], "clean");
    } else if (c.turn === "lost") {
      go = true;
      inbox.ack([row.id]);
      supervisor.reconcileCutOffs();
    } else {
      go = true;
      supervisor.hostOps.firstmateTurnEnded([row.id], c.turn);
    }
  }
  await sweep();
  await sweep();

  const status = tasks.get("build")?.status;
  if (held && status !== "open") broken.push(`a held task is ${status}`);
  if (!held && c.origin !== "captain-queue" && status !== "active")
    broken.push(`it never started (${status})`);
  if (c.origin === "captain-queue" && status !== "active")
    broken.push(`queued work never started (${status})`);
  if (exempt && ready) broken.push("an exempt start waited for the first mate");
  if (asks > 1) broken.push(`asked ${asks} times`);
  await supervisor.disposeAll();
  return broken;
}

describe("a queued task's first start reaches placement only on a go", () => {
  it(`holds in every one of the ${CASES.length} cases`, async () => {
    const failures: string[] = [];
    for (const c of CASES) {
      const broken = await run(c);
      // A spy left in place keeps the whole crew of the case it was set in.
      vi.restoreAllMocks();
      await freeSpentMemory();
      if (broken.length)
        failures.push(
          `${c.origin} / ${c.flavor} / ${c.seat} / ${c.turn} / card ${c.card}: ${broken.join("; ")}`,
        );
    }
    expect(failures).toEqual([]);
  }, 300_000);
});
