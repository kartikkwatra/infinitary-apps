/**
 * Advise on a reviewer's Review finding card (docs/delivery-rigor.md,
 * "Advising on review findings"). The ask: "an 'advise' button on review
 * finding cards ... somewhat similar to 'critique' on plan cards. the idea
 * is to find another model to independently assess how best to handle the
 * review findings, including whether the finding is correct, whether there
 * are better options not listed, or whether the recommendation should be on a
 * different option", with the approved plan's answer that the reviewer
 * revises its card.
 */

import { readFileSync } from "node:fs";
import { EMPTY_BATCH_RECORD } from "@shared/batches";
import { DECLINE_ACTION_ID } from "@shared/cardLeave";
import { onStage } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { REVIEW_ADVICE_ACTION, REVIEW_ADVICE_SOURCE } from "@shared/reviewAdvice";
import { workPostureLabel } from "@shared/workPostureWords";
import { describe, expect, it, vi } from "vitest";
import { askFirstGate, PUBLISH_CALL } from "../../../tests/helpers/askFirstGate";
import {
  endTurn,
  fakeCrewTimersEachTest,
  reboot,
  SETTLE_DISCARD,
  SETTLE_MERGE,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  ADVICE_BLOCKED,
  ADVISED,
  BENCH_MODEL,
  FINDING_CARD,
  FINDING_HEAD,
  reviewedFinding,
} from "../../../tests/helpers/findingBench";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { initOverflowDir } from "../overflow";
import { actionKey } from "../policy/actionOrder";
import { automaticChoice } from "./automaticChoice";
import { JOB_BOUND_MS } from "./idleLadder";
import { REVIEW_ADVICE_OPENING } from "./reviewAdviceWords";

fakeCrewTimersEachTest();
// The card an adviser reads is kept where pasted files are.
initOverflowDir(scratchDir("review-advice-overflow-"));

/** The open batch's version the builder's change is built on. */
const BATCH_VERSION = "3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d";

const offersAdvise = (card: { actions: { advise?: true }[] } | undefined) =>
  card?.actions.some((action) => action.advise) ?? false;

describe("Advise on a Review finding card", () => {
  it("is offered once, next to the default and after the card's other choices", async () => {
    const h = await reviewedFinding();
    const actions = h.shown()?.actions ?? [];
    expect(actions.map((action) => action.id)).toEqual([
      "later",
      REVIEW_ADVICE_ACTION,
      "send",
      DECLINE_ACTION_ID,
    ]);
    expect(actions.find((action) => action.advise)).toMatchObject({
      label: m.cardReviewAdvice(),
      advise: true,
    });
  });

  it("is on no first mate card, merge card or note", async () => {
    const h = await reviewedFinding();
    const blocked = h.supervisor.addFirstmateCard({
      id: "blocked-review",
      title: "The review could not read the change",
      body: "<p>Try the review again?</p>",
      actions: [
        { id: "again", label: "Try again", default: true },
        { id: "skip", label: "Leave it" },
      ],
    });
    expect(offersAdvise(h.supervisor.cards.get(blocked))).toBe(false);
    // A card on the stack keeps showing its last version until its author's turn ends.
    await h.supervisor.steer.steerCrewmate(h.reviewId, "Read the card again.", "firstmate");
    await tick();
    await h.emit({ ...FINDING_CARD, actions: [] });
    await endTurn(h.reviewer, h.reviewId, "It is a note now.");
    const note = h.supervisor.cards.snapshot().find((card) => card.id === h.cardId);
    expect(note?.actions).toEqual([]);
    h.supervisor.cards.emitCrewmateCard(
      h.builderId,
      {
        id: "tide-merge",
        title: "The board posts every tide",
        body: "<p>Ready.</p>",
        actions: [
          { id: "discard", label: "Discard", danger: true, effect: SETTLE_DISCARD },
          { id: "merge", label: "Merge", default: true, effect: SETTLE_MERGE },
        ],
      },
      "Post the tide board",
    );
    const cards = h.supervisor.cards.snapshot();
    expect(cards.filter(offersAdvise)).toEqual([]);
  });

  it("is never the choice Decide automatically takes", async () => {
    const h = await reviewedFinding();
    const card = h.shown();
    if (!card) throw new Error("no finding card");
    const choice = automaticChoice(card, {
      setting: { value: "choose", source: "task" },
      task: { status: "active", kind: "work", repoKind: "clone", unsafeDataReader: false },
      allowance: false,
      validationDecision: false,
    });
    expect(choice?.action.id).toBe("send");
  });

  it("answers nothing, sends the card away and says so in the thread, on the feed and the builder's row", async () => {
    const h = await reviewedFinding();
    expect(h.press("Is winter the only case?")).toEqual({});
    await h.briefed();
    expect(h.stacked()).toBe(false);
    expect(h.shown()?.id).toBe(h.cardId);
    expect(offersAdvise(h.shown())).toBe(false);
    expect(h.tasks.timeline(h.reviewId).filter((event) => event.kind === "card_resolved")).toEqual(
      [],
    );
    const line = m.cardReviewAdviceStartedWords({ words: "Is winter the only case?" });
    const thread = h.supervisor.cards.messages(h.cardId).filter((entry) => entry.who === "host");
    expect(thread.map((entry) => entry.text)).toEqual([line]);
    expect(
      h.tasks
        .timeline(h.builderId)
        .filter((event) => event.kind === "note" && event.data?.feedLine === true)
        .map((event) => event.text),
    ).toEqual([line]);
    const posture = h.supervisor.postures.workPosture(h.tasks.get(h.builderId) as never);
    expect(workPostureLabel(posture)).toBe(m.taskPostureAdvice({ model: BENCH_MODEL }));
  });

  it("starts one read-only child of the reviewer at the version the findings read, briefed whole", async () => {
    const h = await reviewedFinding();
    h.press("Is winter the only case?");
    const brief = await h.briefed();
    expect(h.advices()).toHaveLength(1);
    const advice = h.advices()[0];
    expect(advice?.parentId).toBe(h.reviewId);
    expect(advice?.shape).toMatchObject({
      kind: "review",
      kind_source: REVIEW_ADVICE_SOURCE,
      basis: h.builderId,
    });
    expect(advice?.intent?.constraints).toContainEqual({ kind: "read-only" });
    const copy = vi
      .mocked(h.workspace.createTaskWorktree)
      .mock.calls.find(([id]) => id === advice?.id);
    expect(copy?.[2]).toEqual({ headSha: FINDING_HEAD });
    expect(brief).toContain("post every tide on the harbor board each morning");
    expect(brief).toContain("Is winter the only case?");
    expect(brief).toContain("the board drops a day's third tide");
    expect(brief).toContain("The board posts the morning's tides.");
    expect(brief).toContain(FINDING_HEAD);
    const file =
      /Attached file review-finding-card\.html: (.+) \(the full copy/.exec(brief)?.[1] ?? "";
    expect(readFileSync(file, "utf8")).toContain("What should the board do?");
  });

  // INF-12199: a change built on a batch version was read with that version's other changes. Where
  // it starts is read at the change's newest commit, so it says nothing of an earlier finding.
  it.each([
    {
      now: "still at the version the findings read",
      head: FINDING_HEAD,
      reads: [
        `Read what it changes with git diff ${BATCH_VERSION} ${FINDING_HEAD},`,
        `if ${BATCH_VERSION} is not in your working copy, use git diff against its merge base`,
      ],
    },
    {
      now: "moved on since",
      head: "9e8d7c6b5a49382716051423f3e2d1c0b9a8f7e6",
      reads: ["Read what it changes with git diff against its merge base with the default branch."],
    },
  ])("reads a change built on a batch version from that version, $now", async ({ head, reads }) => {
    const h = await reviewedFinding();
    const member = {
      taskId: "tides",
      branch: "inf/tides",
      head: BATCH_VERSION,
      commit: BATCH_VERSION,
      title: "Read the tides",
      body: "Read the tides.",
      at: 1,
    };
    h.repos.recordBatch("harbor", {
      ...EMPTY_BATCH_RECORD,
      open: {
        branch: "infinitary-batch/one",
        head: BATCH_VERSION,
        base: "main",
        since: 1,
        members: [member],
      },
    });
    vi.mocked(h.workspace.branchHead).mockResolvedValue(head);
    vi.mocked(h.workspace.changeLines).mockResolvedValue({
      base: BATCH_VERSION,
      added: 1,
      deleted: 0,
    });
    Object.assign(h.workspace, {
      changeOnBatch: async (_repo: string, _head: string, counted: { base: string }) => ({
        from: counted.base,
        changedFiles: ["src/board.ts"],
      }),
    });
    h.press();
    const brief = await h.briefed();
    for (const words of reads) expect(brief).toContain(words);
  });

  it("tells the reviewer once, and brings the card back unread at the turn that answers", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    const before = h.reviewer.promptCalls.length;
    await h.verdict();
    const told = h.reviewer.promptCalls.slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`${REVIEW_ADVICE_OPENING} ${h.cardId}`);
    expect(told[0]).toContain("winter-only: Post the third tide in winter (small)");
    expect(told[0]).toContain("src/board.ts:40 drops the third tide only in winter.");
    expect(h.stacked()).toBe(false);
    await endTurn(h.reviewer, h.reviewId, "Read the advice.");
    expect(h.stacked()).toBe(true);
    expect(h.shown()?.seen).toBe(false);
    expect(h.advices().map((advice) => advice.status)).toEqual(["done"]);
    expect(h.shown()?.body).toContain(m.cardAdviserOption({ model: BENCH_MODEL }));
    // Advice that read this very version is not asked for again.
    expect(offersAdvise(h.shown())).toBe(false);
  });

  it("reads Advise again, and says what became of its new option, once the reviewer revised", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    await h.verdict();
    await h.emit({ ...FINDING_CARD, body: FINDING_CARD.body.replace("first two.", "morning's.") });
    await endTurn(h.reviewer, h.reviewId, "Revised the card.");
    expect(h.shown()?.id).toBe(h.cardId);
    expect(h.shown()?.body).toContain(m.cardAdviserOptionLeftOut({ model: BENCH_MODEL }));
    expect(h.shown()?.actions.find((action) => action.advise)?.label).toBe(
      m.cardReviewAdviceAgain(),
    );
  });

  it("keeps what the adviser concluded, and offers no Advise, on the note a withdrawn finding becomes", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    const [asked] = ADVISED.questions;
    await h.verdict({
      ...ADVISED,
      questions: [{ ...asked, correct: "no", pick: "as-built", new_options: [] }],
    });
    await h.emit({ ...FINDING_CARD, body: "<p>The finding is withdrawn.</p>", actions: [] });
    await endTurn(h.reviewer, h.reviewId, "Withdrew the finding.");
    const note = h.supervisor.cards.snapshot().find((card) => card.id === h.cardId);
    expect(note?.body).toContain(m.cardAdviserWrongWithdrawn({ model: BENCH_MODEL }));
    expect(note?.body).toContain(m.cardAdviserNothingWaits());
    expect(note?.body).toContain("src/board.ts:40 drops the third tide only in winter.");
    expect(note?.actions).toEqual([]);
    expect(note && onStage(note)).toBe(true);
  });

  it("comes back at once with the reason when the adviser could not read, and tells the reviewer nothing", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    const before = h.reviewer.promptCalls.length;
    await h.verdict(ADVICE_BLOCKED);
    expect(h.stacked()).toBe(true);
    expect(h.shown()?.body).toContain(
      m.cardAdviserBlocked({ reason: ADVICE_BLOCKED.blocked_reason }),
    );
    expect(offersAdvise(h.shown())).toBe(true);
    expect(h.reviewer.promptCalls).toHaveLength(before);
  });

  it("shows the advice unchanged, at once, when the review closed before it was in", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    await h.closeReview();
    // The review's passing close keeps its running advice, and the card stays away for it.
    expect(h.advices().map((advice) => advice.status)).toEqual(["active"]);
    expect(h.stacked()).toBe(false);
    await h.verdict();
    expect(h.stacked()).toBe(true);
    const body = h.shown()?.body ?? "";
    expect(body).toContain(m.cardAdviserOption({ model: BENCH_MODEL }));
    expect(body).toContain(m.cardAdviserFindingPartly());
    expect(body).toContain("It fixes the days the board is wrong and changes nothing else.");
    expect(body).toContain("Post the third tide in winter");
    expect(body).toContain(m.cardAdviserClosed());
  });

  it("shows the advice of an earlier version too when the reviewer closed without hearing it", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    await h.emit({ ...FINDING_CARD, body: FINDING_CARD.body.replace("first two.", "morning's.") });
    await endTurn(h.reviewer, h.reviewId, "Revised the card.");
    await h.closeReview();
    await h.verdict();
    expect(h.stacked()).toBe(true);
    const body = h.shown()?.body ?? "";
    expect(body).toContain(m.cardAdviserOption({ model: BENCH_MODEL }));
    expect(body).toContain(m.cardAdviserEarlier());
    expect(body).toContain(m.cardAdviserClosed());
    expect(body).toContain("It fixes the days the board is wrong and changes nothing else.");
  });

  it("shows the advice that never reached its reviewer once the review closed", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    vi.spyOn(h.supervisor.steer, "steerInternal").mockRejectedValueOnce(
      new Error("no conversation"),
    );
    await h.verdict();
    expect(h.stacked()).toBe(true);
    // A card on the stack keeps showing its last version until its author's turn ends.
    await h.supervisor.steer.steerCrewmate(h.reviewId, "Read the card again.", "firstmate");
    await tick();
    await h.emit({ ...FINDING_CARD, body: FINDING_CARD.body.replace("first two.", "morning's.") });
    await endTurn(h.reviewer, h.reviewId, "Revised the card.");
    await h.closeReview();
    expect(h.shown()?.body).toContain("posts only the morning's.");
    expect(h.shown()?.body).toContain(m.cardAdviserOption({ model: BENCH_MODEL }));
  });

  it("comes back at launch with Advise when the app quit before its advice started", async () => {
    const h = await reviewedFinding();
    vi.spyOn(h.supervisor.intake, "commissionAdvice").mockReturnValue(new Promise(() => {}));
    h.press();
    await tick();
    expect(h.stacked()).toBe(false);
    h.supervisor.disposeAll();
    const again = reboot(
      h,
      vi.fn(async () => h.reviewer),
    );
    const card = again.cards.snapshot().find((entry) => entry.id === h.cardId);
    expect(card && onStage(card)).toBe(true);
    expect(card?.body).toContain(m.cardAdviserStopped());
    expect(offersAdvise(card)).toBe(true);
    expect(again.postures.workPosture(h.tasks.get(h.builderId) as never).advice).toBeUndefined();
  });

  it("comes back at the two-hour bound when nothing else brings it", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    await vi.advanceTimersByTimeAsync(JOB_BOUND_MS);
    expect(h.stacked()).toBe(false);
    // The shared tick's pass ends a hold whose end writes nothing.
    await h.supervisor.watch.pollCheckWatches(Date.now());
    await tick();
    expect(h.run()?.state).toBe("running");
    expect(h.stacked()).toBe(true);
  });

  it("stops the advice when the card, opened early, is answered", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    h.supervisor.cards.showOpenCard(h.cardId);
    await tick();
    expect(h.stacked()).toBe(true);
    expect(h.shown()?.body).toContain(m.cardAdviserRunning({ model: BENCH_MODEL }));
    h.supervisor.cardActions.act(h.cardId, "send", "chrome", {
      answers: [{ name: "tide", values: ["fix"], changed: true }],
    });
    await tick();
    expect(h.advices().map((advice) => advice.status)).toEqual(["dropped"]);
    expect(h.builder.promptCalls.at(-1)).toContain("Send my choice");
  });

  /** Advice running on a permission the reviewer asked for itself, a call the action gate stopped. */
  async function advisedPermission() {
    const h = await reviewedFinding();
    // A new card waits for the end of the turn that shows it, so the reviewer works again first.
    await h.supervisor.steer.steerCrewmate(h.reviewId, "Try the published package.", "firstmate");
    await tick();
    await askFirstGate(h.tasks).decide(h.reviewId, "local", PUBLISH_CALL);
    const title = "Publish the test package once?";
    await h.emit({
      id: "publish-once",
      title,
      body: "<p>The finding needs the package on the registry.</p>",
      actions: [
        { id: "yes", label: "Publish it once", default: true },
        { id: "no", label: "Leave it unpublished" },
      ],
      allows: {
        action: "yes",
        covers: "Publishing the test package once",
        gate: actionKey(PUBLISH_CALL),
      },
    });
    await endTurn(h.reviewer, h.reviewId, "The command waits on your yes.");
    const permission = h.supervisor.cards.snapshot().find((card) => card.title === title);
    if (!permission) throw new Error("the permission card did not go up");
    h.supervisor.cardActions.act(permission.id, REVIEW_ADVICE_ACTION, "chrome", { answers: [] });
    await h.briefed();
    expect(h.advices().map((advice) => advice.status)).toEqual(["active"]);
    return { ...h, permissionId: permission.id };
  }

  // The rule both follow is docs/delivery-rigor.md's: an answered card has nothing
  // left to advise on, and the card a permission is on leaves with its review (#3264).
  it("stops the advice on a permission the reviewer asked for, once it is answered", async () => {
    const h = await advisedPermission();
    h.supervisor.cards.showOpenCard(h.permissionId);
    await tick();
    h.supervisor.cardActions.act(h.permissionId, "yes", "chrome", { answers: [] });
    await tick();
    expect(h.advices().map((advice) => advice.status)).toEqual(["dropped"]);
    expect(h.reviewer.promptCalls.at(-1)).toContain("Publish it once");
  });

  it("stops the advice on a permission the reviewer asked for, once its review closed", async () => {
    const h = await advisedPermission();
    await h.closeReview();
    expect(h.advices().map((advice) => advice.status)).toEqual(["dropped"]);
    expect(h.supervisor.cards.get(h.permissionId)).toBeUndefined();
  });

  it("goes with the builder, whose close ends advice under a closed review too", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    await h.closeReview();
    await h.supervisor.settling.closing.closeTask(h.builderId, {
      status: "dropped",
      reason: "cancelled",
      actor: "firstmate",
    });
    await tick();
    expect(h.advices().map((advice) => advice.status)).toEqual(["dropped"]);
    expect(h.shown()).toBeUndefined();
  });

  it("starts nothing and says why when no model can take it", async () => {
    const h = await reviewedFinding();
    vi.spyOn(h.supervisor.placement, "startFindsModel").mockReturnValue(false);
    h.press();
    await tick();
    await tick();
    expect(h.advices()).toEqual([]);
    expect(h.stacked()).toBe(true);
    expect(h.shown()?.body).toContain(m.cardAdviserNoModel());
  });

  it("runs on the model picked on its menu, which tags the reviewer's own", async () => {
    const placed = { provider: "fm-mock", id: BENCH_MODEL };
    const other = { provider: "fm-mock", id: "other-1" };
    const decided: (string | undefined)[] = [];
    const h = await reviewedFinding({
      extras: {
        movePick: () => placed,
        onRouteDecide: ({ shape }) => decided.push(shape.override_model_id),
        reviewerModels: [
          { ref: placed, slots: ["high"] },
          { ref: other, slots: ["high"] },
        ],
      },
    });
    const read = await h.supervisor.cardActions.reviewModels.read(h.cardId, REVIEW_ADVICE_ACTION);
    const high = read.ok ? read.levels.find((level) => level.level === "high") : undefined;
    expect(high?.models.map(({ key, tag }) => [key, tag])).toEqual([
      ["fm-mock/mock-1", "reviewed"],
      ["fm-mock/other-1", undefined],
    ]);
    decided.length = 0;
    h.press(undefined, { reviewModel: { model: "fm-mock/other-1" } });
    for (let round = 0; round < 20; round += 1) await tick();
    // The stand-in router serves one model, so the claim is that the pick is pinned by name.
    expect(decided).toContain("fm-mock/other-1");
  });

  it("records the advice against what the card recommended", async () => {
    const h = await reviewedFinding();
    h.press();
    await h.briefed();
    const [asked] = ADVISED.questions;
    await h.verdict({
      ...ADVISED,
      questions: [{ ...asked, correct: "yes", pick: "fix", new_options: [] }],
    });
    expect(h.run()?.counts).toEqual({ findings: 1, correct: 1, picks: 0, options: 0 });
  });
});
