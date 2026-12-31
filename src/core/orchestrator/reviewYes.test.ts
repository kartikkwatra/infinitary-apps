/**
 * A review's card keeps no yes (#2277, docs/delivery-rigor.md "What the
 * captain already allowed"): the captain picked that only the builder asks
 * whether a live check may run, on its own check card. The review's own
 * stopped call is the exception, and its yes is the reviewer's alone (#3264).
 * Each case sends a card through the callback the reviewer's card tool calls
 * and reads the cards, the kept yeses, the gate's answer, who heard, and what
 * the builder is handed and the close records afterward. The other way round,
 * the reviewer reads what was decided on the builder's own cards.
 */

import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import { askFirstGate, PUBLISH_CALL } from "../../../tests/helpers/askFirstGate";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  reviewTurn,
  setup,
  tick,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { actionKey } from "../policy/actionOrder";
import { seedProject } from "../workspace/seedProject";
import type { CrewmateSpec } from "./crewSession";
import { questionsLostBy } from "./lostQuestions";

fakeCrewTimersEachTest();

const CONSENT = {
  title: "Review: run one live sign-in check?",
  body: "<p>The change was never tried on the real service.</p>",
  actions: [
    { id: "yes", label: "Run it", default: true },
    { id: "no", label: "Leave it unproven" },
  ],
};
const COVERS = "One sign-in check with your own GitHub account";
/** A question about the change itself, which is the builder's to hear answered. */
const FINDING = {
  id: "finding",
  title: "Review: keep the old check?",
  body: "<p>The change leaves the old sign-in check beside the new one.</p>",
  actions: [
    { id: "keep", label: "Keep the old check", default: true },
    { id: "remove", label: "Remove it" },
  ],
};

/** The verdict that hands the builder one finding to fix. */
const EXPIRED = {
  code: "findings" as const,
  findings: [
    {
      id: "F1",
      severity: "error" as const,
      file: "src/signIn.ts",
      line: 12,
      text: "An expired sign-in still passes the check.",
      action: "auto-fix" as const,
    },
  ],
  risk: { level: "low" as const, why: "One line moves." },
};

/** A change its builder works on, that conversation started. */
async function building() {
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate();
  const h = setup(builder, { crewmates: [reviewer] });
  seedProject(h.db, {
    id: "sign-in",
    name: "sign-in",
    path: scratchDir("infinitary-sign-in-"),
    origin: "https://github.com/octo/sign-in.git",
    delivery: "direct-pr",
  });
  vi.mocked(h.workspace.branchHead).mockResolvedValue("a".repeat(40));
  const { taskId: builderId } = await h.supervisor.intake.commission({
    title: "Fix the sign-in check",
    intent: intentOf("fix the sign-in check"),
    repoId: "sign-in",
    shape: { rigor_ask: "reviewed" },
  });
  await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(1));
  const cardsOf = (taskId: string): Card[] =>
    h.supervisor.cards.snapshot().filter((card) => card.taskId === taskId);
  return { ...h, builder, reviewer, builderId, cardsOf };
}

/** That change committed, and the independent review reading it, both conversations started. */
async function reviewed(started?: Awaited<ReturnType<typeof building>>) {
  const h = started ?? (await building());
  await reportTurn(h.builder, h.builderId, "Committed; the live check has not run.");
  const { taskId: reviewId } = await h.supervisor.intake.commission({
    title: "Review the sign-in check",
    intent: intentOf("fix the sign-in check"),
    shape: { review_of: h.builderId },
  });
  await vi.waitFor(() => expect(h.reviewer.promptCalls).toHaveLength(1));
  const show = async (card: Record<string, unknown>) =>
    h.specs[1]?.onCard?.(card as Parameters<NonNullable<(typeof h.specs)[1]["onCard"]>>[0]);
  return { ...h, reviewId, show };
}

describe("a yes marked on a review's card", () => {
  it("is refused, naming the builder's check card, and leaves no card or yes behind", async () => {
    const h = await reviewed();
    const refused = h.show({ ...CONSENT, allows: { action: "yes", covers: COVERS } });
    await expect(refused).rejects.toThrow(
      /auto-fix finding on infinitary-task-axi report\.validation with kind review; .+ its own check card/,
    );
    await endTurn(h.reviewer, h.reviewId, "The review is recorded.");
    expect(h.cardsOf(h.reviewId)).toEqual([]);
    for (const id of [h.reviewId, h.builderId]) {
      expect(h.tasks.get(id)?.delivery?.allowanceOffers ?? []).toEqual([]);
      expect(h.tasks.get(id)?.delivery?.captainAllowances ?? []).toEqual([]);
    }
  });

  /** The review's card asking for its own stopped call, up on the stack, beside its verdict when it gave one. */
  async function stopped(verdict?: typeof EXPIRED) {
    const h = await reviewed();
    const gate = askFirstGate(h.tasks);
    expect(await gate.decide(h.reviewId, "local", PUBLISH_CALL)).toMatchObject({ run: false });
    await h.show({
      ...CONSENT,
      allows: {
        action: "yes",
        covers: "Run the stopped command once",
        gate: actionKey(PUBLISH_CALL),
      },
    });
    const said = "The command waits on your yes.";
    if (verdict) await reviewTurn(h, h.reviewer, 1, h.reviewId, said, verdict);
    else await endTurn(h.reviewer, h.reviewId, said);
    const [card] = h.cardsOf(h.reviewId);
    if (!card) throw new Error("the review's card did not go up");
    return { ...h, gate, card };
  }

  it.each([
    { choice: "yes", label: "Run it", runs: true },
    { choice: "no", label: "Leave it unproven", runs: false },
  ])(
    "takes $choice for the review's own stopped call to the reviewer, never the builder",
    async ({ choice, label, runs }) => {
      const h = await stopped();
      const heard = (crewmate: typeof h.reviewer) =>
        crewmate.promptCalls.map(String).filter((prompt) => prompt.includes(`"${label}"`));
      h.supervisor.cardActions.act(h.card.id, choice, "chrome");
      await vi.waitFor(() => expect(heard(h.reviewer)).toHaveLength(1));
      await tick();
      expect(heard(h.builder)).toEqual([]);
      // The builder's own same call, stopped on its own task, is no part of the yes.
      expect(await h.gate.decide(h.builderId, "local", PUBLISH_CALL)).toMatchObject({ run: false });
      expect(await h.gate.decide(h.reviewId, "local", PUBLISH_CALL)).toMatchObject({ run: runs });
    },
  );

  /** All the builder is handed once the review reports a finding to fix and the captain answers another. */
  async function builderHears(h: Awaited<ReturnType<typeof stopped>>): Promise<string> {
    await h.show(FINDING);
    await reviewTurn(h, h.reviewer, 1, h.reviewId, "One finding, and one question.", EXPIRED);
    const finding = h.cardsOf(h.reviewId).find((card) => card.title === FINDING.title);
    h.supervisor.cardActions.act(finding?.id as string, "keep", "chrome");
    // Its first prompt is its own brief, from before the review.
    const heard = () =>
      [...h.builder.promptCalls.slice(1), ...h.builder.steer.mock.calls.map(([text]) => text)].join(
        "\n",
      );
    await vi.waitFor(() => {
      expect(heard()).toContain("An expired sign-in still passes the check.");
      expect(heard()).toContain("Keep the old check");
    });
    return heard();
  }

  const REPLY = "Only from the test account, please.";
  it.each([
    {
      said: "their yes and a reply under it",
      say: (h: Awaited<ReturnType<typeof stopped>>) => {
        h.supervisor.cardActions.replyToCard(h.card.id, REPLY);
        h.supervisor.cardActions.act(h.card.id, "yes", "chrome");
      },
    },
    {
      said: "a reply after the reviewer took the question back",
      say: (h: Awaited<ReturnType<typeof stopped>>) => {
        h.supervisor.cards.seen(h.card.id, h.card.offerId as string);
        h.supervisor.cards.close(
          h.card.id,
          { kind: "crewmate", taskId: h.reviewId },
          "The check runs without it.",
        );
        h.supervisor.cardActions.replyToCard(h.card.id, REPLY);
      },
    },
  ])(
    "keeps $said out of every handoff the builder reads, beside a finding's answer",
    async ({ say }) => {
      const h = await stopped();
      say(h);
      await tick();
      expect(h.reviewer.promptCalls.join("\n")).toContain(REPLY);
      const heard = await builderHears(h);
      for (const words of [CONSENT.title, REPLY]) expect(heard).not.toContain(words);
    },
  );

  // #2120: a finding goes to the builder once at a version until the captain answers it.
  it("answers no finding the builder already has", async () => {
    const h = await stopped(EXPIRED);
    h.supervisor.cardActions.act(h.card.id, "yes", "chrome");
    await vi.waitFor(() => expect(h.reviewer.promptCalls.at(-1)).toContain('"Run it"'));
    const again = (h.specs[1] as CrewmateSpec).onReport?.("The finding stands.", undefined, {
      validation: typedReview(h.tasks, h.reviewId, EXPIRED),
    });
    await expect(again).rejects.toThrow("Finding F1 already went to the builder as auto-fix");
  });

  it("goes down with its review as a question nobody answered, while a finding card stays for the builder", async () => {
    const h = await stopped();
    await h.show(FINDING);
    await h.supervisor.settling.closing.closeTask(h.reviewId, {
      status: "done",
      reason: "finished",
      actor: "host",
    });
    await tick();
    expect(h.cardsOf(h.reviewId).map((card) => card.title)).toEqual([FINDING.title]);
    expect(questionsLostBy(h.tasks, h.reviewId).map((question) => question.cardId)).toEqual([
      h.card.id,
    ]);
  });
});

// INF-17789's builder asked this with a yes on one button. A review not told of
// the no, or of the condition typed under it, asks again or faults the change.
describe("what the captain decided on the builder's own permission card", () => {
  it("reaches the review of its change, a no and a typed condition included", async () => {
    const h = await building();
    const title = "Delete the tests of the parts the new home page replaces?";
    const condition = "Only once the new page has its own.";
    await h.specs[0]?.onCard?.({
      title,
      body: "<p>The new page replaces both parts, so their tests have nothing left to run.</p>",
      actions: [
        { id: "delete", label: "Delete those tests", default: true },
        { id: "keep", label: "Keep them" },
      ],
      allows: { action: "delete", covers: "Deleting the tests of the replaced parts" },
    });
    await endTurn(h.builder, h.builderId, "The question is up.");
    const cardId = h.cardsOf(h.builderId)[0]?.id as string;
    h.supervisor.cardActions.replyToCard(cardId, condition);
    await vi.waitFor(() => expect(h.builder.promptCalls.at(-1)).toContain(condition));
    await endTurn(h.builder, h.builderId, "Heard.");
    h.supervisor.cardActions.act(cardId, "keep", "chrome");
    await vi.waitFor(() => expect(h.builder.promptCalls.at(-1)).toContain("Keep them"));
    const { reviewer } = await reviewed(h);
    const brief = String(reviewer.promptCalls[0]);
    expect(brief).toContain(`The captain chose "keep" on card "${title}"`);
    expect(brief).toContain(
      `The captain replied under card "${title}" (${cardId}): "${condition}"`,
    );
  });
});
