/**
 * The rungs' own limits (`IdleRungs`; docs/report-sort.md, "The rungs" and
 * "A request the first mate leaves unanswered is raised again"): how often the
 * first mate is woken about one idle task, from when each thirty minutes count,
 * and which wait never reaches the captain. Each case drives a real
 * CrewSupervisor through the crew harness (tests/helpers/crewHarness.ts).
 */

import type { CardPlace } from "@shared/cardPlace";
import type { Card } from "@shared/cards";
import { DECISION_RECORD_SCHEMA } from "@shared/provenance";
import type { WorkShape } from "@shared/routingPolicy";
import { describe, expect, it } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reopensRecorded,
} from "../../../tests/helpers/crewHarness";
import {
  idleLadderHarness,
  idleWakes,
  minutes,
  settle,
  wakesThroughInbox,
} from "../../../tests/helpers/idleLadderHarness";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { IdleLadder, type IdleLadderHost } from "./idleLadder";
import { IDLE_IGNORED_MS, IDLE_WAKE_MS, STALL_WAKE_MS } from "./idleRungs";
import { IDLE_NUDGE_TEXT } from "./idleWakes";

fakeCrewTimersEachTest();

describe("the idle ladder's rungs", () => {
  const { clock, clockedSetup } = idleLadderHarness();
  const ASK = "Restart the preview server so I can photograph the page.";
  const askedWakes = (ops: string[]) => ops.filter((line) => line.includes("ago to act:"));
  const stallCards = (cards: { id: string }[]) =>
    cards.filter((card) => card.id.startsWith("card-stall-"));

  /** A crewmate whose turn ended on a request of the first mate, and when it asked. */
  async function asked(firstmate: "live" | "paused" = "live") {
    const crewmate = fakeCrewmate();
    const h = wakesThroughInbox(clockedSetup(crewmate), firstmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Photograph the settings page",
      intent: intentOf("Start"),
    });
    await settle();
    h.specs[0]?.onReport?.("The preview server is down.", undefined, { needsFirstmate: ASK });
    await endTurn(crewmate, taskId);
    const askedAt = h.tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? 0;
    expect(askedAt).toBeGreaterThan(0);
    const at = async (ms: number) => {
      clock.now = askedAt + ms;
      h.supervisor.watch.reconcileIdle(clock.now);
      await settle();
    };
    return { ...h, crewmate, taskId, askedAt, at };
  }

  // FI3-714, and the captain's choice of 2026-10-10: the app reminds the first
  // mate itself, twice in all, and never asks the captain to send it.
  it("reminds the first mate of an unanswered request twice, then says nothing more and raises no card", async () => {
    const h = await asked();
    const prompts = h.crewmate.promptCalls.length;
    const counts = [];
    for (const idle of [29, 30, 59, 60, 90, 120, 240]) {
      await h.at(minutes(idle));
      counts.push(askedWakes(h.ops).length);
    }
    expect(counts).toEqual([0, 1, 1, 2, 2, 2, 2]);
    expect(stallCards(h.cards())).toEqual([]);
    expect(h.crewmate.promptCalls).toHaveLength(prompts);
  });

  // docs/report-sort.md: "The clock holds while a wake about the task waits on
  // the first mate's lane", so a paused seat never finds a reminder due at once.
  it("counts a request's thirty minutes from when the first mate was handed its wake", async () => {
    const h = await asked("paused");
    for (const idle of [30, 60, 90]) await h.at(minutes(idle));
    expect(askedWakes(h.ops)).toEqual([]);

    const waiting = h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id);
    expect(waiting.length).toBeGreaterThan(0);
    h.inbox.markDelivered(waiting);
    h.inbox.ack(waiting);
    await h.at(minutes(119));
    expect(askedWakes(h.ops)).toEqual([]);
    await h.at(minutes(120));
    expect(askedWakes(h.ops)).toHaveLength(1);
  });

  // FI3-714: "an act of the first mate's ends all of it: the next reconcile
  // restarts the clock, once", so its crewmate is nudged ten minutes on.
  it("starts the clock over once when the first mate acts on the request", async () => {
    const h = await asked();
    const prompts = h.crewmate.promptCalls.length;
    await h.at(minutes(30));
    clock.now = h.askedAt + minutes(40);
    h.tasks.turns.recordSteer(h.taskId, {
      text: "The preview server is back.",
      actor: "firstmate",
      outcome: "mid-turn",
      via: "tool",
      decision: null,
      cardId: null,
      inboxId: null,
    });
    for (const idle of [41, 45, 50]) await h.at(minutes(idle));
    expect(h.crewmate.promptCalls).toHaveLength(prompts);
    await h.at(minutes(51));
    expect(h.crewmate.promptCalls.slice(prompts)).toEqual([IDLE_NUDGE_TEXT]);
    expect(askedWakes(h.ops)).toHaveLength(1);
  });

  /**
   * An idle task whose crewmate declared a wait with an end, so it takes no
   * nudge and no turn of its crewmate restarts the clock. Its first wake has
   * come once this answers.
   */
  async function waiting(shape: WorkShape = { kind: "chore" }) {
    const { open } = reopensRecorded();
    const h = wakesThroughInbox(clockedSetup(fakeCrewmate(), { open }));
    const start = clock.now;
    const { id: taskId } = seedTask(h.tasks, {
      id: "notes",
      title: "Send the release notes",
      status: "completed",
      sessionFile: "/tmp/notes.jsonl",
      shape,
      createdAt: start,
    });
    h.tasks.turns.recordReport(taskId, {
      text: "The notes are ready to send.",
      declared: {
        workWait: {
          observation: "The notes wait for the mail list to open",
          end: "The mail list opens",
          cheapestWay: "Post the notes on the release page",
        },
      },
    });
    const at = async (ms: number) => {
      clock.now = start + ms;
      h.supervisor.watch.reconcileIdle(clock.now);
      await settle();
    };
    for (const idle of [0, STALL_WAKE_MS, IDLE_WAKE_MS]) await at(idle);
    expect(idleWakes(h.ops)).toHaveLength(1);
    return { ...h, taskId, at };
  }

  // INF-15889's approved plan, part owner-first: "a wait the first mate owns
  // only ever wakes the first mate again", in words that count no wake toward
  // a card.
  it("wakes the first mate every thirty minutes about a wait it owns, and never asks the captain", async () => {
    const h = await waiting({ kind: "chore", doer: "firstmate" });
    const counts = [];
    for (const ignored of [1, 2, 3, 4]) {
      await h.at(IDLE_WAKE_MS + ignored * IDLE_IGNORED_MS);
      counts.push(idleWakes(h.ops).length);
    }
    expect(counts).toEqual([2, 3, 4, 5]);
    expect(stallCards(h.cards())).toEqual([]);
    expect(h.ledgerFacts.filter((facts) => facts?.kind === "idle-stall").at(-1)).toMatchObject({
      yours: true,
    });
  });

  // docs/report-sort.md: a wake is ignored when thirty minutes pass "with no
  // first mate action on the task", which neither the record of a turn it took
  // nor someone else's steer is.
  it("repeats an ignored wake on time whatever else the task's timeline took since", async () => {
    const h = await waiting();
    await h.at(IDLE_WAKE_MS + IDLE_IGNORED_MS - minutes(10));
    h.tasks.turns.recordDecision({
      schema: DECISION_RECORD_SCHEMA,
      decision: "fm-1",
      startedAt: clock.now,
      endedAt: clock.now,
      producer: {
        actor: "firstmate",
        role: "firstmate",
        model: null,
        accountId: null,
        thinkingLevel: null,
      },
      contract: { version: "2.7", promptSha: null, toolsSha: null },
      trigger: "wake",
      served: null,
      disposition: {
        outcome: "clean",
        error: null,
        inbox: "acked",
        asks: [],
        toolCalls: [],
        cards: [],
        tasks: [h.taskId],
        verdict: null,
        outcomeId: null,
        handoffInboxId: null,
      },
    });
    h.tasks.turns.recordSteer(h.taskId, {
      text: "The mail list opens on Monday.",
      actor: "supervisor",
      outcome: "queued",
      via: "supervision",
      decision: null,
      cardId: null,
      inboxId: null,
    });
    await h.at(IDLE_WAKE_MS + IDLE_IGNORED_MS);
    expect(idleWakes(h.ops)).toHaveLength(2);
  });

  // INF-1550: "outside: true says its owner is a person outside the captain
  // and crew", and the task's posture names them "while that report stands",
  // which a later failed turn ends (docs/report-sort.md).
  it.each([
    { name: "someone outside", outside: true, failed: false, owner: "the store's reviewers" },
    { name: "the crew itself", outside: false, failed: false, owner: undefined },
    { name: "someone outside, then failed", outside: true, failed: true, owner: undefined },
  ])("names the owner a report declared when it waits on $name", ({ outside, failed, owner }) => {
    const h = clockedSetup(fakeCrewmate());
    const { id } = seedTask(h.tasks, { id: "app", title: "Publish the app", status: "idle" });
    h.tasks.turns.recordReport(id, {
      text: "The app waits for review.",
      declared: {
        workWait: {
          owner: "the store's reviewers",
          outside,
          observation: "The review has not started",
          end: "The review ends",
          cheapestWay: "Publish the web version first",
        },
      },
    });
    clock.now += minutes(1);
    if (failed) h.tasks.turns.recordTurnFailure(id, "Connection error.");
    const { rungs } = new IdleLadder({ tasks: h.tasks } as unknown as IdleLadderHost);
    expect(rungs.declaredOutside(h.tasks.get(id) as TaskRecord)).toBe(owner);
  });

  // INF-1879, INF-1428 and FI3-438: a card put aside still awaits its read, so
  // finished work asks for its close only once the card waits off the stack for
  // someone else, and a nudge names only a note the captain can see.
  it.each<{ place: CardPlace; asks: boolean; named: boolean }>([
    { place: { place: "on_stack" }, asks: false, named: true },
    { place: { place: "aside" }, asks: false, named: false },
    { place: { place: "waiting", wait: { for: "merge" } }, asks: true, named: false },
  ])("reads finished work's note that is $place.place", ({ place, asks, named }) => {
    const h = clockedSetup(fakeCrewmate());
    const { id } = seedTask(h.tasks, { id: "app", title: "Publish the app", status: "idle" });
    h.tasks.turns.recordReport(id, { text: "The app is out.", declared: { finished: true } });
    const note: Card = {
      id: `card-${id}-outcome`,
      taskId: id,
      author: "crewmate",
      priority: 1,
      meta: "",
      title: "The app is out",
      body: "<p>Version 1.2 is in the store.</p>",
      actions: [],
      status: "ready",
      createdAt: clock.now,
    };
    const { rungs } = new IdleLadder({
      tasks: h.tasks,
      openCards: () => [note],
      place: () => place,
    } as unknown as IdleLadderHost);
    const nudge = rungs.nudgeFor(id).facts;
    expect({
      asks: rungs.unansweredAsk(h.tasks.get(id) as TaskRecord) !== undefined,
      named: nudge?.kind === "idle-nudge" && nudge.note?.id === note.id,
    }).toEqual({ asks, named });
  });
});
