/**
 * Critique on a ready plan card (#426's plan, part critique-button;
 * docs/delivery-rigor.md, "Critiquing a plan"). The captain's words: the app
 * adds Critique to a ready plan card while no critique is open on the version
 * shown, left of the default so it takes the 2 key, and Critique again once
 * the plan changed; the press closes, approves and files nothing; it starts
 * a review child of the planner; the findings go to the planner once; and
 * the card says what the critique found. INF-16580's part
 * critique-sends-card-away, the captain's words: "dismiss the plan card and
 * let it come back when critique is done" - the press takes the card off
 * the stack, says so in its thread and on the feed, and the card comes back
 * once the critique is in. INF-22242, the captain's words: "make it more
 * clear what the outcome of the advise is" - a block opens the card with how
 * many problems are serious, each in one sentence, what the critic would do
 * instead, and whether the plan was revised since, on every later version;
 * running, not run and clear critiques get their own headline.
 */

import { randomBytes } from "node:crypto";
import type { BrowserPushSubscription } from "@shared/browserPush";
import { onStage } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import {
  isPlanCritique,
  PLAN_CRITIQUE_ACTION,
  type PlanCritiqueVerdict,
} from "@shared/planCritique";
import { asksTheSame } from "@shared/quietRevision";
import { workPostureLabel } from "@shared/workPostureWords";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  askedOn,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { BrowserPushes } from "../browsers/browserPushes";
import { newVapidKeys } from "../browsers/webPush";
import { startHomeNotifier } from "../homeNotifier";
import { initOverflowDir } from "../overflow";
import { lintCardShape } from "../pi/cardLint";
import type { RouteResult } from "../routing/router";
import type { TaskRecord } from "../storage/taskRecords";
import { graphFor, type LiveFacts, viewOf } from "../tasks/taskView";
import { seedProject } from "../workspace/seedProject";
import { taskResultResponse } from "./answerTaskResponse";
import { automaticChoice } from "./automaticChoice";
import { cardChanges } from "./cardChanges";
import { JOB_BOUND_MS } from "./idleLadder";
import { critiqueActionFor, drawnWithCritique } from "./planCritiqueDraw";
import { PLAN_CRITIQUE_FINDINGS_OPENING } from "./planCritiqueWords";

/** A task view with none of the live facts a board push adds. */
const NO_FACTS: LiveFacts = {
  waits: undefined,
  repo: undefined,
  posture: undefined,
  place: undefined,
  computerMove: undefined,
  startAttempt: undefined,
  lineWait: undefined,
};

fakeCrewTimersEachTest();
// The plan card a critique reads is kept where pasted files are.
initOverflowDir(scratchDir("plan-critique-overflow-"));

/** The model routing gives the critique; the block names a model without a display name by its id. */
const CRITIC_MODEL = "mock-1";

const PLAN = {
  id: "meter-plan",
  title: "Plan: read the meter on its first paint",
  body: "<p>The plan reads the meter once on the first paint.</p>",
  actions: [
    { id: "build", label: "Build it", default: true },
    { id: "later", label: "Save and defer" },
  ],
};

const VERDICT: PlanCritiqueVerdict = {
  verdict: "findings",
  findings: [
    {
      id: "F1",
      seriousness: "serious",
      where: "whole plan",
      sentence: "A second read path beside the poll can disagree with it.",
      instead: "Start the poll at once.",
      way: "change-plan",
      evidence: "The plan's body says the poll starts after the window shows.",
    },
    {
      id: "F2",
      seriousness: "worth-raising",
      where: "section Why",
      sentence: "The ask names only the dash, not a docs page.",
      instead: "Ask whether the page is wanted.",
      way: "ask-captain",
      evidence: "The captain's words.",
    },
  ],
  blocked_reason: "",
};

/**
 * Until the critic hears its brief: its start hands the plan card over as a
 * file, which reads it from disk, so the fake clock alone does not get there.
 * The disk's pace is the machine's, so the wait is bounded by the real clock
 * (`hrtime`, which the fake timers leave alone), while the fake clock moves at
 * most 40 ticks, as far as the start's own timers need.
 */
async function briefed(critic: ReturnType<typeof fakeCrewmate>): Promise<void> {
  const deadline = process.hrtime.bigint() + 20_000_000_000n;
  for (let round = 0, ticks = 0; critic.promptCalls.length === 0; round += 1) {
    if (process.hrtime.bigint() > deadline) break;
    await new Promise((resolve) => setImmediate(resolve));
    if (round % 50 === 0 && ticks < 40) {
      ticks += 1;
      await tick();
    }
  }
  expect(critic.promptCalls).toHaveLength(1);
}

async function planned(
  card: Record<string, unknown> = PLAN,
  routing: Parameters<typeof setup>[1] = {
    routedModel: { provider: "fm-mock", id: CRITIC_MODEL },
  },
  critic = fakeCrewmate(),
) {
  const planner = fakeCrewmate();
  const h = setup(planner, { crewmates: [critic], ...routing });
  seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/meter-co/meter.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Plan the meter's first paint",
    intent: {
      ...intentOf("plan reading the meter on its first paint"),
      constraints: [{ kind: "read-only" }],
    },
    repoId: "meter",
    shape: { kind: "plan" },
  });
  await tick();
  await h.specs[0]?.onCard?.(card as never);
  await endTurn(planner, taskId, "The plan is up.");
  await tick();
  const shown = () => h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  const critiques = () =>
    h.tasks.graph.children(taskId).filter((child) => isPlanCritique(child.shape));
  const resolved = () =>
    h.tasks.timeline(taskId).filter((event) => event.kind === "card_resolved").length;
  const press = (words?: string) => {
    const card = shown();
    if (!card) throw new Error("no plan card");
    return h.supervisor.cardActions.act(
      card.id,
      PLAN_CRITIQUE_ACTION,
      "chrome",
      words
        ? { answers: [{ name: "anything_else", values: [], changed: true, written: words }] }
        : undefined,
    );
  };
  /** Every arrival of the plan card on the stack, oldest first. */
  const raised = () => h.tasks.timeline(taskId).filter((event) => event.kind === "card_raised");
  /** The critique's verdict, then the planner's turn that reads it. */
  const verdict = async (result: Record<string, unknown> = VERDICT) => {
    const critique = critiques()[0];
    if (!critique) throw new Error("no critique started");
    await h.specs[1]?.onReport?.("Critiqued the plan.", undefined, { result });
    await reportTurn(critic, critique.id, "Critiqued the plan.");
    await tick();
  };
  return { ...h, planner, critic, taskId, shown, critiques, resolved, press, raised, verdict };
}

function stacked(card: Parameters<typeof onStage>[0] | undefined): boolean {
  if (!card) throw new Error("no plan card");
  return onStage(card);
}

describe("Critique on a ready plan card", () => {
  it("is offered after the plan's own choices, so the footer puts it left of the default", async () => {
    const h = await planned();
    const actions = h.shown()?.actions ?? [];
    // The footer draws the app's ghost Decline first, then the rest in order with the default last.
    expect(
      actions.filter((action) => action.variant !== "ghost" && !action.default).at(-1),
    ).toMatchObject({
      id: PLAN_CRITIQUE_ACTION,
      label: m.cardPlanCritique(),
      critique: true,
    });
    expect(actions.filter((action) => action.critique)).toHaveLength(1);
    expect(actions.find((action) => action.default)?.id).toBe("build");
  });

  it("is not offered on a plan card that still asks a question", async () => {
    const h = await planned({ ...PLAN, asking: true });
    expect(h.shown()?.actions.some((action) => action.critique)).toBe(false);
  });

  it("takes the card off the stack, resolves nothing and starts one critique child of the planner", async () => {
    const h = await planned();
    const cardId = h.shown()?.id;
    expect(stacked(h.shown())).toBe(true);
    expect(h.press("Look hard at part two")).toEqual({});
    await tick();
    // Every window and phone reads this snapshot; the card in it waits off the stack.
    expect(h.shown()?.id).toBe(cardId);
    expect(stacked(h.shown())).toBe(false);
    expect(h.supervisor.cards.place(cardId as string)).toMatchObject({ place: "waiting" });
    expect(h.resolved()).toBe(0);
    expect(h.tasks.get(h.taskId)?.status).not.toBe("done");
    const [critique] = h.critiques();
    expect(h.critiques()).toHaveLength(1);
    expect(critique?.parentId).toBe(h.taskId);
    // The words sent with the press reach the critic's brief.
    expect(critique?.prompt ?? "").toContain("Look hard at part two");
    // While it runs, the card offers no Critique and says it runs.
    expect(h.shown()?.actions.some((action) => action.critique)).toBe(false);
    expect(h.shown()?.body).toContain("data-inf-plan-critique-block");
  });

  it("writes one started line, with the press's words, in the card's thread and on the feed", async () => {
    const h = await planned();
    const cardId = h.shown()?.id as string;
    h.press("Look hard at part two");
    await tick();
    const line = m.cardPlanCritiqueStartedWords({ words: "Look hard at part two" });
    const thread = h.supervisor.cards.messages(cardId).filter((message) => message.who === "host");
    expect(thread.map((message) => message.text)).toEqual([line]);
    const feed = h.tasks
      .timeline(h.taskId)
      .filter((event) => event.kind === "note" && event.data?.feedLine === true);
    expect(feed.map((event) => event.text)).toEqual([line]);
  });

  it("words the started line without words when the press sent none", async () => {
    const h = await planned();
    const cardId = h.shown()?.id as string;
    h.press();
    await tick();
    expect(
      h.supervisor.cards
        .messages(cardId)
        .filter((message) => message.who === "host")
        .map((message) => message.text),
    ).toEqual([m.cardPlanCritiqueStarted()]);
  });

  it("says on the planner's row that the critique runs, on its model", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const posture = h.supervisor.postures.workPosture(h.tasks.get(h.taskId) as never);
    expect(posture).toMatchObject({ state: "active", critique: { model: CRITIC_MODEL } });
    expect(workPostureLabel(posture)).toBe(m.taskPostureCritique({ model: CRITIC_MODEL }));
  });

  it("comes back once, unread, at the planner's close-out after the findings", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const arrivals = h.raised().length;
    await h.verdict();
    // The verdict is in, and the planner's turn that reads it still runs.
    expect(stacked(h.shown())).toBe(false);
    await endTurn(h.planner, h.taskId, "Read the critique.");
    await tick();
    expect(stacked(h.shown())).toBe(true);
    expect(h.shown()?.seen).toBe(false);
    const back = h.raised().slice(arrivals);
    expect(back).toHaveLength(1);
    // Back from its critique, it is the captain's to answer: Decide automatically never takes it.
    expect(back[0]?.data).toMatchObject({ cardId: h.shown()?.id, returned: true });
    expect(h.resolved()).toBe(0);
  });

  // INF-17646's plan, part followup-priority: "a report wakes the first mate for a high filing".
  // The app hands a critique to its planner itself, so only the filing brings the first mate.
  it("wakes the first mate for a high follow-up its critic filed, and for nothing else of its report", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const heard = () => h.ops.filter((line) => line.includes("reported on"));
    const before = heard().length;
    h.specs[1]?.onFollowup?.({
      title: "The meter loses its first reading",
      goal: "The first reading shows.",
      why: "The person never sees it.",
      priority: "high",
    });
    await h.verdict();
    await vi.waitFor(() => expect(heard()).toHaveLength(before + 1));
    expect(heard().at(-1)).toContain('"The meter loses its first reading" (high priority,');
    expect(heard().at(-1)).toContain("only what it filed needs you");
  });

  // INF-20630's review: a return that asks what the card asked read as read through the sighting from before the
  // press, so no phone or browser heard of it, or a phone's notice was withdrawn as it landed. docs/delivery-rigor.md,
  // "Critiquing a plan", has it come back "unread, as an arrival with the phones' notice".
  describe("comes back unread though nothing on it changed, and tells a paired phone and a paired browser", () => {
    const RELAY = "https://relay.test/v1/push";
    const SERVICE: BrowserPushSubscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/harbour",
      // A browser's public key, as one hands it (RFC 8291, appendix A).
      p256dh:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    };
    afterEach(() => vi.unstubAllGlobals());

    /** The plan card, read and sent to its critique, with one phone and one browser paired and someone at a computer. */
    async function awayOnceRead(beforePress?: (h: Awaited<ReturnType<typeof planned>>) => unknown) {
      const posts: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        posts.push(
          url === RELAY
            ? "phone"
            : url === SERVICE.endpoint
              ? "browser"
              : (url.split("/").at(-1) ?? url),
        );
        return new Response(null, { status: 204 });
      });
      const h = await planned();
      const phone = {
        token: "5f3c8e1a9b2d4c6e8f0a1b3c5d7e9f1a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e",
        environment: "production" as const,
        grant: `1797811200.${"A".repeat(43)}`,
        key: randomBytes(32).toString("base64url"),
        withdrawals: true as const,
      };
      const keys = newVapidKeys();
      const { notifier, someoneHere } = startHomeNotifier({
        host: { notifications: { supported: () => false, focused: () => false, show: () => {} } },
        settings: { getNotificationsEnabled: () => true, getFocusMode: () => false },
        devices: {
          pushTargets: () => [{ deviceId: "phone-1", registration: phone }],
          forgetPush: () => {},
          letterBoxes: () => [],
          noteLetterRead: () => {},
          takeLetter: () => "ignored",
        },
        relayUrl: RELAY,
        browsers: new BrowserPushes({
          records: {
            targets: () => [{ browserId: "browser-1", subscription: SERVICE }],
            subscriptionOf: () => SERVICE,
            vapidKeys: () => keys,
            forget: () => {},
          },
          allowed: () => true,
          onProblem: () => {},
        }),
        tasks: h.tasks,
        repos: h.repos,
        cardStore: h.cardStore,
        stack: () => h.supervisor.cards.ended.stack(),
        board: () => undefined,
        homeName: () => "Mac mini",
      });
      /** Lets the core settle and hands on each cards broadcast it made. */
      const settled = async () => {
        await tick();
        for (const cards of h.cardBroadcasts.splice(0)) notifier.observe(cards);
      };
      const see = () => {
        const card = h.shown();
        if (!card?.lifecycleId || !card.currentUpdateId) throw new Error("no released plan card");
        h.supervisor.cards.seenUpdate(card.id, card.lifecycleId, card.currentUpdateId);
      };
      someoneHere.own(true);
      await settled();
      see();
      await settled();
      await beforePress?.(h);
      h.press();
      await briefed(h.critic);
      await settled();
      expect(stacked(h.shown())).toBe(false);
      const back = async () => {
        await h.verdict({ verdict: "clear", findings: [], blocked_reason: "" });
        await endTurn(h.planner, h.taskId, "The critique found nothing.");
        await settled();
        expect(stacked(h.shown())).toBe(true);
        expect(h.shown()?.currentUpdateSeen).toBe(false);
      };
      return { posts, back, see, settled, leave: () => someoneHere.own(false) };
    }

    it("at once when nobody is at a computer, and the phone keeps its notice until the card is seen", async () => {
      const { posts, back, see, settled, leave } = await awayOnceRead();
      leave();
      expect(posts).toEqual([]);
      await back();
      await settled();
      expect(posts.sort()).toEqual(["browser", "phone"]);
      see();
      await settled();
      expect(posts).toEqual(["browser", "phone", "withdraw"]);
    });

    it("as the last person leaves without seeing it", async () => {
      const { posts, back, leave } = await awayOnceRead();
      await back();
      expect(posts).toEqual([]);
      leave();
      expect(posts.sort()).toEqual(["browser", "phone"]);
    });

    it("when the press came while the planner's newer version, asking the same, still waited", async () => {
      const { posts, back, leave } = await awayOnceRead(async (h) => {
        await h.specs[0]?.onCard?.({ ...PLAN, width: "wide" } as never);
        // The planner's turn has not ended, so the stage still shows the version that was read.
        expect(h.shown()).toMatchObject({ width: "regular", currentUpdateSeen: true });
      });
      leave();
      await back();
      expect(posts.sort()).toEqual(["browser", "phone"]);
    });

    it("never once someone saw it back, though they leave right after", async () => {
      const { posts, back, see, leave } = await awayOnceRead();
      await back();
      see();
      leave();
      expect(posts).toEqual([]);
    });
  });

  it("comes back at the planner's close-out after a clear verdict too", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    await h.verdict({ verdict: "clear", findings: [], blocked_reason: "" });
    expect(stacked(h.shown())).toBe(false);
    await endTurn(h.planner, h.taskId, "The critique found nothing.");
    await tick();
    expect(stacked(h.shown())).toBe(true);
  });

  it("stays away through a planner turn that ends while the critique still runs", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    await h.supervisor.steer.steerCrewmate(h.taskId, "Carry on.", "firstmate");
    await tick();
    await endTurn(h.planner, h.taskId, "Carried on.");
    await tick();
    expect(stacked(h.shown())).toBe(false);
  });

  it("comes back at the background-job bound when nothing else brings it", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    await vi.advanceTimersByTimeAsync(JOB_BOUND_MS);
    expect(stacked(h.shown())).toBe(false);
    // The shared tick's pass ends a hold whose end writes nothing.
    await h.supervisor.watch.pollCheckWatches(Date.now());
    await tick();
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run?.state).toBe("running");
    expect(stacked(h.shown())).toBe(true);
  });

  // The approved plan for Advise, whose life Critique shares: a card comes back "at once when the advice did not run".
  it("comes back at launch with Critique when the app quit before its critique started", async () => {
    const h = await planned();
    vi.spyOn(h.supervisor.intake, "commissionCritique").mockReturnValue(new Promise(() => {}));
    h.press();
    await tick();
    expect(stacked(h.shown())).toBe(false);
    h.supervisor.disposeAll();
    const again = reboot(
      h,
      vi.fn(async () => h.planner),
    );
    const card = again.cards.snapshot().find((entry) => entry.taskId === h.taskId);
    expect(stacked(card)).toBe(true);
    expect(card?.body).toContain(m.cardCritiqueStopped());
    expect(card?.actions.filter((action) => action.critique)).toHaveLength(1);
  });

  it("stays up once opened early, through the planner's answer to a reply while the critique runs", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const cardId = h.shown()?.id as string;
    h.supervisor.cards.showOpenCard(cardId);
    await tick();
    h.supervisor.cardActions.replyToCard(cardId, "Why part two first?");
    await tick();
    // The planner answers in its thread; that turn's close-out must not take the card off again.
    h.specs[0]?.onReply?.({
      cardId,
      text: "Part two reads what part one starts.",
      answersMessage: askedOn(h.supervisor, cardId),
    });
    await endTurn(h.planner, h.taskId, "Answered the question.");
    await tick();
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run?.state).toBe("running");
    // Released, not held: the stage shows the answered version, not the one under the reply.
    expect(h.shown()?.awaiting).toBeUndefined();
    expect(stacked(h.shown())).toBe(true);
  });

  it("comes back at once when the findings cannot reach the planner", async () => {
    const h = await planned();
    vi.spyOn(h.supervisor.steer, "steerInternal").mockRejectedValue(
      new Error("the planner is gone"),
    );
    h.press();
    await briefed(h.critic);
    await h.verdict();
    await tick();
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run?.state).toBe("done");
    expect(stacked(h.shown())).toBe(true);
  });

  it("leaves Waiting on you while away, names the away card, and the idle ladder still counts the card as up", async () => {
    const h = await planned();
    const options = {
      tasks: h.tasks,
      cards: {
        listOpen: () => h.supervisor.cards.snapshot(),
        snapshot: () => h.supervisor.cards.snapshot(),
      },
      now: Date.now,
    };
    const view = () => {
      const record = h.tasks.get(h.taskId) as TaskRecord;
      return viewOf(options, record, graphFor(options, [record]), new Map(), NO_FACTS);
    };
    expect(view().flags.needsYou).toBe(true);
    const plan = h.shown()?.id as string;
    expect(view().awayCardId).toBeUndefined();
    h.press();
    await briefed(h.critic);
    expect(view().flags.needsYou).toBe(false);
    // The task names its away card, so its row, record and phones bring it forward when opened.
    expect(view().awayCardId).toBe(plan);
    expect(h.supervisor.waits.witnesses(h.taskId, Date.now()).decisionCardOpen).toBe(true);
    await h.verdict();
    await endTurn(h.planner, h.taskId, "Read the critique.");
    await tick();
    expect(stacked(h.shown())).toBe(true);
    expect(view().flags.needsYou).toBe(true);
    expect(view().awayCardId).toBeUndefined();
    // Back on the stack, the card is no longer away: a reply under it keeps Waiting on you, as on any card.
    const cardId = h.shown()?.id as string;
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run?.awayAt).toBeUndefined();
    h.supervisor.cardActions.replyToCard(cardId, "Why only one part?");
    await tick();
    expect(view().flags.needsYou).toBe(true);
  });

  it("leaves Waiting on you while away even when the planner reported waiting on the captain for the card", async () => {
    const h = await planned();
    const options = {
      tasks: h.tasks,
      cards: {
        listOpen: () => h.supervisor.cards.snapshot(),
        snapshot: () => h.supervisor.cards.snapshot(),
      },
      now: Date.now,
    };
    const view = () => {
      const record = h.tasks.get(h.taskId) as TaskRecord;
      return viewOf(options, record, graphFor(options, [record]), new Map(), NO_FACTS);
    };
    const cardId = h.shown()?.id as string;
    await h.supervisor.steer.steerCrewmate(h.taskId, "Report where the plan stands.", "firstmate");
    await tick();
    await h.specs[0]?.onReport?.("The plan is up.", undefined, {
      wait: { reason: "The plan card waits on the captain.", cardId },
    });
    await endTurn(h.planner, h.taskId, "The plan is up.");
    await tick();
    expect(h.tasks.get(h.taskId)?.delivery?.captainWait?.cardId).toBe(cardId);
    h.press();
    await briefed(h.critic);
    expect(view().flags.needsYou).toBe(false);
  });

  it("opened early, shows its running block and its default still answers the plan", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const cardId = h.shown()?.id as string;
    h.supervisor.cards.showOpenCard(cardId);
    await tick();
    expect(stacked(h.shown())).toBe(true);
    expect(h.shown()?.body).toContain(m.cardCritiqueRunning({ model: CRITIC_MODEL }));
    await h.supervisor.cardActions.act(cardId, "build", "chrome");
    await tick();
    expect(h.resolved()).toBe(1);
  });

  it("keeps the planner's report in the critic's basis, with no review assignment named", async () => {
    // The planner's turn ended with "The plan is up.", its recorded answer.
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const brief = h.critic.promptCalls[0] ?? "";
    expect(brief).toContain("Its report - the final answer it recorded:\nThe plan is up.");
    expect(brief).not.toContain("your review assignment carries");
  });

  // INF-16549: the captain's words a first mate's review_of start carried
  // reached no critic, while a code review's start keeps its own.
  it("serves the words a review_of start carried to its critic under their own line, never as press words", async () => {
    const h = await planned();
    const asked = "Critique the meter plan; I worry the poll misses the first paint.";
    await h.supervisor.intake.commission({
      title: "Critique the plan",
      intent: intentOf(asked),
      shape: { review_of: h.taskId },
    });
    await briefed(h.critic);
    const brief = h.critic.promptCalls[0] ?? "";
    expect(brief).toContain(
      "The captain's words the plan was made for, verbatim:\nplan reading the meter on its first paint\n\nThe plan's goal: plan reading the meter on its first paint\n\nThe captain's words the first mate started this critique with, verbatim:\nCritique the meter plan; I worry the poll misses the first paint.\n",
    );
    expect(brief).not.toContain("sent with the Critique press");
    // The press's words are what the planner's notice quotes, so a start without a press leaves none.
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run).toMatchObject({ state: "running" });
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run?.words).toBeUndefined();
  });

  it("serves no start words when a review_of start carried the plan's own words", async () => {
    const h = await planned();
    await h.supervisor.intake.commission({
      title: "Critique the plan",
      intent: intentOf("plan reading the meter on its first paint"),
      shape: { review_of: h.taskId },
    });
    await briefed(h.critic);
    expect(h.critic.promptCalls[0]).not.toContain("the first mate started this critique with");
  });

  it("draws its block and hides Critique without the card reading as revised", async () => {
    const h = await planned();
    const before = h.shown();
    if (!before) throw new Error("no plan card");
    h.press();
    await briefed(h.critic);
    const after = h.shown();
    if (!after) throw new Error("no plan card");
    expect(after.body).not.toBe(before.body);
    expect(cardChanges(before, after, 0)).toBeUndefined();
    expect(asksTheSame(before, after)).toBe(true);
  });

  it("sends the verdict to the planner once, says what it found on the card and closes the critique", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const critique = h.critiques()[0];
    if (!critique) throw new Error("no critique started");
    const running = h.shown();
    if (!running) throw new Error("no plan card");
    const before = h.planner.promptCalls.length;
    await h.specs[1]?.onReport?.("Critiqued the plan.", undefined, { result: VERDICT });
    await reportTurn(h.critic, critique.id, "Critiqued the plan.");
    await tick();
    const told = h.planner.promptCalls
      .slice(before)
      .filter((prompt) => prompt.includes(PLAN_CRITIQUE_FINDINGS_OPENING));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("F1 (serious");
    expect(told[0]).toContain("F2 (worth-raising");
    expect(h.tasks.get(critique.id)?.status).toBe("done");
    expect(h.shown()?.body).toContain(
      m.cardCritiqueFoundBoth({ model: CRITIC_MODEL, serious: 1, worthRaising: "1" }),
    );
    // A finished critique at this very version offers no Critique until the plan changes.
    expect(h.shown()?.actions.some((action) => action.critique)).toBe(false);
    const done = h.shown();
    if (!done) throw new Error("no plan card");
    expect(asksTheSame(running, done)).toBe(true);
  });

  it("never answers the plan, and Decide automatically still takes the plan's own default", async () => {
    const h = await planned();
    const card = h.shown();
    if (!card) throw new Error("no plan card");
    const record = h.tasks.get(h.taskId);
    expect(
      taskResultResponse(card, record, { how: "chose", action: PLAN_CRITIQUE_ACTION }, "captain"),
    ).toBe(false);
    expect(taskResultResponse(card, record, { how: "chose", action: "build" }, "captain")).toBe(
      true,
    );
    const choice = automaticChoice(card, {
      setting: { value: "choose", source: "task" },
      task: { status: "active", kind: "work", repoKind: "clone", unsafeDataReader: false },
      allowance: false,
      validationDecision: false,
    });
    expect(choice?.action.id).toBe("build");
  });

  it("is not counted among the plan's own choices by the card lint", () => {
    const actions = [
      { id: "build", label: "Build it", default: true },
      { id: "later", label: "Save and defer" },
      { id: "narrow", label: "Build part one only" },
      { id: PLAN_CRITIQUE_ACTION, label: m.cardPlanCritique(), critique: true as const },
    ];
    expect(lintCardShape({ title: PLAN.title, body: PLAN.body, actions })).toBeUndefined();
  });

  it("offers Critique again once the planner revises the card, and still says what the critique found", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const critique = h.critiques()[0];
    if (!critique) throw new Error("no critique started");
    await h.specs[1]?.onReport?.("Critiqued the plan.", undefined, { result: VERDICT });
    await reportTurn(h.critic, critique.id, "Critiqued the plan.");
    await tick();
    const critiqued = h.shown();
    if (!critiqued) throw new Error("no plan card");
    await h.specs[0]?.onCard?.({
      ...PLAN,
      body: "<p>The plan starts the poll at once.</p><details><summary>Critique findings</summary><p>F1 taken.</p></details>",
    } as never);
    await endTurn(h.planner, h.taskId, "Revised the plan.");
    await tick();
    const again = h.shown()?.actions.filter((action) => action.critique) ?? [];
    expect(again).toMatchObject([{ id: PLAN_CRITIQUE_ACTION, label: m.cardPlanCritiqueAgain() }]);
    const revised = h.shown();
    if (!revised) throw new Error("no plan card");
    expect(asksTheSame(critiqued, revised)).toBe(false);
    const body = h.shown()?.body ?? "";
    expect(body).toContain("A second read path beside the poll can disagree with it.");
    expect(body).toContain("Start the poll at once.");
    expect(body).toContain("The ask names only the dash, not a docs page.");
    expect(body).toContain(m.cardCritiqueRevised());
    expect(h.resolved()).toBe(0);
  });

  it("keeps what the critique found when the planner answers by asking a question, with no Critique to press", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    await h.verdict();
    await h.specs[0]?.onCard?.({
      ...PLAN,
      asking: true,
      body: "<p>Is the page wanted?</p>",
    } as never);
    await endTurn(h.planner, h.taskId, "Asked about the page.");
    await tick();
    expect(h.shown()?.body).toContain("A second read path beside the poll can disagree with it.");
    expect(h.shown()?.actions.some((action) => action.critique)).toBe(false);
    // The captain answers, and the next ready version carries it too and offers Critique again.
    const cardId = h.shown()?.id as string;
    h.supervisor.cardActions.replyToCard(cardId, "No, drop the page.");
    await tick();
    await h.specs[0]?.onCard?.({
      ...PLAN,
      body: "<p>The plan drops the page.</p>",
      reply: "The plan has no page now.",
      answersMessage: askedOn(h.supervisor, cardId),
    } as never);
    await endTurn(h.planner, h.taskId, "Revised the plan.");
    await tick();
    expect(h.shown()?.body).toContain("The plan drops the page.");
    expect(h.shown()?.body).toContain("A second read path beside the poll can disagree with it.");
    expect(h.shown()?.actions.filter((action) => action.critique)).toMatchObject([
      { label: m.cardPlanCritiqueAgain() },
    ]);
  });

  it("follows a critique still running onto a version that asks a question", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    await h.specs[0]?.onCard?.({
      ...PLAN,
      asking: true,
      body: "<p>Is the page wanted?</p>",
    } as never);
    await tick();
    expect(h.shown()?.body).toContain(m.cardCritiqueRunning({ model: CRITIC_MODEL }));
    await h.verdict();
    expect(h.shown()?.body).toContain("A second read path beside the poll can disagree with it.");
    expect(h.shown()?.body).toContain(m.cardCritiqueChangedWhileRead());
  });

  it("opens the card, above the planner's words, and takes off what the app drew before", () => {
    const run = { cardId: PLAN.id, version: "v1", at: 0, model: CRITIC_MODEL };
    const card = { ...PLAN, body: "<p>The plan.</p>" };
    const running = drawnWithCritique(card, { ...run, state: "running" }, "v1", true).body;
    expect(running).toMatch(/^<section [^>]*data-state="running">/);
    expect(running.endsWith("</section><p>The plan.</p>")).toBe(true);
    // A card saved before the block carries the old line at its end.
    const saved = `${running}<p class="inf-plan-critique" data-inf-plan-critique data-state="ok">Critique: done.</p>`;
    const found = { ...run, state: "done" as const, findings: VERDICT.findings };
    const done = drawnWithCritique({ ...card, body: saved }, found, "v1", true).body;
    expect(done.match(/<section/g)).toHaveLength(1);
    expect(done).not.toContain(m.cardCritiqueRunning({ model: CRITIC_MODEL }));
    expect(done.endsWith("</section><p>The plan.</p>")).toBe(true);
  });

  it("shows a long finding's first sentence and folds the rest with what the critic would do instead", () => {
    const [first] = VERDICT.findings;
    if (!first) throw new Error("no finding");
    const rest = `The poll starts after the window shows, ${"and the read waits for it, ".repeat(8)}so both run.`;
    const run = {
      cardId: PLAN.id,
      version: "v1",
      state: "done" as const,
      at: 0,
      findings: [{ ...first, sentence: `${first.sentence} ${rest}` }],
    };
    const { body } = drawnWithCritique({ ...PLAN, body: "" }, run, "v1", true);
    const [open = "", fold = ""] = body.split("<details>");
    expect(open).toContain(first.sentence);
    expect(open).not.toContain("The poll starts after");
    expect(fold).toContain(rest);
    expect(fold).toContain(first.instead);
    // No model on the record: the sentence names the critic.
    expect(open).toContain(`${m.cardCritiqueCritic()} found 1 serious problem`);
  });

  it("says why a critique did not run, and offers Critique again at once", () => {
    const run = { cardId: PLAN.id, version: "v1", state: "not-run" as const, at: 0 };
    const drawn = (more: object, ready = true) =>
      drawnWithCritique(PLAN, { ...run, ...more }, "v1", ready).body;
    const noModel = drawn({ notRun: "no-model" });
    expect(noModel).toContain(m.cardCritiqueNotRun());
    expect(noModel).toContain(m.cardCritiqueNoModel());
    expect(noModel).toContain(m.cardCritiquePressAgain());
    expect(drawn({ notRun: "stopped" })).toContain(m.cardCritiqueStopped());
    expect(drawn({ notRun: "blocked", why: "the card file was empty" })).toContain(
      m.cardCritiqueBlocked({ reason: "the card file was empty." }),
    );
    // A version that is no ready plan has no Critique to press.
    expect(drawn({ notRun: "no-model" }, false)).not.toContain(m.cardCritiquePressAgain());
    expect(critiqueActionFor({ ...run, notRun: "failed" }, "v1")?.label).toBe(m.cardPlanCritique());
    expect(critiqueActionFor({ ...run, state: "running" }, "v1")).toBeUndefined();
  });

  it("closes a critique that reports no verdict as not run, and offers Critique again", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const critique = h.critiques()[0];
    if (!critique) throw new Error("no critique started");
    const running = h.shown();
    if (!running) throw new Error("no plan card");
    const before = h.planner.promptCalls.length;
    await reportTurn(h.critic, critique.id, "I read the plan and it looks fine.");
    await tick();
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run).toMatchObject({
      state: "not-run",
      notRun: "failed",
    });
    expect(h.tasks.get(critique.id)?.status).toBe("done");
    expect(h.shown()?.body).toContain(m.cardCritiqueFailed());
    expect(h.shown()?.actions.filter((action) => action.critique)).toHaveLength(1);
    // A critique that did not run brings the card back at once.
    expect(stacked(h.shown())).toBe(true);
    const notRun = h.shown();
    if (!notRun) throw new Error("no plan card");
    expect(asksTheSame(running, notRun)).toBe(true);
    expect(h.planner.promptCalls.slice(before).join("\n")).not.toContain(
      PLAN_CRITIQUE_FINDINGS_OPENING,
    );
  });

  it("marks the critique not run when its start ends without starting one", async () => {
    const h = await planned();
    const start = vi
      .spyOn(h.supervisor.intake, "commissionCritique")
      .mockResolvedValue({ taskId: "never", crewmate: "none" });
    h.press();
    await tick();
    expect(start).toHaveBeenCalledOnce();
    expect(h.critiques()).toHaveLength(0);
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run).toMatchObject({
      state: "not-run",
      notRun: "failed",
    });
    expect(h.shown()?.actions.filter((action) => action.critique)).toHaveLength(1);
    expect(stacked(h.shown())).toBe(true);
  });

  it("keeps the card's marked yes on the offer the redrawn card shows", async () => {
    const h = await planned({
      ...PLAN,
      allows: { action: "build", covers: "Build the plan's parts." },
    });
    const offerOf = () =>
      h.tasks
        .get(h.taskId)
        ?.delivery?.allowanceOffers?.find((entry) => entry.card === h.shown()?.id);
    expect(offerOf()?.offer).toBe(h.shown()?.offerId);
    const before = h.shown()?.offerId;
    h.press();
    await briefed(h.critic);
    expect(h.shown()?.offerId).not.toBe(before);
    expect(offerOf()).toMatchObject({ offer: h.shown()?.offerId, action: "build" });
  });

  it("starts no critique on a model no sign-in serves", async () => {
    const h = await planned();
    const plannerKey = h.tasks.get(h.taskId)?.key || h.taskId;
    await expect(
      h.supervisor.intake.commission({
        title: "Critique the plan",
        intent: intentOf("critique it on fable"),
        shape: { review_of: h.taskId, override_model_id: "claude-fable-5-1" },
      }),
    ).rejects.toThrow(
      `No sign-in on ${plannerKey}'s computer serves claude-fable-5-1, the model named for this review`,
    );
    await tick();
    expect(h.critiques()).toEqual([]);
  });

  it("serves the constraints and delivery note a review_of spawn passed to its critic, and keeps them on its record", async () => {
    const h = await planned();
    const ask = "Weigh whether part two still holds once the poll starts at once.";
    const note = "The captain wants the findings named by part.";
    await h.supervisor.intake.commission({
      title: "Critique the plan",
      intent: {
        ...intentOf("critique the meter plan before I approve it"),
        constraints: [{ kind: "read-only" }, { kind: "free", text: ask }],
        deliveryNote: note,
      },
      shape: { review_of: h.taskId },
    });
    await briefed(h.critic);
    expect(h.critic.promptCalls[0]).toContain(
      `Constraints this critique was started with:\n- ${ask}\nDelivery note this critique was started with: ${note}\n`,
    );
    expect(h.critiques()[0]?.intent).toMatchObject({
      constraints: [{ kind: "read-only" }, { kind: "free", text: ask }],
      deliveryNote: note,
    });
  });

  it("serves no started-with lines to a critique the press started", async () => {
    const h = await planned();
    h.press("Look hard at part two");
    await briefed(h.critic);
    expect(h.critic.promptCalls[0]).not.toContain("this critique was started with");
    expect(h.critiques()[0]?.intent).toEqual(
      expect.objectContaining({ constraints: [{ kind: "read-only" }] }),
    );
    expect(h.critiques()[0]?.intent?.deliveryNote).toBeUndefined();
  });

  it("refuses a review_of spawn that asks the critique for an operation, and says what starts it", async () => {
    const h = await planned();
    const plannerKey = h.tasks.get(h.taskId)?.key || h.taskId;
    await expect(
      h.supervisor.intake.commission({
        title: "Critique the plan",
        intent: {
          ...intentOf("critique the meter plan"),
          constraints: [{ kind: "operation", text: "post the findings on the issue" }],
        },
        shape: { review_of: h.taskId },
      }),
    ).rejects.toThrow(
      `A critique of ${plannerKey}'s plan reads it and changes nothing, so it takes no operation constraint. The same call without operation starts the critique`,
    );
    await tick();
    expect(h.critiques()).toEqual([]);
  });

  // As every other start (`starts.ts`): with no model routed, the runtime that serves without an account takes it.
  const UNROUTED = { routeResult: { bucket: "high" as const, rule: "R2" as const } };

  it("starts the critique on this Mac's own runtime when routing chose no model", async () => {
    const h = await planned(PLAN, { ...UNROUTED, accountlessServes: () => true });
    h.press();
    await briefed(h.critic);
    expect(h.critiques()).toHaveLength(1);
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run).toMatchObject({
      state: "running",
      reviewId: h.critiques()[0]?.id,
      model: CRITIC_MODEL,
    });
    expect(h.shown()?.body).toContain(m.cardCritiqueRunning({ model: CRITIC_MODEL }));
  });

  // Issue #2004's accepted fix: "receipt and sort must agree in every case". The
  // report that settles a critique is its planner's to hear, never sorted.
  it("tells a critic that waits on the captain its report goes to the plan it checks", async () => {
    const h = await planned();
    h.press();
    await briefed(h.critic);
    const critique = h.critiques()[0];
    if (!critique) throw new Error("no critique started");
    const receipt = await h.specs[1]?.onReport?.("Critiqued the plan.", undefined, {
      result: VERDICT,
      wait: { reason: "read the critique" },
    });
    await reportTurn(h.critic, critique.id, "Critiqued the plan.");
    await tick();
    expect(receipt).toContain("your report goes to the work it checks");
    expect(h.sorts.filter((sort) => sort.taskId === critique.id)).toEqual([]);
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run?.state).toBe("done");
  });

  it("says no model can take the critique when routing chose none and no runtime serves one", async () => {
    // The planner started while the runtime served one; by the press it serves none.
    let serves = true;
    const h = await planned(PLAN, { ...UNROUTED, accountlessServes: () => serves });
    serves = false;
    h.press();
    await tick();
    expect(h.critiques()).toEqual([]);
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run).toMatchObject({
      state: "not-run",
      notRun: "no-model",
    });
    expect(h.shown()?.body).toContain(m.cardCritiqueNoModel());
    expect(h.shown()?.actions.filter((action) => action.critique)).toHaveLength(1);
    expect(stacked(h.shown())).toBe(true);
  });

  // The captain: while none of a person's placed models is available, no model Not in use reads the plan.
  it("says no model can take the critique, over the runtime's own, while the person's levels hold none", async () => {
    const routeResult: RouteResult = { ...UNROUTED.routeResult };
    const h = await planned(PLAN, { routeResult, accountlessServes: () => true });
    routeResult.levelsWait = true;
    h.press();
    await tick();
    expect(h.critiques()).toEqual([]);
    expect(h.tasks.get(h.taskId)?.delivery?.planCritique?.run).toMatchObject({
      state: "not-run",
      notRun: "no-model",
    });
    expect(h.shown()?.body).toContain(m.cardCritiqueNoModel());
  });

  it("names the model the critique ran on when routing chose none", async () => {
    const h = await planned(
      PLAN,
      { ...UNROUTED, accountlessServes: () => true },
      fakeCrewmate({ model: { provider: "fm-mock", id: CRITIC_MODEL } }),
    );
    h.press();
    await briefed(h.critic);
    const critique = h.critiques()[0];
    if (!critique) throw new Error("no critique started");
    await h.specs[1]?.onReport?.("Critiqued the plan.", undefined, { result: VERDICT });
    await reportTurn(h.critic, critique.id, "Critiqued the plan.");
    await tick();
    expect(h.shown()?.body).toContain(
      m.cardCritiqueFoundBoth({ model: CRITIC_MODEL, serious: 1, worthRaising: "1" }),
    );
  });
});
