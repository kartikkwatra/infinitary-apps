import { describe, expect, it } from "vitest";
import { arrange, BRANCH, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import type { Forge } from "../forge";
import { presentationMarkdownText } from "../forge/presentation";
import { stageChangePresentation } from "../pi/changePresentation";

// A story kept for the task's own local merge, or published for its pull
// request, once a first mate or the captain moves the task's delivery.
describe("a saved story once the task's delivery moves", () => {
  const restage = (at: Awaited<ReturnType<typeof arrange>>) =>
    stageChangePresentation(at.draft, { taskId: TASK, worktree: at.worktree, dir: at.media });
  /** The task's own project as local-only delivery names it: the fixture task has no project id. */
  const ownLocal = (at: Awaited<ReturnType<typeof arrange>>) =>
    ({ kind: "local", project: at.worktree }) as const;

  it("prepares the next revision for the host and publishes it on a new pull request", async () => {
    const at = await arrange();
    expect(await at.service.prepare(TASK, at.staged, ownLocal(at))).toBe(1);
    await expect(at.service.publish(TASK, 1, at.forge, BRANCH, at.draft.title)).rejects.toThrow(
      "Prepare the story again with infinitary-change-axi prepare",
    );
    expect(await at.service.prepare(TASK, await restage(at), at.forge)).toBe(2);
    const ledger = at.tasks.delivery.changePresentation(TASK);
    expect(ledger?.revisions.map((story) => story.destination)).toEqual([
      await at.forge.attachments?.destination(),
    ]);
    // The local merge's binding ended with the local story.
    expect(ledger?.completion).toBeUndefined();
    const change = await at.publish(2);
    expect(at.order).toEqual(["upload", "upload", "open"]);
    expect(change.body).toContain(presentationMarkdownText(at.draft.why[0] ?? ""));
    const card = await at.service.completion(TASK, 2, HEAD);
    expect(card.pictures).toHaveLength(2);
  });

  it("keeps the host's project for every revision after the move", async () => {
    const at = await arrange();
    await at.service.prepare(TASK, at.staged, ownLocal(at));
    await at.service.prepare(TASK, await restage(at), at.forge);
    const host = await at.forge.attachments?.destination();
    if (!host) throw new Error("The fixture's forge names its project.");
    const forge: Forge = {
      ...at.forge,
      attachments: undefined,
      storyDestination: async () => ({ ...host, projectId: 1 }),
    };
    await expect(at.service.prepare(TASK, await restage(at), forge)).rejects.toThrow(
      "Keep the story's original project",
    );
  });

  it("keeps a local story of another project from reaching the host", async () => {
    const at = await arrange();
    await at.service.prepare(TASK, at.staged, { kind: "local", project: "another-project" });
    await expect(at.service.prepare(TASK, await restage(at), at.forge)).rejects.toThrow(
      "Keep the story's original project",
    );
  });

  it("keeps a hosted story's next revision for the task's own local merge", async () => {
    const at = await arrange();
    expect(await at.service.prepare(TASK, at.staged, at.forge)).toBe(1);
    await at.publish(1);
    expect(await at.service.prepare(TASK, await restage(at), ownLocal(at))).toBe(2);
    const ledger = at.tasks.delivery.changePresentation(TASK);
    expect(ledger?.revisions.at(-1)?.destination).toEqual(ownLocal(at));
    // The local merge is bound to the new revision; the publication stays as it was.
    expect(ledger?.completion).toMatchObject({ revision: 2, head: HEAD });
    expect(ledger?.published?.revision).toBe(1);
    expect(await at.service.assertLocal(TASK, ownLocal(at))).toBe(HEAD);
  });

  it("keeps a hosted story from a local merge of another project", async () => {
    const at = await arrange();
    await at.service.prepare(TASK, at.staged, at.forge);
    await expect(
      at.service.prepare(TASK, await restage(at), { kind: "local", project: "another-project" }),
    ).rejects.toThrow("Keep the story's original project");
  });
});
