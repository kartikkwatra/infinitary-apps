/**
 * INF-9547's approved plan (question 1: wake), checked across the card
 * buttons below: "Words typed beside a card button reach exactly one reader,
 * once: the card's author when it hears the choice, otherwise the first
 * mate." Merge anyway is the one button both are handed, which
 * captainOverrides.checks.test.ts checks, since its merge drives real git.
 * A bounded check: each card kind below, by its author and its button's
 * effect, is pressed with each shape of field - the words alone, and the
 * words beside a note, a file, a picture or all three - on a real
 * CrewSupervisor through the crew harness, and the case counts every wake
 * the crewmate's lane and the first mate were handed that holds the words.
 * Who should hear is typed per kind from the plan, never read from the code.
 * Outside it: the open-browser button on a request card whose browser still
 * runs, which docks the card beside the page and leaves the words in the
 * field; a browser that stops between the press and the take.
 */
import type { CardNote } from "@shared/cardNotes";
import { type Card, type CardAction, withAnythingElse } from "@shared/cards";
import { type TaskBrowserFact, USE_SAVED_SIGN_IN_ACTION } from "@shared/taskBrowser";
import type { IntegrationAsk, WriteAsk } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import {
  completionBody,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  SETTLE_DISCARD,
  SETTLE_MERGE,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { initAttachmentsDir } from "../attachments";
import { initOverflowDir } from "../overflow";
import { BROWSER_SIGN_IN_STEP, EMIT_CARD_TOOL } from "../pi/cardTool";
import { bindTool } from "../session/tools";
import { seedProject } from "../workspace/seedProject";
import { STANDING_YES_ACTION_ID } from "./cardYeses";
import type { CrewmateSpec } from "./crewSession";
import { integrationApprovalCard } from "./integrationApprovalCard";
import { renderWake } from "./wakes";

fakeCrewTimersEachTest();

// The smallest real PNG: one transparent pixel.
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HJ3AAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=";

const NOTE: CardNote = {
  start: 0,
  key: "p:0",
  kind: "paragraph",
  excerpt: "Keep the current layout",
  comment: "Use the wider column here",
  line: 1,
};

/** What the card's field sends beside the words, as a press carries it. */
const FIELDS = {
  "words alone": {},
  "words and a note": { notes: [NOTE] },
  "words and a file": { files: [{ name: "crash.log", text: "panic: closed early" }] },
  "words and a picture": { images: [{ mimeType: "image/png", data: PIXEL, name: "screen.png" }] },
  "words, a note, a file and a picture": {
    notes: [NOTE],
    files: [{ name: "crash.log", text: "panic: closed early" }],
    images: [{ mimeType: "image/png", data: PIXEL, name: "screen.png" }],
  },
} as const;

type Reader = "crewmate" | "firstmate";

/**
 * A crewmate's task, its session waiting, with the stand-ins a merge and a
 * browser read: `browser` serves a task browser that hands over and takes a
 * saved sign-in while it runs, and refuses both once `stopBrowser` stopped it.
 */
async function crewTask(
  title: string,
  browser?: { saved?: boolean },
  extras: Parameters<typeof setup>[1] = {},
) {
  initAttachmentsDir(scratchDir("words-reader-attachments-"));
  initOverflowDir(scratchDir("words-reader-overflow-"));
  const crewmate = fakeCrewmate();
  const stopped: TaskBrowserFact = {
    state: "stopped",
    site: "aurora.example",
    url: "http://aurora.example/signin",
    stopped: "crewmate",
    at: Date.now(),
    session: "run-1",
    generation: 2,
  };
  const open: TaskBrowserFact = {
    state: "open",
    site: "aurora.example",
    url: "http://aurora.example/signin",
    title: "Sign in",
    session: "run-1",
    generation: 2,
  };
  const shown: { fact: TaskBrowserFact } = { fact: open };
  const browsers = {
    forTask: () => ({}),
    fact: () => shown.fact,
    withCaptain: () => false,
    requestHelp: vi.fn(async () => ({
      ok: true as const,
      handle: { session: "run-1", generation: 2 },
    })),
    takeControl: vi.fn(async () =>
      shown.fact.state === "open"
        ? ({ ok: true } as const)
        : ({ ok: false, text: "This browser stopped before you had control." } as const),
    ),
    savedSignInFor: vi.fn(() =>
      browser?.saved
        ? { site: "aurora.example", savedAt: Date.parse("2026-10-02T09:00:00Z") }
        : undefined,
    ),
    markSavedSignInFailed: vi.fn(() => false),
    grantSavedSignIn: vi.fn(async () =>
      shown.fact.state === "open"
        ? ({ ok: true } as const)
        : ({
            ok: false,
            text: "This browser is no longer running, so it cannot use your saved sign-in.",
          } as const),
    ),
  };
  const h = setup(crewmate, { ...extras, ...(browser ? { browsers: browsers as never } : {}) });
  (h.workspace.taskWorkStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
    dirty: false,
    unlandedCommits: 1,
  });
  const { taskId } = await h.supervisor.intake.commission({
    title,
    intent: intentOf(title.toLowerCase()),
    shape: { rigor_ask: "quick" },
  });
  await tick();
  vi.spyOn(h.supervisor.facts, "taskAutonomy").mockReturnValue(false);
  const emitCard = bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec);
  const endTurn = async () => {
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
  };
  const open_ = () => h.cardStore.listOpen().find((card) => card.taskId === taskId) as Card;
  /** The task's browser stops after its request card went up, before the press. */
  const stopBrowser = () => {
    shown.fact = stopped;
  };
  return { ...h, crewmate, taskId, emitCard, endTurn, openCard: open_, stopBrowser };
}

/** A card up and the harness reading who hears its press. */
type Built = {
  supervisor: ReturnType<typeof setup>["supervisor"];
  inbox: ReturnType<typeof setup>["inbox"];
  ops: string[];
  cardId: string;
  actionId: string;
  /** What a press on the app's integration approval card carries beside its choice. */
  gesture?: { id: string; offerId?: string };
};

/** A crewmate's request card for its browser, the host's saved sign-in on it when `saved`. */
async function browserRequest(browser: { saved?: boolean }) {
  const h = await crewTask("Help me book a flight to Lisbon", browser);
  await h.emitCard.run({
    title: "Sign in to aurora.example to continue the booking",
    body: "<p>Aurora needs your account to hold the fare, so I paused the browser on its sign-in page.</p>",
    browser_handoff: {
      site: "aurora.example",
      reason: "Aurora needs your account to hold the fare",
      after: "fill in the passenger details",
    },
    actions: [
      { id: "leave", label: "Leave waiting", follows: "Its author takes it from here." },
      {
        id: "sign-in",
        label: BROWSER_SIGN_IN_STEP,
        default: true,
        effect: { kind: "open", target: "browser" },
      },
    ],
  });
  await h.endTurn();
  return h;
}

const REPLY: WriteAsk = {
  id: "ask-reply",
  kind: "github",
  host: "github.com",
  place: "meter-co/meter",
  via: "project",
  own: true,
  method: "POST",
  path: "/repos/meter-co/meter/issues/141/comments",
  body: '{"body":"Thanks for the report. The fix is in the next alpha."}',
  at: 1,
};

/** A crewmate's card asking to send its kept reply, with the host's standing yes beside the send. */
async function keptWrite(standing: { covers: string }) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, {
    sendWriteAsk: vi.fn(async () => ({
      ok: true as const,
      ask: { ...REPLY, sentAt: 2 },
      call: "POST /repos/meter-co/meter/issues/141/comments",
      place: REPLY.place,
      outcome: { kind: "answered" as const, status: 201, requestId: null },
      answer: "201 Created",
    })),
  });
  seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("words-reader-meter-"),
    origin: "https://github.com/meter-co/meter.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Answer the reporter on issue 141",
    intent: intentOf("answer the reporter on issue 141"),
    repoId: "meter",
  });
  await tick();
  h.tasks.delivery.keepWriteAsk(taskId, REPLY);
  await h.specs[0]?.onCard?.({
    title: "Post the reply on issue 141?",
    body: "<p>You approved the last reply to a reporter, so I offer to make this kind standing.</p>",
    actions: [
      { id: "", label: "", effect: { kind: "request_write", ask: REPLY.id } },
      { id: "not-now", label: "Not now" },
    ],
    standing,
  });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await tick();
  const card = h.cardStore.listOpen().find((entry) => entry.taskId === taskId) as Card;
  return { ...h, crewmate, taskId, cardId: card.id };
}

const INTEGRATION_ASK: IntegrationAsk = {
  id: "pulls",
  kind: "integration",
  integration: "github",
  connection: "c-github",
  place: "GitHub",
  action: "write",
  label: "Change something on GitHub",
  description: "POST, PATCH, PUT or DELETE one path through the captain's GitHub sign-in.",
  effect: "changes",
  reason: "Open the proof pull request the task asks for.",
  signature: '["POST, PATCH, PUT or DELETE one path","changes"]',
  input: JSON.stringify({ method: "POST", path: "/repos/octo/queue-proof/pulls", body: "{}" }),
  at: 1,
};

const ASK = [
  { id: "two", label: "Two columns", follows: "Its author takes it from here.", default: true },
  { id: "keep", label: "Keep it", follows: "Its author takes it from here." },
] satisfies CardAction[];

/**
 * Every card kind the emit boundary and the host make, by author and the
 * pressed button's effect, with who hears its choice by the plan's words.
 */
const KINDS: { name: string; reader: Reader; build: () => Promise<Built> }[] = [
  {
    name: "a crewmate's choice with no effect",
    reader: "crewmate",
    build: async () => {
      const h = await crewTask("Redesign the settings page");
      await h.emitCard.run({ title: "Which layout", body: "<p>Pick one.</p>", actions: ASK });
      await h.endTurn();
      return { ...h, cardId: h.openCard().id, actionId: "two" };
    },
  },
  {
    name: "a crewmate merge card's Merge",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Ship the settings page");
      h.specs[0]?.onCard?.({
        requiredActions: [],
        title: "The settings page is ready to merge",
        body: completionBody("<p>The settings page uses two columns.</p>"),
        actions: [
          { id: "land", label: "Merge", default: true, effect: SETTLE_MERGE },
          { id: "discard", label: "Discard", danger: true, effect: SETTLE_DISCARD },
        ],
      });
      await h.endTurn();
      return { ...h, cardId: h.openCard().id, actionId: "merge" };
    },
  },
  {
    name: "a crewmate merge card's Discard",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Ship the settings page");
      h.specs[0]?.onCard?.({
        requiredActions: [],
        title: "The settings page is ready to merge",
        body: completionBody("<p>The settings page uses two columns.</p>"),
        actions: [
          { id: "land", label: "Merge", default: true, effect: SETTLE_MERGE },
          { id: "discard", label: "Discard", danger: true, effect: SETTLE_DISCARD },
        ],
      });
      await h.endTurn();
      return { ...h, cardId: h.openCard().id, actionId: "discard" };
    },
  },
  {
    name: "a crewmate's button that opens Settings",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Sign in to the forge");
      await h.emitCard.run({
        title: "Sign in to the forge in Settings",
        body: "<p>The forge needs your sign-in.</p>",
        actions: [
          {
            id: "open",
            label: "Open Settings",
            default: true,
            effect: { kind: "open", target: "settings" },
          },
          { id: "later", label: "Later", follows: "Its author takes it from here." },
        ],
      });
      await h.endTurn();
      return { ...h, cardId: h.openCard().id, actionId: "open" };
    },
  },
  {
    name: "a crewmate's open-browser button whose browser is gone",
    reader: "crewmate",
    build: async () => {
      const h = await browserRequest({});
      h.stopBrowser();
      return { ...h, cardId: h.openCard().id, actionId: "sign-in" };
    },
  },
  {
    name: "a crewmate's saved sign-in button whose browser runs",
    reader: "firstmate",
    build: async () => {
      const h = await browserRequest({ saved: true });
      return { ...h, cardId: h.openCard().id, actionId: USE_SAVED_SIGN_IN_ACTION };
    },
  },
  {
    name: "a crewmate's saved sign-in button whose browser is gone",
    reader: "crewmate",
    build: async () => {
      const h = await browserRequest({ saved: true });
      h.stopBrowser();
      return { ...h, cardId: h.openCard().id, actionId: USE_SAVED_SIGN_IN_ACTION };
    },
  },
  {
    name: "a crewmate's kept write's send",
    reader: "firstmate",
    build: async () => {
      const h = await keptWrite({ covers: "Post replies to reporters on this project's issues" });
      return { ...h, actionId: "send" };
    },
  },
  {
    name: "a crewmate's kept write's Yes, and make it standing",
    reader: "firstmate",
    build: async () => {
      const h = await keptWrite({ covers: "Post replies to reporters on this project's issues" });
      return { ...h, actionId: STANDING_YES_ACTION_ID };
    },
  },
  {
    name: "the app's integration approval card for a crewmate's call",
    reader: "crewmate",
    build: async () => {
      const h = await crewTask("Open the proof pull request", undefined, {
        sendTakenIntegrationAsk: vi.fn(async (_taskId, taken) => ({
          ok: true as const,
          ask: "ask" in taken ? taken.ask : INTEGRATION_ASK,
          call: INTEGRATION_ASK.action,
          place: INTEGRATION_ASK.place,
          outcome: { kind: "ran" as const },
          answer: '{"opened":"pulls"}',
        })),
      });
      h.tasks.delivery.keepWriteAsk(h.taskId, INTEGRATION_ASK);
      h.supervisor.cards.put(
        integrationApprovalCard(INTEGRATION_ASK, {
          id: h.taskId,
          title: "Open the proof pull request",
        }),
      );
      const cardId = `integration-ask-${INTEGRATION_ASK.id}`;
      return {
        ...h,
        cardId,
        actionId: "once",
        gesture: { id: "gesture-0001", offerId: h.supervisor.cards.get(cardId)?.offerId },
      };
    },
  },
  {
    name: "the first mate's choice with no effect",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Redesign the settings page");
      const cardId = h.supervisor.cards.addFirstmateCard({
        id: "fm-layout",
        title: "Pick the settings layout",
        body: "<p>Pick one.</p>",
        actions: ASK,
      });
      h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
      return { ...h, cardId, actionId: "two" };
    },
  },
  {
    name: "the first mate's merge card for a pull request it reviewed",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Ship the settings page");
      vi.spyOn(h.supervisor.settling.kept, "requestMerge").mockResolvedValue(undefined as never);
      h.supervisor.cards.hostCards.raiseHostCard({
        id: "fm-pull-merge",
        taskId: h.taskId,
        title: "Merge the settings page pull request",
        meta: "the first mate",
        body: "<p>The review found nothing to fix.</p>",
        actions: [{ id: "merge", label: "Merge", default: true }],
      });
      // The first mate's own card, as check_change pull's review shows it.
      h.supervisor.cards.put({
        ...(h.supervisor.cards.get("fm-pull-merge") as Card),
        author: "firstmate",
        actions: [
          {
            id: "merge",
            label: "Merge",
            default: true,
            effect: { kind: "merge", review: "r-1", after: "continue" },
          },
        ],
      });
      return { ...h, cardId: "fm-pull-merge", actionId: "merge" };
    },
  },
  {
    name: "the first mate's button that opens Settings",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Redesign the settings page");
      const cardId = h.supervisor.cards.addFirstmateCard({
        id: "fm-settings",
        title: "Open Settings to sign in again",
        body: "<p>Your sign-in ended.</p>",
        actions: [
          {
            id: "open",
            label: "Open Settings",
            default: true,
            effect: { kind: "open", target: "settings" },
          },
          { id: "later", label: "Later", follows: "Its author takes it from here." },
        ],
      });
      h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
      return { ...h, cardId, actionId: "open" };
    },
  },
  {
    name: "an app card's own button that nobody answers",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Redesign the settings page");
      h.supervisor.hostOps.setPluginConsent({ add: vi.fn(), decline: vi.fn() } as never);
      h.supervisor.cards.hostCards.raiseHostCard({
        id: "card-plugin-weather",
        title: "Add the weather plugin?",
        meta: "the app",
        body: "<p>It asks to read your tasks.</p>",
        actions: [
          {
            id: "decline",
            label: "Not now",
            effect: { kind: "host", op: "decline-plugin", arg: "weather" },
          },
        ],
      });
      return { ...h, cardId: "card-plugin-weather", actionId: "decline" };
    },
  },
  {
    name: "an app card the first mate answers, its plain choice",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Redesign the settings page");
      h.supervisor.cards.hostCards.raiseHostCard({
        id: "card-app-firstmate",
        title: "Your first mate paused",
        meta: "the app",
        body: "<p>Pick one.</p>",
        answeredBy: "firstmate",
        actions: ASK,
      });
      return { ...h, cardId: "card-app-firstmate", actionId: "two" };
    },
  },
  {
    name: "an app card for a crewmate's ask, its plain choice",
    reader: "crewmate",
    build: async () => {
      const h = await crewTask("Wire up the checkout");
      h.supervisor.cards.hostCards.raiseHostCard({
        id: "card-app-asker",
        taskId: h.taskId,
        title: "Keep the Stripe test key",
        meta: "the app",
        body: "<p>Pick one.</p>",
        answeredBy: "crewmate",
        actions: ASK,
      });
      return { ...h, cardId: "card-app-asker", actionId: "two" };
    },
  },
  {
    name: "an app card for a crewmate's ask, its own button",
    reader: "crewmate",
    build: async () => {
      const h = await crewTask("Wire up the checkout");
      h.supervisor.hostOps.setPluginConsent({ add: vi.fn(), decline: vi.fn() } as never);
      h.supervisor.cards.hostCards.raiseHostCard({
        id: "card-app-asker-op",
        taskId: h.taskId,
        title: "Add the weather plugin for this task?",
        meta: "the app",
        body: "<p>It asks to read your tasks.</p>",
        answeredBy: "crewmate",
        actions: [
          {
            id: "decline",
            label: "Not now",
            effect: { kind: "host", op: "decline-plugin", arg: "weather" },
          },
        ],
      });
      return { ...h, cardId: "card-app-asker-op", actionId: "decline" };
    },
  },
  {
    name: "an app card nobody reads, its plain choice",
    reader: "firstmate",
    build: async () => {
      const h = await crewTask("Redesign the settings page");
      h.supervisor.cards.hostCards.raiseHostCard({
        id: "card-app-nobody",
        title: "A new version is ready",
        meta: "the app",
        body: "<p>Pick one.</p>",
        actions: ASK,
      });
      return { ...h, cardId: "card-app-nobody", actionId: "two" };
    },
  },
];

const CASES = KINDS.flatMap((kind) =>
  Object.entries(FIELDS).map(([field, carried]) => ({ kind, field, carried })),
);

describe("words typed beside a card button reach exactly one reader, once", () => {
  it.each(CASES)("$kind.name, with $field", async ({ kind, field, carried }) => {
    const h = await kind.build();
    const words = `Words for ${kind.name} with ${field}`;
    const before = h.ops.length;
    const taskId = h.supervisor.cards.get(h.cardId)?.taskId;
    const lane: string[] = [];
    const listening = h.inbox.onEnqueue((row) => {
      if (row.recipient === taskId) lane.push(renderWake(row));
    });
    h.supervisor.cardActions.act(
      h.cardId,
      h.actionId,
      "chrome",
      { answers: withAnythingElse([], words), ...carried },
      h.gesture,
    );
    await tick();
    await tick();
    listening();
    const heard = {
      firstmate: h.ops.slice(before).filter((line) => line.includes(words)).length,
      crewmate: lane.filter((text) => text.includes(words)).length,
    };
    expect(heard).toEqual({
      firstmate: kind.reader === "firstmate" ? 1 : 0,
      crewmate: kind.reader === "crewmate" ? 1 : 0,
    });
  });
});
