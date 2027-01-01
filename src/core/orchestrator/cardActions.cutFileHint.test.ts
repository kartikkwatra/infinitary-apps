/**
 * INF-7549's approved plan: the captain asked that when a file is cut, the
 * copy the first mate sees hints that "it needs to pass to a crewmate if full
 * read is needed". The first mate reads a cut file on three paths - the main
 * message box, a reply on its own card and the files a choice on its own card
 * carries - and each gets the hint under the pointer. A crewmate, which can
 * open the file, gets none. On a crewmate's card the files go where the
 * choice goes: a choice the app carries out tells the first mate. A builder
 * grounded on such a task reads the crewmate's copy in its brief. Each case
 * drives the real composer or a real CrewSupervisor through the crew harness.
 */
import type { Card } from "@shared/cards";
import { withAnythingElse } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { initAttachmentsDir } from "../attachments";
import { prepareComposerTurn } from "../composerTurn";
import { CUT_FILE_FIRSTMATE_HINT, initOverflowDir } from "../overflow";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import { bindTool } from "../session/tools";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { CrewmateSpec } from "./crewSession";
import { renderWake } from "./wakes";

fakeCrewTimersEachTest();

/** A build log of about 4,700 characters, past the 2,000 a reader gets inline. */
const LOG = Array.from(
  { length: 60 },
  (_, i) =>
    `2026-11-29 12:${String(i).padStart(2, "0")}:07 vite: transformed module src/renderer/page${i}.tsx in ${40 + i} ms`,
).join("\n");

/** The pointer line and the hint after it, as one reader receives them. */
const POINTER_THEN_HINT = new RegExp(
  `\\[truncated \\d+ more characters; full text: \\S+\\.txt\\]\\n${CUT_FILE_FIRSTMATE_HINT.replace(/[[\].?]/g, "\\$&")}`,
);

function prepared() {
  initAttachmentsDir(scratchDir("cut-hint-attachments-"));
  initOverflowDir(scratchDir("cut-hint-overflow-"));
}

function firstmateCard(h: ReturnType<typeof setup>): string {
  const id = h.supervisor.cards.addFirstmateCard({
    id: "fm-build",
    title: "Why did the build slow down",
    body: "<p>Paste the build log and I will look.</p>",
    actions: [
      {
        id: "look",
        label: "Look into it",
        follows: "Its author takes it from here.",
        default: true,
      },
      { id: "skip", label: "Skip it", follows: "Its author takes it from here." },
    ],
  });
  h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  return id;
}

type Action = { id: string; label: string; follows?: string; default?: boolean; effect?: unknown };

const LOOK_OR_SKIP: Action[] = [
  { id: "look", label: "Look into it", follows: "Its author takes it from here.", default: true },
  { id: "skip", label: "Skip it", follows: "Its author takes it from here." },
];

async function crewmateCard(actions: Action[] = LOOK_OR_SKIP) {
  prepared();
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Speed up the build",
    intent: intentOf("speed up the build"),
  });
  await tick();
  const emitCard = bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec);
  await emitCard.run({
    title: "Which module should I look at first",
    body: "<p>Paste the build log and I will pick.</p>",
    actions,
  });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await tick();
  const card = h.cardStore.listOpen().find((entry) => entry.taskId === taskId) as Card;
  return { ...h, crewmate, card };
}

/** An answer task's crewmate, and a builder grounded on that task once it closes. */
function answerAndBuilder() {
  prepared();
  const answerCrew = fakeCrewmate();
  const builderCrew = fakeCrewmate();
  const h = setup(answerCrew, {
    crewmates: [builderCrew],
    classifier: {
      classify: async (input) =>
        input.title.startsWith("Why")
          ? ({ kind: "research", source: "classifier:test", version: "kc1" } as const)
          : ({ kind: "implement", source: "classifier:test", version: "kc1" } as const),
    },
  });
  return {
    ...h,
    answer: async () => {
      const { taskId } = await h.supervisor.intake.commission({
        title: "Why did the build slow down",
        intent: { ...intentOf("why is the build slow?"), constraints: [{ kind: "read-only" }] },
      });
      await tick();
      return taskId;
    },
    build: async (basis: string) => {
      await h.supervisor.intake.commission({
        title: "Speed up page41",
        intent: intentOf("fix it then"),
        shape: { basis: h.tasks.get(basis)?.key ?? basis },
      });
      await tick();
      return builderCrew.promptCalls[0] ?? "";
    },
  };
}

function lastHeard(crewmate: ReturnType<typeof fakeCrewmate>): string {
  return crewmate.steer.mock.calls.at(-1)?.[0] ?? crewmate.promptCalls.at(-1) ?? "";
}

describe("a cut file's hint goes to the first mate only", () => {
  it("follows the pointer in a message from the main box", () => {
    prepared();
    const turn = prepareComposerTurn({
      text: "Why is the build slow?",
      files: [{ name: "build.log", text: LOG }],
    });
    expect(turn.text).toMatch(POINTER_THEN_HINT);
  });

  it("follows the pointer in a reply on a first mate card", () => {
    prepared();
    const h = setup(fakeCrewmate());
    const id = firstmateCard(h);
    const converse = vi.fn();
    h.supervisor.setFirstmateHooks({
      notifyOp: vi.fn(),
      retryConverse: vi.fn(),
      converseAboutCard: converse,
    });
    h.supervisor.cardActions.replyToCard(id, "Here it is", undefined, undefined, undefined, [
      { name: "build.log", text: LOG },
    ]);
    expect(converse).toHaveBeenCalledTimes(1);
    expect(converse.mock.calls[0]?.[1]).toMatch(POINTER_THEN_HINT);
  });

  it("follows the pointer in the files a choice on a first mate card carries", () => {
    prepared();
    const h = setup(fakeCrewmate());
    const id = firstmateCard(h);
    const before = h.ops.length;
    h.supervisor.cardActions.act(id, "look", "chrome", {
      answers: withAnythingElse([], "Here it is"),
      files: [{ name: "build.log", text: LOG }],
    });
    const told = h.ops.slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(POINTER_THEN_HINT);
  });

  it("is not in a reply a crewmate hears", async () => {
    const h = await crewmateCard();
    h.supervisor.cardActions.replyToCard(h.card.id, "Here it is", undefined, undefined, undefined, [
      { name: "build.log", text: LOG },
    ]);
    await tick();
    const heard = lastHeard(h.crewmate);
    expect(heard).toContain("[truncated ");
    expect(heard).not.toContain(CUT_FILE_FIRSTMATE_HINT);
  });

  it("is not in a choice's files a crewmate hears", async () => {
    const h = await crewmateCard();
    h.supervisor.cardActions.act(h.card.id, "look", "chrome", {
      answers: withAnythingElse([], "Here it is"),
      files: [{ name: "build.log", text: LOG }],
    });
    await tick();
    const heard = lastHeard(h.crewmate);
    expect(heard).toContain("[truncated ");
    expect(heard).not.toContain(CUT_FILE_FIRSTMATE_HINT);
  });

  it("follows the pointer when a crewmate card's choice the app carries out tells the first mate", async () => {
    const h = await crewmateCard([
      {
        id: "settings",
        label: "Open settings",
        default: true,
        effect: { kind: "open", target: "settings" },
      },
      { id: "skip", label: "Skip it", follows: "Its author takes it from here." },
    ]);
    const steers = h.crewmate.steer.mock.calls.length;
    const before = h.ops.length;
    h.supervisor.cardActions.act(h.card.id, "settings", "chrome", {
      answers: withAnythingElse([], "Here it is"),
      files: [{ name: "build.log", text: LOG }],
    });
    await tick();
    const told = h.ops.slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(POINTER_THEN_HINT);
    expect(h.crewmate.steer.mock.calls.length).toBe(steers);
  });

  it("is not in the brief of a builder grounded on an answer task whose closing choice carried a cut file", async () => {
    const h = answerAndBuilder();
    const answer = await h.answer();
    h.specs[0]?.onCard?.({
      title: "The slow module is page41",
      body: "<p>Paste the build log if you want me to check more.</p>",
      actions: [
        { id: "noted", label: "Got it", default: true },
        { id: "dig", label: "Dig further" },
      ],
    });
    await tick();
    const card = h.cardStore.listOpen().find((entry) => entry.taskId === answer) as Card;
    h.specs[0]?.onReport?.("The answer is ready.");
    h.supervisor.cardActions.act(card.id, "noted", "chrome", {
      answers: withAnythingElse([], "Here is the log"),
      files: [{ name: "build.log", text: LOG }],
    });
    await tick();
    expect(h.tasks.get(answer)).toMatchObject({ status: "done", closedReason: "answered" });
    // The answer-closed notice is where the first mate reads the files.
    const closed = h.inbox.pending(FIRSTMATE_RECIPIENT).map((wake) => renderWake(wake));
    expect(closed.join("\n")).toMatch(POINTER_THEN_HINT);
    const brief = await h.build(answer);
    expect(brief).toMatch(/\[truncated \d+ more characters; full text: /);
    expect(brief).not.toContain(CUT_FILE_FIRSTMATE_HINT);
  });

  it("is not in the brief of a builder grounded on an answer task whose closed card took a cut file", async () => {
    const h = answerAndBuilder();
    const answer = await h.answer();
    h.specs[0]?.onCard?.({
      title: "The slow module is page41",
      body: "<p>Paste the build log if you want me to check more.</p>",
      actions: [],
    });
    await tick();
    const card = h.cardStore.listOpen().find((entry) => entry.taskId === answer) as Card;
    h.tasks.close(answer, { status: "done", reason: "answered", actor: "captain" });
    await tick();
    // The closed task's card is the first mate's to answer.
    const converse = vi.fn();
    h.supervisor.setFirstmateHooks({
      notifyOp: vi.fn(),
      retryConverse: vi.fn(),
      converseAboutCard: converse,
    });
    h.supervisor.cardActions.replyToCard(
      card.id,
      "Here is the log",
      undefined,
      undefined,
      undefined,
      [{ name: "build.log", text: LOG }],
    );
    expect(converse.mock.calls[0]?.[1]).toMatch(POINTER_THEN_HINT);
    const brief = await h.build(answer);
    expect(brief).toMatch(/\[truncated \d+ more characters; full text: /);
    expect(brief).not.toContain(CUT_FILE_FIRSTMATE_HINT);
  });
});
