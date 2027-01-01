/**
 * One story note for each change that merges on its own, held until that
 * change's merge (INF-17474): on a task with several approved merges, and
 * when the crewmate's next merge card has a new id. Each case drives a real
 * CrewSupervisor (tests/helpers/mergeCardHarness.ts).
 */

import { describe, expect, it, vi } from "vitest";
import { endTurn, fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import {
  approvedThenPushed,
  changeAfter,
  FOR_MERGE,
  LABEL_REVIEW,
  PUSHED,
  ready,
} from "../../../tests/helpers/mergeCardHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

fakeCrewTimersEachTest();

describe("a held story note while another approval stands in the ended one's place (INF-17474)", () => {
  // INF-17474: the approval of the task's other pull request takes the place of the ended one.
  it.each([
    { when: "waited behind it", first: true },
    { when: "came after it ended", first: false },
  ])("stays off the stack when another approval $when", async ({ first }) => {
    const h = await approvedThenPushed(["none", "merge:d:d-meter-tests"]);
    if (first) await h.approveLabel();
    h.push();
    await h.run();
    if (!first) await h.approveLabel();
    expect(h.approval()).toMatchObject({ status: "standing", target: { prNumber: 8 } });
    await h.turn();
    expect(h.place()).toEqual(FOR_MERGE);
    await h.mergeLabel();
    expect(h.place()).toEqual(FOR_MERGE);

    await h.turn(() => h.offerPushed("merge-meter-2"));
    expect(h.approval()).toMatchObject({ status: "standing", approvedHead: PUSHED });
    expect(h.place()).toEqual(FOR_MERGE);
    await h.mergeNow();
    expect(h.at.tasks.get(h.at.taskId)).toMatchObject({ status: "done", closedReason: "merged" });
    expect(h.raised().filter((ref) => ref === h.noteId)).toHaveLength(1);
    expect(h.raised().filter((ref) => ref?.includes("merge-meter"))).toEqual([h.noteId]);
  });

  /**
   * Formal verification, bounded: the same rule while another approval stands in the ended
   * one's place, for both orders the two may come in and each thing that may then change.
   */
  const besideAnother = [true, false].flatMap((first) =>
    (
      [
        ["nothing", true],
        ["the direction revised in the captain's words", true],
        ["the direction revised without the captain's words", false],
        ["the direction retired", false],
        ["the merge question turned off", false],
        ["the task set to ask first", false],
        ["the captain withdrawing the other approval", false],
      ] as const
    ).map(([change, held]) => ({ first, change, held })),
  );

  it.each(besideAnother)(
    "beside another approval (waiting first: $first), $change - held $held",
    async (given) => {
      let use = true;
      const h = await approvedThenPushed(["none"], () => use);
      const { supervisor, taskId } = h.at;
      if (given.first) await h.approveLabel();
      h.push();
      await h.run();
      if (!given.first) await h.approveLabel();
      expect(h.approval()).toMatchObject({ status: "standing", target: { prNumber: 8 } });
      if (given.change === "the captain withdrawing the other approval")
        supervisor.settling.approvals.revokeMergeAuthorization(taskId, "the captain withdrew it");
      else
        changeAfter(h, given.change, () => {
          use = false;
        });
      await h.turn();
      expect(h.place()).toEqual(given.held ? FOR_MERGE : { place: "on_stack" });
    },
  );

  it("stays off the stack while a pull request of another project is the task's current change", async () => {
    const h = await approvedThenPushed([]);
    h.push();
    await h.run();
    seedDelivery(h.at.tasks, h.at.taskId, { checkTarget: { ...LABEL_REVIEW, repoId: "labels" } });
    await h.turn();
    expect(h.place()).toEqual(FOR_MERGE);
  });
});

// INF-14006 merged on its own by its task's setting: a merge card under a
// new id left its first note held, and the captain got two notes for one merge.
describe("the story note of a task set to merge on its own (INF-17474)", () => {
  it("is revised in place when the crewmate offers a newer version under another id", async () => {
    let green = false;
    const at = await ready("green", true, {
      mergePullRequest: async () =>
        green
          ? { ok: true, text: "Merged #7 on GitHub.", receipt: { head: PUSHED } }
          : {
              ok: false,
              text: "Cannot merge yet - a check is still running.",
              notGreen: true,
              stop: "checks",
            },
    });
    vi.mocked(at.supervisor.facts.taskAutonomy).mockReturnValue(true);
    await at.call({ id: "merge-meter" });
    await tick();
    const approval = () => at.tasks.get(at.taskId)?.delivery?.mergeAuthorization;
    expect(approval()).toMatchObject({ status: "standing", issuer: "autonomy" });
    const noteId = approval()?.card.id ?? "";
    await endTurn(at.crewmate, at.taskId);
    const held = { place: "waiting", wait: { for: "merge" } };
    expect(at.supervisor.cards.place(noteId)).toEqual(held);

    await at.supervisor.steer.steerCrewmate(at.taskId, "Bring the meter fix up to date.");
    await tick();
    at.publish(2, PUSHED);
    seedDelivery(at.tasks, at.taskId, { headSha: PUSHED, prNumber: 7, ci: "green" });
    const answer = await at.call(
      { id: "merge-meter-2" },
      {
        did: ["Published the story on #7 and read it back."],
        ready: { revision: 2, title: "The meter reads true", head: PUSHED },
      },
    );
    await tick();
    expect(answer).toContain("so this revises it instead of putting up merge-meter-2.");
    expect(approval()).toMatchObject({ status: "standing", approvedHead: PUSHED });
    await endTurn(at.crewmate, at.taskId);
    expect(at.supervisor.cards.place(noteId)).toEqual(held);

    green = true;
    await at.supervisor.settling.kept.runMergeAuthorization(at.taskId);
    await tick();
    expect(at.tasks.get(at.taskId)).toMatchObject({ status: "done", closedReason: "merged" });
    const raised = at.tasks
      .timeline(at.taskId)
      .filter((event) => event.kind === "card_raised")
      .map((event) => event.ref);
    expect(raised).toEqual([noteId]);
  });

  it("keeps its own note when the crewmate offers another change of the task", async () => {
    const at = await ready("green", true, {
      mergePullRequest: async () => ({
        ok: false,
        text: "Cannot merge yet - a check is still running.",
        notGreen: true,
        stop: "checks",
      }),
    });
    vi.mocked(at.supervisor.facts.taskAutonomy).mockReturnValue(true);
    await at.call({ id: "merge-meter" });
    await tick();
    const noteId = at.tasks.get(at.taskId)?.delivery?.mergeAuthorization?.card.id ?? "";
    await endTurn(at.crewmate, at.taskId);

    await at.supervisor.steer.steerCrewmate(at.taskId, "Open the label's change too.");
    await tick();
    at.publish(2, PUSHED);
    seedDelivery(at.tasks, at.taskId, { headSha: PUSHED, prNumber: 9, ci: "green" });
    const answer = await at.call(
      { id: "merge-label" },
      {
        did: ["Published the story on #9 and read it back."],
        ready: { revision: 2, title: "The label reads true", head: PUSHED },
      },
    );
    await tick();
    expect(answer).not.toContain("so this revises it");
    expect(at.cards().filter((card) => /merge-(meter|label)$/.test(card.id))).toHaveLength(2);
    expect(at.supervisor.cards.get(noteId)?.title).toBe("The meter reads true");
  });
});

// INF-20428, the captain's pick "Give the buttons back, and say why the approval ended": the
// note kept saying the change merges on its own, with no button, until a new card came.
describe("a held story note whose approval the app gave itself ends before the merge", () => {
  it("gets its buttons back, says why and reaches the stack once the task no longer merges on its own", async () => {
    const at = await ready("green", true, {
      mergePullRequest: async () => ({
        ok: false,
        text: "Cannot merge yet - a check is still running.",
        notGreen: true,
        stop: "checks",
      }),
    });
    const autonomy = vi.mocked(at.supervisor.facts.taskAutonomy);
    autonomy.mockReturnValue(true);
    await at.call({ id: "merge-meter" });
    await tick();
    const approval = () => at.tasks.get(at.taskId)?.delivery?.mergeAuthorization;
    expect(approval()).toMatchObject({ status: "standing", issuer: "autonomy" });
    const noteId = approval()?.card.id ?? "";
    await endTurn(at.crewmate, at.taskId);
    expect(at.supervisor.cards.place(noteId)).toEqual(FOR_MERGE);
    expect(at.supervisor.cards.get(noteId)?.body).toContain("Merges on its own");

    autonomy.mockReturnValue(false);
    await at.supervisor.settling.kept.runMergeAuthorization(at.taskId);
    await tick();
    expect(approval()).toMatchObject({
      status: "revoked",
      reason: "this task no longer merges on its own",
    });
    const card = at.supervisor.cards.get(noteId);
    expect(card?.actions.some((action) => action.effect?.kind === "merge")).toBe(true);
    expect(card?.body).not.toContain("Merges on its own");
    expect(card?.body).toContain(
      "The app's approval of this merge ended: this task no longer merges on its own.",
    );
    expect(at.supervisor.cards.place(noteId)).toEqual({ place: "on_stack" });
  });

  it("gets its buttons back when the captain's words turn merging on its own off through a policy edit", async () => {
    const at = await ready("green", true, {
      mergePullRequest: async () => ({
        ok: false,
        text: "Cannot merge yet - a check is still running.",
        notGreen: true,
        stop: "checks",
      }),
    });
    vi.mocked(at.supervisor.facts.taskAutonomy).mockReturnValue(true);
    await at.call({ id: "merge-meter" });
    await tick();
    const approval = () => at.tasks.get(at.taskId)?.delivery?.mergeAuthorization;
    const noteId = approval()?.card.id ?? "";
    await endTurn(at.crewmate, at.taskId);
    expect(at.supervisor.cards.get(noteId)?.body).toContain("Merges on its own");

    const record = at.tasks.get(at.taskId);
    const before = record ? at.tasks.policiesOf(record) : null;
    at.tasks.updateFields(at.taskId, { policies: { autonomy: false } }, "firstmate");
    at.supervisor.policiesChanged(at.taskId, { autonomy: false }, before);
    await tick();
    expect(approval()).toMatchObject({ status: "invalidated", issuer: "autonomy" });
    const card = at.supervisor.cards.get(noteId);
    expect(card?.actions.some((action) => action.effect?.kind === "merge")).toBe(true);
    expect(card?.body).not.toContain("Merges on its own");
    expect(card?.body).toContain(
      "The app's approval of this merge ended: this task no longer merges on its own.",
    );
    expect(at.supervisor.cards.place(noteId)).toEqual({ place: "on_stack" });
  });
});
