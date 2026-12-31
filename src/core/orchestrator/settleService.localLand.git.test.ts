/**
 * Whose land a local merge's receipt names, and that every land the app
 * makes counts as the captain's merge for project files: only a land the
 * captain's merge card click sent names him (INF-14971), and the app's land
 * under autonomy and the first mate's count the same as his click
 * (INF-14974, the captain's words: "Autonomy merges should count the same as
 * merges I clicked myself"; docs/project-files.md, "Which text runs"). A
 * project that lives only on the computer, its task's branch two commits
 * ahead, landed through the real settle over real git: by the captain's
 * merge card press, by the app under the project's autonomy, and by the
 * first mate's own settle.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { closedCopiesParked, gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { captainMergeCommits } from "../projectFiles/captainMerges";
import { ChangeStore } from "../storage/changeStore";
import type { SettleOutcome } from "./settleHost";

// Real git, not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
fakeCrewTimersEachTest();
vi.setConfig({ testTimeout: 10_000 });

function git(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
    { encoding: "utf8" },
  ).trim();
}

/** A local-only task whose crewmate committed a settings change and then another file, its turn over. */
async function twoCommitsAhead(autonomy: boolean) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { realWorkspace: true });
  const project = gitRepo("tides");
  const { repo } = await h.repos.setup({ kind: "adopt", path: project.dir, name: "tides" });
  h.repos.configure(repo.id, { delivery: "local-only", rigor: "quick" });
  const { taskId, started } = await h.supervisor.intake.commission({
    title: "Chart the tides",
    intent: intentOf("chart the tides"),
    repoId: repo.id,
  });
  await started;
  await tick();
  vi.spyOn(h.supervisor.facts, "taskAutonomy").mockReturnValue(autonomy);
  const worktree = h.tasks.get(taskId)?.worktreeDir;
  if (!worktree) throw new Error("The task started with no working copy.");
  const from = git(project.dir, "rev-parse", "main");
  mkdirSync(join(worktree, ".infinitary"));
  writeFileSync(join(worktree, ".infinitary/settings.json"), '{ "rigor": "reviewed" }\n');
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "chore: make the project's tasks careful");
  writeFileSync(join(worktree, "tides.md"), "High tide at noon.\n");
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "docs: chart the tides");
  const head = git(worktree, "rev-parse", "HEAD");
  crewmate.finishPrompt();
  await tick();
  return { h, repoId: repo.id, taskId, dir: project.dir, from, head };
}

type Lab = Awaited<ReturnType<typeof twoCommitsAhead>>;

describe("a local land's receipt", () => {
  it.each([
    {
      who: "the captain's merge card press",
      autonomy: false,
      clicked: true,
      land: (lab: Lab) => lab.h.supervisor.settling.settle.reportCardSettle(lab.taskId, "land"),
    },
    {
      who: "the app under the project's autonomy",
      autonomy: true,
      clicked: false,
      land: (lab: Lab) =>
        lab.h.supervisor.settling.settle.reportCardSettle(
          lab.taskId,
          "land",
          undefined,
          undefined,
          undefined,
          "app",
        ),
    },
    {
      who: "the first mate's settle",
      autonomy: true,
      clicked: false,
      land: (lab: Lab): Promise<SettleOutcome> =>
        lab.h.supervisor.settling.settle.settleTaskDetailed(lab.taskId, "land"),
    },
  ])(
    "counts every commit $who landed as the captain's, and names him only for his own press",
    async ({ autonomy, clicked, land }) => {
      const lab = await twoCommitsAhead(autonomy);

      await expect(land(lab)).resolves.toMatchObject({ ok: true });

      expect(lab.h.tasks.get(lab.taskId)).toMatchObject({ status: "done", closedReason: "landed" });
      expect(git(lab.dir, "rev-parse", "main")).toBe(lab.head);
      const changes = new ChangeStore(lab.h.db).list();
      const receipt = changes.find((change) => change.taskId === lab.taskId)?.receipt;
      expect(receipt).toMatchObject({ outcome: "merged", sha: lab.head, from: lab.from });
      expect(receipt?.by).toBe(clicked ? "captain" : undefined);
      expect(captainMergeCommits(changes, lab.repoId)).toEqual([{ sha: lab.head, from: lab.from }]);
      await closedCopiesParked(lab.h);
    },
  );
});
