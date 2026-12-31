/**
 * A merge card the captain replied under stays off their hands until they
 * can decide its merge: the captain's ask, made on a card that came back
 * with no Merge while its change still waited on another task. Outside issue
 * #467 reported the same return while the new version's review was open or
 * still owed. Each case drives a real CrewSupervisor
 * (tests/helpers/reworkedMergeCard.ts).
 */

import type { Card } from "@shared/cards";
import { threadWait, threadWaitWords } from "@shared/threadWait";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  reviewTurn,
  tick,
} from "../../../tests/helpers/crewHarness";
import { merges, PUSHED, shown, TITLE } from "../../../tests/helpers/reworkedMergeCard";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { JOB_BOUND_MS } from "./idleLadder";
import { HANDOFF_MS } from "./reworkHold";

fakeCrewTimersEachTest();

type Shown = Awaited<ReturnType<typeof shown>>;

const PAGE = "answers-page";
const READY = { did: [], ready: { revision: 2, title: TITLE, head: PUSHED } };

/** The other task ends as a merge ends it, through the close the app runs. */
async function closePage(at: Shown) {
  await at.supervisor.settling.closing.closeTask(PAGE, {
    status: "done",
    reason: "merged",
    actor: "captain",
  });
  await tick();
}

/** The crewmate answers the captain's reply and pushes the new version; its checks run, then pass. */
async function answerAndPush(at: Shown, words: string, answer: string) {
  await at.replyAndAnswer(words, answer);
  at.remote.head = PUSHED;
  at.remote.checks = "pending";
  vi.mocked(at.workspace.branchHead).mockResolvedValue(PUSHED);
  await endTurn(at.crewmate, at.taskId);
  await tick();
  expect(at.held()).toBe(true);
}

/** The new version's checks pass, and the turn they woke ends with `report`. */
async function passChecks(at: Shown, report: string) {
  await endTurn(at.crewmate, at.taskId);
  await tick();
  at.remote.checks = "green";
  await at.minute();
  await endTurn(at.crewmate, at.taskId, report);
  await tick();
  expect(at.tasks.get(at.taskId)?.activity).toBe("idle");
  expect(at.tasks.get(at.taskId)?.delivery).toMatchObject({ headSha: PUSHED, ci: "green" });
}

/** The crewmate shows its card at the new version, whose story it published, and that turn ends. */
async function reviseCard(at: Shown) {
  await at.call(READY);
  await tick();
  expect(at.held()).toBe(true);
  await endTurn(at.crewmate, at.taskId);
  await tick();
}

function expectBackOnce(at: Shown) {
  expect(at.held()).toBe(false);
  expect(merges(at.onStage())).toHaveLength(1);
  expect(at.onStage()?.body).toContain("The meter reads true at night too.");
  expect(at.raised()).toHaveLength(2);
}

/**
 * The record behind the captain's words: they replied under the merge card
 * asking another design, the crewmate answered that Merge comes back once
 * the page another task builds is live, pushed the new version, and its
 * turn ended with a report once that version's checks passed. `page` is
 * whether that task is under way or still waits for a start.
 */
async function answeredWaitingOnPage(page: "running" | "queued" = "running") {
  const at = await shown();
  seedTask(at.tasks, {
    id: PAGE,
    title: "Publish the answers page",
    status: page,
    ...(page === "queued" ? { startPolicy: "on-request" as const } : {}),
  });
  at.tasks.graph.linkWaits(at.taskId, [PAGE], "crewmate");
  await answerAndPush(
    at,
    "link the answers page from the meter instead",
    "Linked it. Merge comes back once the answers page is live.",
  );
  await passChecks(at, "The change still waits on the answers page.");
  return at;
}

/** The new version is pushed and its checks passed, and an independent review of it is open. */
async function answeredUnderReview() {
  const reviewer = fakeCrewmate();
  const at = await shown({ crewmates: [reviewer] });
  await answerAndPush(at, "open it from the button", "It opens from the button now.");
  const { taskId: reviewId } = await at.supervisor.intake.commission({
    title: "Review the meter fix",
    intent: intentOf("open the meter from its button"),
    repoId: "meter",
    shape: { review_of: at.taskId },
  });
  await tick();
  await passChecks(at, "The new version waits for its review.");
  return { ...at, reviewer, reviewId };
}

describe("a reworked merge card whose change cannot merge yet", () => {
  it("stays away while its change waits on another task, then returns once, with Merge", async () => {
    const at = await answeredWaitingOnPage();
    expect(at.held()).toBe(true);
    // Merge is refused while the wait stands, so its crewmate cannot revise the card either.
    at.publish(2, PUSHED);
    await expect(at.call(READY)).resolves.toContain("Missing (waits): ");
    for (let count = 0; count < 180; count += 1) await at.minute();
    // Nothing of its crewmate's runs, so only the other task holds it.
    expect(at.tasks.get(at.taskId)?.activity).toBe("idle");
    expect(at.held()).toBe(true);
    expect(at.raised()).toHaveLength(1);
    await closePage(at);
    expect(at.held()).toBe(true);
    await reviseCard(at);
    expectBackOnce(at);
  });

  it("stays away while the new version's review is open, then returns once, with Merge", async () => {
    const at = await answeredUnderReview();
    expect(at.held()).toBe(true);
    for (let count = 0; count < 180; count += 1) await at.minute();
    expect(at.held()).toBe(true);
    await reviewTurn(at, at.reviewer, 1, at.reviewId, "The new version is clear to merge.", {
      code: "clear",
    });
    await tick();
    expect(at.held()).toBe(true);
    at.publish(2, PUSHED);
    await reviseCard(at);
    expectBackOnce(at);
  });

  it("stays away while Careful work owes the review nobody started, and no longer than the job bound", async () => {
    const at = await shown({ rigor: "reviewed" });
    await answerAndPush(at, "open it from the button", "It opens from the button now.");
    await passChecks(at, "Ready for its review.");
    const idleSince = at.tasks.get(at.taskId)?.idleSince ?? 0;
    while (Date.now() + 60_000 - idleSince < JOB_BOUND_MS) {
      await at.minute();
      expect(at.held()).toBe(true);
    }
    for (let count = 0; count < 4; count += 1) await at.minute();
    expect(at.held()).toBe(false);
    expect(at.raised()).toHaveLength(2);
  });

  it("returns when the crewmate declares it needs the captain", async () => {
    const at = await answeredWaitingOnPage();
    expect(at.held()).toBe(true);
    void at.supervisor.steer.steerCrewmate(at.taskId, "How is it going?");
    await tick();
    await at.specs[0]?.onReport?.(
      "The page is parked. Pick whether to ship without it.",
      undefined,
      {
        wait: { reason: "pick whether to ship without the page", cardId: at.cardId },
      },
    );
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(false);
    expect(at.raised()).toHaveLength(2);
  });

  it("returns when the captain stops the work it waits on", async () => {
    const at = await answeredWaitingOnPage("queued");
    expect(at.held()).toBe(true);
    expect(at.tasks.starts.declareCaptainStop(PAGE, "firstmate")).toMatchObject({ ok: true });
    for (let spent = 0; spent <= HANDOFF_MS; spent += 60_000) await at.minute();
    expect(at.held()).toBe(false);
    expect(at.raised()).toHaveLength(2);
  });

  it("returns without a revision once the wait is over, so its crewmate cannot keep it away", async () => {
    const at = await answeredWaitingOnPage();
    await closePage(at);
    // The crewmate hears the close and ends its turn without touching the card.
    await endTurn(at.crewmate, at.taskId, "Noted.");
    await tick();
    for (let spent = 0; spent <= HANDOFF_MS; spent += 60_000) await at.minute();
    expect(at.held()).toBe(false);
    expect(merges(at.onStage())).toEqual([]);
    expect(at.raised()).toHaveLength(2);
  });

  it("stays where the captain put it, and comes to the front when they show it", async () => {
    const at = await answeredWaitingOnPage();
    at.supervisor.cards.setMinimized(at.cardId, true);
    await at.minute();
    expect(at.onStage()?.minimized).toBe(true);
    at.supervisor.cards.showOpenCard(at.cardId);
    await tick();
    expect(at.onStage()?.minimized).toBeUndefined();
    // On screen, still waiting: its Merge would be refused, so none is offered.
    expect(merges(at.onStage())).toEqual([]);
    expect(at.held()).toBe(true);
    await closePage(at);
    at.publish(2, PUSHED);
    await reviseCard(at);
    expectBackOnce(at);
  });

  it("stays away across a restart, then returns once the other task closed and its turn ended", async () => {
    const at = await answeredWaitingOnPage();
    at.supervisor.disposeAll();
    const tasks = new TaskService({ db: at.db, strict: true });
    at.reopen(tasks);
    const resumed = fakeCrewmate();
    const restarted = reboot(at, async () => resumed, {
      tasks,
      readCheckWatch: at.readCheckWatch,
      checkCi: async () => "green",
    });
    restarted.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    const minute = async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      await restarted.watch.pollCheckWatches(Date.now());
      await tick();
    };
    const held = () => restarted.cards.get(at.cardId)?.awaiting === "close-out";
    await tick();
    expect(held()).toBe(true);
    // The restored card behind its change wakes the crewmate again (INF-4031).
    await endTurn(resumed, at.taskId);
    for (let count = 0; count < 5; count += 1) await minute();
    expect(held()).toBe(true);
    await restarted.settling.closing.closeTask(PAGE, {
      status: "done",
      reason: "merged",
      actor: "captain",
    });
    await tick();
    expect(held()).toBe(true);
    await endTurn(resumed, at.taskId);
    for (let spent = 0; spent <= HANDOFF_MS; spent += 60_000) await minute();
    expect(held()).toBe(false);
    restarted.disposeAll();
  });

  it("ends its thread saying when the card comes back", async () => {
    const at = await answeredWaitingOnPage();
    const card = at.supervisor.cards.get(at.cardId) as Card;
    const posture = at.supervisor.postures.workPosture(at.tasks.get(at.taskId) as TaskRecord);
    const wait = threadWait(card, posture);
    expect(wait && threadWaitWords(wait, "crewmate 1", Date.now())).toBe(
      "Answered. This card comes back to you when its new version is ready for you to decide.",
    );
  });
});
