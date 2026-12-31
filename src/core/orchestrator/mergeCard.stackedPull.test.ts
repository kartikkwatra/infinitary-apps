import type { Card } from "@shared/cards";
import type { ChangePresentation } from "@shared/changePresentation";
import { describe, expect, it, vi } from "vitest";
import { commitId, OwnPullHost } from "../../../tests/helpers/batchHost";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { STORY } from "../../../tests/helpers/ownBatchChangeHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { mergeEffectOf } from "../../shared/cardActionEffects";
import { seedProject } from "../workspace/seedProject";
import { type ChangeDelivery, createChangeDelivery } from "./changeDelivery";
import { ChangePresentations } from "./changePresentations";
import { BATCH_OPEN_WORDS } from "./changePublication";
import type { CrewmateSpec } from "./crewSession";

// Intent (INF-14726, found on its own change): a change of a project that gets batches of the
// person's own whose crewmate first confirmed its story on the pushed branch for its batch,
// then opened it as a pull request stacked on another change's branch at a newer version,
// shows its merge card from the newest story once that story is published and confirmed on
// the pull request at the version checked. Its story record keeps the older confirmation on
// the pushed branch beside the publication, and every merge card call was refused with "The
// story or the checked code changed before the merge card could be shown." A story that really
// is stale, newer words never published, is still refused.
//
// The change delivery is wired as homeCrew.ts wires it, over the crew harness's record; the
// stand-in is the host, which holds the pushed branch and the change's own pull request. The
// working copy's checkout is read as the pushed branch at the pushed version: changePublication's
// tests own reading it with git.

/** The branch of the change this one is stacked on. */
const UNDER = "fm/task-under";
/** The number GitHub gave the stacked pull request. */
const STACKED = 1927;
/** The version confirmed on the pushed branch for the batch, and the newer one the pull request carries. */
const CONFIRMED = commitId("fix(parser): read dates with a time zone");
const NEWER = commitId("fix(parser): keep the offset on a stacked change");

async function stacked() {
  const crewmate = fakeCrewmate();
  let delivery: ChangeDelivery | undefined;
  const service = () => {
    if (!delivery) throw new Error("The change delivery is wired after the harness.");
    return delivery;
  };
  const h = setup(crewmate, {
    checkCi: async () => "green",
    checkChange: async () => "Checks passed.",
    prepareChange: (id, input) => service().publication.preparePresentation(id, input),
    openChange: (id, input) => service().publication.open(id, input),
    mergeCardSteps: (id, story) => service().mergeCard.walk(id, story),
    completionPresentation: (id, revision, selected) =>
      service().publication.completionPresentation(id, revision, selected),
  });
  const repoId = seedProject(h.db, {
    id: "repo-meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/acme/meter.git",
    delivery: "queue-pr",
  }).id;
  const { taskId, started } = await h.supervisor.intake.commission({
    title: "Read dates with a time zone",
    intent: intentOf("Read dates with a time zone"),
    repoId,
    shape: { rigor_ask: "quick" },
  });
  await started;
  await tick();
  vi.spyOn(h.supervisor.facts, "taskAutonomy").mockReturnValue(false);
  const branch = h.tasks.get(taskId)?.branch;
  const spec = h.specs[0] as CrewmateSpec | undefined;
  if (!branch || !spec) throw new Error("The task started with no branch.");
  const forge = new OwnPullHost(CONFIRMED, branch, STACKED);
  delivery = createChangeDelivery({
    tasks: h.tasks,
    repos: h.repos,
    forgeFor: () => forge,
    validateRange: async () => {},
    presentations: new ChangePresentations({
      tasks: h.tasks,
      mediaDir: () => scratchDir("stacked-pull-media-"),
      head: async () => forge.pushed ?? "",
    }),
  });
  vi.spyOn(service().publication, "presentationHead").mockImplementation(
    async () => forge.pushed ?? "",
  );
  vi.spyOn(service().publication, "presentationBranch").mockResolvedValue(branch);
  /** Story revision `revision` at `head`, saved as prepare_change saves it. */
  const prepare = (revision: number, head: string, words: Partial<ChangePresentation> = {}) =>
    h.tasks.delivery.updateChangePresentation(taskId, (current) => ({
      receipts: [],
      ...current,
      revisions: [...(current?.revisions ?? []), { ...STORY, taskId, revision, head, ...words }],
    }));
  const open = (input: { presentation: number; base?: string }) =>
    spec.onOpenChange?.({ title: STORY.title, ...input });

  // Confirmed on the pushed branch for its batch, as open_change confirms it with no base.
  prepare(1, CONFIRMED);
  expect(await open({ presentation: 1 })).toBe(BATCH_OPEN_WORDS.confirmed(branch));
  // A newer version pushed, its story opened as a pull request stacked on the change under it.
  forge.pushed = NEWER;
  prepare(2, NEWER);
  expect(await open({ presentation: 2, base: UNDER })).not.toBe(BATCH_OPEN_WORDS.confirmed(branch));
  expect(forge.own).toMatchObject({ base: UNDER, state: "open" });
  // The record as INF-14726 read it: published and confirmed on the pull request at the newer
  // version, beside the older confirmation on the pushed branch.
  expect(h.tasks.get(taskId)?.delivery).toMatchObject({ prNumber: STACKED, headSha: NEWER });
  expect(h.tasks.delivery.changePresentation(taskId, branch)).toMatchObject({
    publication: { state: "confirmed", revision: 2, head: NEWER, number: STACKED },
    published: { state: "confirmed", revision: 2, head: NEWER, number: STACKED },
    completion: { revision: 1, head: CONFIRMED },
  });
  return { h, crewmate, spec, taskId, branch, forge, prepare };
}

const merges = (card: Card | undefined) =>
  (card?.actions ?? []).filter((action) => mergeEffectOf(action) !== undefined);

/** The merge card the task's crewmate put up, under the id it gave. */
const mergeCard = (at: Awaited<ReturnType<typeof stacked>>) =>
  at.h.cards().find((card) => card.id.endsWith("merge-meter") && card.taskId === at.taskId);

fakeCrewTimersEachTest();

describe("a batched change confirmed on its pushed branch, then opened as a stacked pull request (INF-14726)", () => {
  it("shows its merge card from the story published on the pull request through show_merge_card", async () => {
    const at = await stacked();
    const answer = String(await at.spec.onShowMergeCard?.({ card: { id: "merge-meter" } }));
    await tick();
    expect(answer).not.toContain("changed before the merge card could be shown");
    expect(answer).toContain("Showed the merge card from story revision 2");
    const card = mergeCard(at);
    expect(card?.title).toBe(STORY.title);
    expect(merges(card)).toHaveLength(1);
    expect(at.h.tasks.get(at.taskId)?.delivery?.completionOffers?.at(-1)).toMatchObject({
      headSha: NEWER,
      presentationRevision: 2,
    });
  });

  it("shows the same merge card through emit_card with presentation", async () => {
    const at = await stacked();
    await at.spec.onCard?.({
      id: "merge-meter",
      presentationRevision: 2,
      title: STORY.title,
      body: "",
      requiredActions: [],
      actions: [{ id: "merge", default: true, effect: { kind: "merge", after: "close" } }],
    });
    await tick();
    expect(merges(mergeCard(at))).toHaveLength(1);
    expect(at.h.tasks.get(at.taskId)?.delivery?.completionOffers?.at(-1)).toMatchObject({
      headSha: NEWER,
      presentationRevision: 2,
    });
  });

  it("still refuses the merge card while newer words were saved and never published", async () => {
    const at = await stacked();
    at.prepare(3, NEWER, { why: ["A date with a time zone was read an hour off on a stack."] });
    await expect(
      Promise.resolve(
        at.spec.onCard?.({
          id: "merge-meter",
          presentationRevision: 2,
          title: STORY.title,
          body: "",
          requiredActions: [],
          actions: [{ id: "merge", default: true, effect: { kind: "merge", after: "close" } }],
        }),
      ),
    ).rejects.toThrow("published");
    expect(mergeCard(at)).toBeUndefined();
  });
});
