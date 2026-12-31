/**
 * A kept merge held by a review the host requires (INF-8759 piece 1,
 * docs/forge.md, "A review the host requires"), as the settle owners hold
 * it: the merge card's words while the review is still owed, the click
 * waiting on that review, the task resting on its reviewers, and the timed
 * read merging the approved version once the host reads it clean.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts); the kept merge fixture
 * (tests/helpers/crewHarnessGit.ts) is a real project folder.
 */

import { MERGE_WORDS } from "@shared/vocabulary";
import { workPostureLabel } from "@shared/workPostureWords";
import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { APPROVED, approved } from "../../../tests/helpers/crewHarnessGit";
import { ForgeError } from "../forge";
import type { TaskRecord } from "../storage/taskRecords";
import { Ticker } from "./ticker";

/** GitHub's answer to a merge its branch rules hold for an approving review. */
const REVIEW_REFUSAL =
  "GitHub answered 405 to PUT /repos/o/r/pulls/7/merge: At least 1 approving review is required by reviewers with write access.";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

describe("a kept merge held by a review the host requires (INF-8759)", () => {
  // INF-8759's approved plan, piece 1: "At green, the merge button reads
  // Merge once approved while the fact is required", "a kept merge held by
  // a review waits on a new review wait, read every 5 minutes. It merges at
  // the approved version once the host reads it clean", and "that task
  // rests under Waiting on others, its word naming the reviewers".
  it("offers Merge once approved, waits on the named reviewer after the click, and merges the approved version once the host reads it clean", async () => {
    const h = await approved();
    const ticker = new Ticker({
      now: () => Date.now(),
      timers: { repeat: () => 0, cancel: () => {} },
    });
    h.supervisor.watch.startWatchdog(ticker);
    h.forge.readiness = "blocked";
    h.forge.review = { state: "required", waitsOn: [{ name: "alice" }] };
    await h.checkService.checks.readForOffer(h.taskId);
    expect(h.tasks.get(h.taskId)?.delivery?.pullReview).toMatchObject({
      state: "required",
      head: APPROVED,
      waitsOn: [{ name: "alice" }],
    });
    const merge = () =>
      h.supervisor.cards
        .get(h.card.id)
        ?.actions.find((action) => action.effect?.kind === "merge" && !action.passes);
    expect(merge()?.label).toBe(MERGE_WORDS.onceApproved);

    // The host refuses the click's merge for the review it still waits on.
    h.forge.refuse = new ForgeError("refused", REVIEW_REFUSAL);
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() =>
      expect(h.authorization()).toMatchObject({
        status: "standing",
        waiting: { on: "review", head: APPROVED },
      }),
    );
    h.forge.refuse = undefined;
    expect(h.forge.merges).toEqual([]);
    const posture = h.supervisor.postures.workPosture(h.tasks.get(h.taskId) as TaskRecord);
    expect(posture).toMatchObject({ state: "idle", outside: "@alice" });
    expect(workPostureLabel(posture)).toContain("@alice");

    const retryAt = h.authorization()?.retryAt ?? 0;
    // Read again every 5 minutes, never sooner.
    expect(retryAt - Date.now()).toBeGreaterThan(4 * 60_000);
    expect(retryAt - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    // A read GitHub cannot answer says nothing new: the wait stays the
    // review's, never another hold and back (INF-8780 review, f3).
    h.forge.review = { state: "unknown" };
    vi.setSystemTime(retryAt + 1);
    ticker.tick();
    await tick();
    // Still owed: nothing merges, and the wait stands.
    expect(h.forge.merges).toEqual([]);
    await vi.waitFor(() => expect(h.authorization()?.retryAt).toBeGreaterThan(retryAt));
    expect(h.authorization()?.waiting).toMatchObject({ on: "review", head: APPROVED });

    h.forge.readiness = "clean";
    h.forge.review = undefined;
    vi.setSystemTime((h.authorization()?.retryAt ?? 0) + 1);
    ticker.tick();
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    // The quiet was the review's: the idle crewmate was never nudged.
    expect(h.crewmate.promptCalls).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  // INF-8780 f1, the captain's answer: "Show Merge the pull request for such
  // sign-ins; still merges at once."
  it("offers Merge the pull request to a sign-in the host lets skip the review, and the click merges at once", async () => {
    const h = await approved();
    h.forge.readiness = "blocked";
    h.forge.review = { state: "required", waitsOn: [{ name: "alice" }], signInMaySkip: true };
    await h.checkService.checks.readForOffer(h.taskId);
    const merge = () =>
      h.supervisor.cards
        .get(h.card.id)
        ?.actions.find((action) => action.effect?.kind === "merge" && !action.passes);
    expect(merge()?.label).toBe(MERGE_WORDS["merge-pr"]);
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    await h.supervisor.disposeAll();
  });

  // The rule the captain's merge card rests on (INF-8759): a merge goes only
  // after the click and the host's approval, at the approved version.
  it("never merges a version pushed while the review is owed", async () => {
    const h = await approved();
    const ticker = new Ticker({
      now: () => Date.now(),
      timers: { repeat: () => 0, cancel: () => {} },
    });
    h.supervisor.watch.startWatchdog(ticker);
    h.forge.readiness = "blocked";
    h.forge.review = { state: "changes-requested", changesBy: [{ name: "bob" }] };
    await h.checkService.checks.readForOffer(h.taskId);
    // The host refuses the click's merge for the review it still waits on.
    h.forge.refuse = new ForgeError("refused", REVIEW_REFUSAL);
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() => expect(h.authorization()?.waiting?.on).toBe("review"));
    h.forge.refuse = undefined;
    const posture = h.supervisor.postures.workPosture(h.tasks.get(h.taskId) as TaskRecord);
    expect(posture).toMatchObject({ outside: "@bob", review: { state: "changes" } });
    h.forge.headSha = "pushedlater0";
    h.forge.readiness = "clean";
    h.forge.review = undefined;
    vi.setSystemTime((h.authorization()?.retryAt ?? 0) + 1);
    ticker.tick();
    // The pushed version is not the approved one: it waits for the crewmate
    // to declare it, and nothing merges.
    await vi.waitFor(() =>
      expect(h.authorization()).toMatchObject({
        status: "standing",
        waiting: { on: "repair", head: APPROVED },
      }),
    );
    expect(h.forge.merges).toEqual([]);
    await h.supervisor.disposeAll();
  });
});

/** What GitHub does between two reads of a kept merge that waits on a review. */
const HOST_EVENTS = ["still-required", "changes", "unknown", "approve", "push"] as const;
type HostEvent = (typeof HOST_EVENTS)[number];

/**
 * The rule's answer, worked out from the rule alone: the approved version
 * merges once a read finds GitHub's approval while the branch is still at
 * that version; a version pushed after the click never merges on it.
 */
function mergesApproved(events: readonly HostEvent[]): boolean {
  const push = events.indexOf("push");
  const approve = events.indexOf("approve");
  return approve >= 0 && (push < 0 || approve < push);
}

// INF-8759, the rule the captain's merge click rests on: "a merge goes only
// after your click and the host's approval, at the approved version", for a
// sign-in the host does not let skip the review (INF-8780 f1, the captain's
// answer: such a sign-in is offered a plain merge that merges at once).
// Bounded check: every sequence of two host events after the click, each
// followed by the kept approval's own run, on the real supervisor.
describe("for a sign-in that cannot skip the review, a merge goes only after the click and the host's approval, at the approved version (INF-8759)", () => {
  const sequences = HOST_EVENTS.flatMap((first) =>
    HOST_EVENTS.map((second) => [first, second] as const),
  );
  it.each(sequences)("after %s then %s", async (...events) => {
    const h = await approved();
    h.forge.readiness = "blocked";
    h.forge.review = { state: "required", waitsOn: [{ name: "alice" }] };
    await h.checkService.checks.readForOffer(h.taskId);
    h.forge.refuse = new ForgeError("refused", REVIEW_REFUSAL);
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() => expect(h.authorization()?.waiting?.on).toBe("review"));
    h.forge.refuse = undefined;
    // Nothing merges on the click alone.
    expect(h.forge.merges).toEqual([]);
    let pushes = 0;
    for (const event of events) {
      if (event === "push") {
        pushes += 1;
        h.forge.headSha = `pushed${pushes}`.padEnd(12, "0");
      } else if (event === "approve") {
        h.forge.readiness = "clean";
        h.forge.review = undefined;
      } else {
        h.forge.readiness = "blocked";
        h.forge.review =
          event === "changes"
            ? { state: "changes-requested", changesBy: [{ name: "alice" }] }
            : event === "unknown"
              ? { state: "unknown" }
              : { state: "required", waitsOn: [{ name: "alice" }] };
      }
      await h.supervisor.settling.kept.runMergeAuthorization(h.taskId);
      await tick();
    }
    expect(h.forge.merges).toEqual(mergesApproved(events) ? [APPROVED] : []);
    await h.supervisor.disposeAll();
  });
});
