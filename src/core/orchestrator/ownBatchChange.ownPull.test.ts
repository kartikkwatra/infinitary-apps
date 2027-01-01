import { describe, expect, it, vi } from "vitest";
import { OwnPullHost } from "../../../tests/helpers/batchHost";
import { BRANCH, HEAD, home, STORY, TASK } from "../../../tests/helpers/ownBatchChangeHome";
import { ForgeError, presentationCommitMessage } from "../forge";
import { BATCH_OPEN_WORDS } from "./changePublication";
import { MERGE_CARD_WORDS } from "./mergeCardSteps";

// Intent (INF-10854): a change of a project that gets batches of the person's own whose
// crewmate first published its story on a pull request of the change's own, as INF-10524's
// did by passing open_change a base, confirms that story on its pushed branch for its batch
// once that pull request is closed without merging, and leaves no binding to it behind;
// while that pull request is open, or once it merged, the change stays its pull request's.
//
// The change delivery is wired as the app wires it over a fresh database (`ownBatchChangeHome`);
// the stand-in is the host, which holds the pushed branch, the change's own pull request and
// the batch's pull request.

/** The number GitHub gave the change's own pull request. */
const OWN = 906;

/** A change whose story open_change published on a pull request of its own, as a base asks. */
async function publishedOnItsOwn() {
  const forge = new OwnPullHost(HEAD, BRANCH, OWN);
  const at = home({ forge });
  at.prepare();
  const said = await at.service.publication.open(TASK, {
    title: STORY.title,
    presentation: 1,
    base: "main",
  });
  expect(said).not.toBe(BATCH_OPEN_WORDS.confirmed(BRANCH));
  expect(forge.own?.state).toBe("open");
  expect(at.tasks.delivery.changePresentation(TASK, BRANCH)?.published?.number).toBe(OWN);
  return { at, forge };
}

describe("a batched change whose story went to a pull request of its own first", () => {
  it("stays that pull request's while it is open: open_change without a base confirms nothing on the branch", async () => {
    const { at, forge } = await publishedOnItsOwn();
    const before = at.tasks.delivery.changePresentation(TASK, BRANCH);
    const said = await at.service.publication.open(TASK, { title: STORY.title, presentation: 1 });
    expect(said).not.toBe(BATCH_OPEN_WORDS.confirmed(BRANCH));
    expect(at.tasks.delivery.changePresentation(TASK, BRANCH)).toEqual(before);
    expect(forge.calls.filter((call) => call.startsWith("openChange"))).toEqual([
      `openChange ${BRANCH} ${STORY.title}`,
    ]);
  });

  it("confirms its story on the pushed branch once that pull request closed without merging, and goes in line from there", async () => {
    const { at, forge } = await publishedOnItsOwn();
    Object.assign(forge.own as object, { state: "closed" });
    expect(await at.service.publication.open(TASK, { title: STORY.title, presentation: 1 })).toBe(
      BATCH_OPEN_WORDS.confirmed(BRANCH),
    );
    const ledger = at.tasks.delivery.changePresentation(TASK, BRANCH);
    expect(ledger?.published).toBeUndefined();
    expect(ledger?.publication).toBeUndefined();
    expect(ledger?.reconciled).toBeUndefined();
    expect(ledger?.completion).toMatchObject({ revision: 1, head: HEAD });
    // The change is its pushed branch now, not the closed pull request.
    expect(at.tasks.get(TASK)?.delivery?.prNumber).toBeUndefined();
    expect(at.tasks.get(TASK)?.delivery?.changeLabel).toBe(BRANCH);
    expect(await at.service.publication.completionPresentation(TASK, 1)).toMatchObject({
      revision: 1,
      title: STORY.title,
    });
    expect(forge.calls.filter((call) => call.startsWith("openChange"))).toEqual([
      `openChange ${BRANCH} ${STORY.title}`,
    ]);

    await at.service.merges.merge(TASK, at.guard());
    await at.pass();
    expect(at.open()?.members).toMatchObject([
      {
        taskId: TASK,
        branch: BRANCH,
        head: HEAD,
        title: STORY.title,
        body: presentationCommitMessage(STORY),
      },
    ]);
  });

  it("walks show_merge_card to its merge card from the pushed branch once that pull request closed without merging", async () => {
    const { at, forge } = await publishedOnItsOwn();
    Object.assign(forge.own as object, { state: "closed" });
    // The working copy has the pushed version checked out; changePublication's tests own
    // reading it with git.
    vi.spyOn(at.service.publication, "presentationHead").mockResolvedValue(HEAD);
    expect(await at.service.mergeCard.walk(TASK)).toEqual({
      branch: BRANCH,
      did: [MERGE_CARD_WORDS.batchConfirmed(BRANCH)],
      ready: { revision: 1, title: STORY.title, head: HEAD },
    });
    expect(at.tasks.delivery.changePresentation(TASK, BRANCH)?.published).toBeUndefined();
  });

  // Formal verification, a bounded check over every reading of that pull request by its
  // number: confirming the story on the pushed branch goes ahead only where the host reads it
  // closed and unmerged; every other reading refuses and leaves the story's record as it was.
  it.each([
    { reading: "open", state: "open", merged: false, confirms: false },
    { reading: "open and merged", state: "open", merged: true, confirms: false },
    { reading: "merged", state: "closed", merged: true, confirms: false },
    { reading: "closed without merging", state: "closed", merged: false, confirms: true },
    { reading: "unreadable", state: "closed", merged: false, confirms: false, fails: true },
    {
      reading: "not readable by number",
      state: "closed",
      merged: false,
      confirms: false,
      none: true,
    },
  ] as const)(
    "confirms on the branch over that pull request read $reading: $confirms",
    async (row) => {
      const { at, forge } = await publishedOnItsOwn();
      Object.assign(forge.own as object, { state: row.state, merged: row.merged });
      if ("fails" in row)
        vi.spyOn(forge, "pull").mockRejectedValue(
          new ForgeError("transient", "GitHub did not answer."),
        );
      if ("none" in row) Object.assign(forge, { pull: undefined });
      const before = at.tasks.delivery.changePresentation(TASK, BRANCH);
      const confirming = at.presentations.confirmBranch(TASK, 1, forge, BRANCH, STORY.title);
      if (row.confirms) {
        expect(await confirming).toEqual({
          branch: BRANCH,
          headSha: HEAD,
          url: null,
          title: STORY.title,
        });
        const ledger = at.tasks.delivery.changePresentation(TASK, BRANCH);
        expect([ledger?.published, ledger?.publication, ledger?.reconciled]).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
        expect(ledger?.completion).toMatchObject({ revision: 1, head: HEAD });
        return;
      }
      await expect(confirming).rejects.toThrow(
        "fails" in row
          ? "GitHub did not answer."
          : "This story is already published on its own pull request.",
      );
      expect(at.tasks.delivery.changePresentation(TASK, BRANCH)).toEqual(before);
    },
  );
});
