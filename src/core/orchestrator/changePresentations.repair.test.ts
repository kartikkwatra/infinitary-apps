import { type ChangePresentation, changePresentationSchema } from "@shared/changePresentation";
import { parseWithZodRefusal } from "@shared/zodRefusal";
import { describe, expect, it } from "vitest";
import { arrange, BRANCH, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { stageChangePresentation } from "../pi/changePresentation";
import { atVersion } from "./storyRevisions";

// INF-14580: INF-13692's approved story fitted, and the app's own note on each
// of its 19 After pictures, added when an accepted repair moved it, pushed it
// past this limit and stopped the merge.
const STORY_LIMIT = 60000;
const REPAIRED = "c40687d8d4f738056e62db6ab98b90f7f7d17497";
const LATER = [
  "3f9a1c0be27d4a8e9b6c5d4e3f2a1b0c9d8e7f6a",
  "8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b",
];
const TRANSCRIPT = "Read the view back at the repaired version and found it as approved. ";

/** Verification lines of `units` JSON code units in all, as a long evidence transcript reads. */
function transcript(units: number): string[] {
  const line = (length: number) =>
    `${TRANSCRIPT.repeat(Math.ceil(length / TRANSCRIPT.length)).slice(0, length - 1)}.`;
  const lines: string[] = [];
  let room = units;
  // Each line costs its length and three units of JSON: two quotes and a comma.
  while (room > 3993) {
    lines.push(line(3990));
    room -= 3993;
  }
  if (room >= 4) lines.push(line(room - 3));
  else if (room > 0) lines.push(`${lines.pop() ?? ""}${line(room)}`);
  return lines;
}

describe("a story the host moves to a repaired version", () => {
  it("confirms an approved branch story with 19 After pictures at the accepted repair's version (INF-13692)", async () => {
    const at = await arrange();
    const root = { taskId: TASK, worktree: at.worktree, dir: at.media };
    const [view] = at.draft.views;
    if (!view) throw new Error("The harness story has a view.");
    const views = Array.from({ length: 19 }, (_, index) => ({
      ...view,
      id: `view-${index + 1}`,
      caption: `Settings view ${index + 1}`,
    }));
    await at.service.prepare(
      TASK,
      await stageChangePresentation({ ...at.draft, views }, root),
      at.forge,
    );
    const measured = JSON.stringify(
      at.tasks.delivery.changePresentation(TASK)?.revisions[0],
    ).length;
    // The approved story sits 600 units under the limit, less than 19 notes of 130 characters.
    const verification = [...at.draft.verification, ...transcript(STORY_LIMIT - 600 - measured)];
    const draft = { ...at.draft, views, verification };
    await at.service.prepare(TASK, await stageChangePresentation(draft, root), at.forge);
    const approved = at.tasks.delivery.changePresentation(TASK)?.revisions.at(-1);
    expect(JSON.stringify(approved).length).toBeLessThanOrEqual(STORY_LIMIT);
    expect(JSON.stringify(approved).length).toBeGreaterThan(STORY_LIMIT - 19 * 130);
    await at.service.confirmBranch(TASK, 2, at.forge, BRANCH, at.draft.title);
    at.setHead(REPAIRED);

    await at.service.confirmRepairedBranch(
      TASK,
      BRANCH,
      (head) => head === HEAD,
      REPAIRED,
      at.forge,
    );

    const record = at.tasks.delivery.changePresentation(TASK);
    expect(record?.completion).toMatchObject({ revision: 3, head: REPAIRED, refreshOf: 2 });
    const confirmed = record?.revisions.at(-1);
    expect(confirmed).toMatchObject({
      revision: 3,
      head: REPAIRED,
      verification,
      why: at.draft.why,
    });
    expect(confirmed?.afterApplicability).toBe(
      `The accepted repair from ${HEAD} to ${REPAIRED} leaves every view unchanged.`,
    );
    expect(
      confirmed?.views.flatMap((shown) => shown.after.map((media) => media.applicability)),
    ).toEqual(new Array(19).fill(undefined));
  });

  // Bounded check of the rule: the limit counts every word the author wrote and
  // none the app adds when it moves an accepted story to a later version.
  it("keeps every story at the limit through three moves, and refuses the moved story one author unit longer", async () => {
    const at = await arrange();
    await at.prepare();
    const saved = at.tasks.delivery.changePresentation(TASK)?.revisions[0];
    const [view] = saved?.views ?? [];
    if (!saved || !view) throw new Error("The harness saved a story with a view.");
    const ownNote = "The author took this view on the version before and nothing on it changed.";
    let cases = 0;
    for (let count = 1; count <= 6; count += 1)
      for (let pattern = 0; pattern < 2 ** count; pattern += 1) {
        const views = Array.from({ length: count }, (_, index) => ({
          ...view,
          id: `view-${index + 1}`,
          after: view.after.map((media) =>
            pattern & (1 << index) ? { ...media, applicability: ownNote } : media,
          ),
        }));
        const bare = { ...saved, views };
        const atLimit: ChangePresentation = {
          ...bare,
          verification: [
            ...bare.verification,
            ...transcript(STORY_LIMIT - JSON.stringify(bare).length),
          ],
        };
        expect(JSON.stringify(atLimit).length).toBe(STORY_LIMIT);
        let moved = atLimit;
        for (const [step, head] of [REPAIRED, ...LATER].entries()) {
          moved = atVersion(
            moved,
            head,
            `The accepted repair from ${moved.head} to ${head} leaves every view unchanged.`,
          );
          expect(moved).toMatchObject({
            head,
            revision: saved.revision + step + 1,
            verification: atLimit.verification,
          });
          cases += 1;
        }
        const longer = {
          ...moved,
          verification: [...moved.verification.slice(0, -1), `${moved.verification.at(-1)}.`],
        };
        expect(() =>
          parseWithZodRefusal(changePresentationSchema, longer, {
            prefix: "story",
            lead: "Story refused",
          }),
        ).toThrow("The story exceeds 60,000 UTF-16 code units of JSON");
      }
    expect(cases).toBe(3 * (2 + 4 + 8 + 16 + 32 + 64));
  });
});
