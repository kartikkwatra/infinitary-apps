import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reviewTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { mergeApproval } from "../../../tests/helpers/mergeApproval";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { CrewMachines } from "../placed/crewMachines";
import { seedTask } from "../tasks/seedTask";
import { renderReviewBrief } from "./reviewBrief";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Real git and a crew harness per case, as reviews.covered.test.ts (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 10_000 });

/** A project, a crewmate's open change in it, and its reviewer, over real git. */
async function changeInAProject() {
  const repo = gitRepo();
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate();
  const harness = setup(builder, { realWorkspace: true, crewmates: [reviewer] });
  const { repo: view } = await harness.repos.setup({
    kind: "adopt",
    path: repo.dir,
    name: repo.name,
  });
  harness.repos.configure(view.id, { delivery: "direct-pr" });
  const { taskId, started } = await harness.supervisor.intake.commission({
    title: "Trim the meter words",
    intent: intentOf("trim the meter words"),
    repoId: view.id,
    shape: { rigor_ask: "reviewed" },
  });
  await started;
  await tick();
  const worktree = harness.tasks.get(taskId)?.worktreeDir;
  if (!worktree) throw new Error(`${taskId} has no working copy yet.`);
  const git = (dir: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
      { encoding: "utf8" },
    ).trim();
  const commit = (dir: string, subject: string, file: string, text: string) => {
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "-q", "-m", subject);
    return git(dir, "rev-parse", "HEAD");
  };
  const review = async () => {
    const opened = await harness.supervisor.intake.commission({
      title: "Review",
      intent: intentOf("trim the meter words"),
      shape: { review_of: taskId },
    });
    await opened.started;
    return opened.taskId;
  };
  /** The open batch's branch moved from `version`, with the readings, to `newer`, with the units too. */
  const recordBatch = (base: string, version: string, newer: string) => {
    const member = (id: string, head: string, title: string) => ({
      taskId: id,
      branch: `inf/${id}`,
      head,
      commit: head,
      title,
      body: `${title}.`,
      at: 1,
    });
    harness.repos.recordBatch(view.id, {
      ...EMPTY_BATCH_RECORD,
      open: {
        branch: "infinitary/batch/one",
        head: newer,
        base,
        since: 1,
        members: [
          member("readings", version, "Add the readings"),
          member("units", newer, "Add the units"),
        ],
        earlier: [{ head: version, members: [{ taskId: "readings", head: version }] }],
      },
    });
  };
  return { repo, harness, reviewer, taskId, worktree, git, commit, review, recordBatch };
}

/**
 * The brief of a review of a change on another computer, built on the batch version `version`:
 * with `carriesOwn`, that version carried the change's earlier version too, and the computer goes
 * away before it answers the read that names it.
 */
async function placedReview(carriesOwn: boolean) {
  const head = "0123456789abcdef0123456789abcdef01234567";
  const version = "fedcba9876543210fedcba9876543210fedcba98";
  const repo = gitRepo();
  try {
    const machines = {
      computers: () => [],
      ready: () => true,
      folders: (device: string, id: string) => ({
        work: `/${device}/${id}/work`,
        sessions: `/${device}/${id}/sessions`,
        evidence: `/${device}/${id}/evidence`,
      }),
      checkedOut: async () => null,
      revision: async (...ask: Parameters<CrewMachines["revision"]>) => {
        if (ask[8]?.length) throw new Error("The connection closed.");
        return {
          headSha: head,
          changedFiles: ["src/meter.ts", "src/readings.ts"],
          onBatch: { from: version, changedFiles: ["src/meter.ts"] },
          changeLines: { base: version, added: 1, deleted: 0 },
        };
      },
    } as unknown as CrewMachines;
    const { supervisor, tasks, repos } = setup(fakeCrewmate(), { machines });
    const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
    repos.configure(view.id, { delivery: "direct-pr" });
    const { taskId } = await supervisor.intake.commission({
      title: "Trim the meter words",
      intent: intentOf("trim the meter words"),
      repoId: view.id,
    });
    await tick();
    tasks.placement.setDevice(taskId, "mini");
    if (carriesOwn)
      repos.recordBatch(view.id, {
        ...EMPTY_BATCH_RECORD,
        open: {
          branch: "infinitary/batch/one",
          head: version,
          base: "main",
          since: 1,
          members: ["readings", taskId].map((id) => ({
            taskId: id,
            branch: `inf/${id}`,
            head: version,
            commit: version,
            title: id,
            body: `${id}.`,
            at: 1,
          })),
        },
      });
    // Whether the reviewer then starts on that computer is the placement tests' to pin.
    await supervisor.intake
      .commission({
        title: "Review",
        intent: intentOf("trim the meter words"),
        shape: { review_of: taskId },
      })
      .catch(() => {});
    const [opened] = tasks.graph.children(taskId).filter((child) => child.shape?.kind === "review");
    return { prompt: opened?.prompt, head, version };
  } finally {
    repo.dispose();
  }
}

// A change its crewmate built on a waiting batch's version, without being
// told to rebuild there, counted that version's other changes as its own on
// the review round once the batch moved on to a newer version: +61,580 -9,440 for a 9-file, +96 -11 change. The round
// counts from the versions the merge card counts from (`changeCountFrom`).
describe("a review round on a change built on a waiting batch version", () => {
  it("counts only the change's own lines", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree } = at;
    try {
      const main = git(repo.dir, "rev-parse", "main");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", "main");
      const others = Array.from({ length: 40 }, (_, n) => `export const reading${n} = ${n};`);
      const version = commit(
        repo.dir,
        "feat: add the readings",
        "readings.ts",
        `${others.join("\n")}\n`,
      );
      // The batch then moves on to a newer version that the change does not hold.
      const newer = commit(
        repo.dir,
        "feat: add the units",
        "units.ts",
        "export const unit = 'kWh';\n",
      );
      git(repo.dir, "checkout", "-q", "main");
      git(worktree, "reset", "-q", "--hard", version);
      const head = commit(
        worktree,
        "fix: trim the meter words",
        "meter.ts",
        "export const meter = 'short';\n",
      );
      at.recordBatch(main, version, newer);

      const reviewId = await at.review();

      const delivery = at.harness.tasks.get(reviewId)?.delivery;
      expect(delivery?.headSha).toBe(head);
      expect(delivery?.reviewLines).toEqual({ added: 1, deleted: 0 });
    } finally {
      repo.dispose();
    }
  });

  // INF-12199: a rebuild moved the change from one batch version to a newer one after its review
  // passed, and the reviewer was told to line both versions up from the default branch.
  it("lines a passed version up with the rebuilt one from the version each was built on, in its first round and the next", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree, harness, reviewer } = at;
    const own = (text: string) => commit(worktree, "fix: trim the meter words", "meter.ts", text);
    try {
      const main = git(repo.dir, "rev-parse", "main");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", "main");
      const version = commit(repo.dir, "feat: add the readings", "readings.ts", "// readings\n");
      const newer = commit(repo.dir, "feat: add the units", "units.ts", "// units\n");
      git(repo.dir, "checkout", "-q", "main");
      git(worktree, "reset", "-q", "--hard", version);
      const passed = own("export const meter = 'short';\n");
      seedDelivery(harness.tasks, at.taskId, { reviewVerdict: "pass", reviewSha: passed });
      git(worktree, "reset", "-q", "--hard", newer);
      const rebuilt = own("export const meter = 'shorter';\n");
      at.recordBatch(main, version, newer);

      const reviewId = await at.review();
      await vi.waitFor(() =>
        expect(reviewer.promptCalls.at(-1)).toContain(
          `git range-diff ${version}..${passed} ${newer}..${rebuilt} lines the two versions up`,
        ),
      );

      await reviewTurn(harness, reviewer, 1, reviewId, "The meter word is still long.", {
        code: "findings",
        findings: [
          {
            id: "F1",
            severity: "error",
            file: "meter.ts",
            line: 1,
            text: "the meter word is still long",
            action: "auto-fix",
          },
        ],
        risk: { level: "low", why: "one word moves." },
      });
      const fixed = own("export const meter = 'm';\n");
      await harness.supervisor.steer.steerCrewmate(reviewId, `re-review at head ${fixed}`);
      await vi.waitFor(() =>
        expect(reviewer.promptCalls.at(-1)).toContain(
          `git range-diff ${version}..${passed} ${newer}..${fixed} lines the two versions up`,
        ),
      );
    } finally {
      repo.dispose();
    }
  });

  // INF-12199's review: where the batch version holds an earlier version of the change that a later
  // change of the batch edited again, that work cannot be taken out, and a list read from there
  // would leave out the change's own first file with no word of it.
  it("lists every file against the default branch where the version holds the change's own earlier work", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree, harness, reviewer } = at;
    try {
      const main = git(repo.dir, "rev-parse", "main");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", "main");
      const earlier = commit(repo.dir, "fix: trim the meter words", "meter.ts", "// short\n");
      const version = commit(repo.dir, "feat: name the meter", "meter.ts", "// short name\n");
      git(repo.dir, "checkout", "-q", "main");
      git(worktree, "reset", "-q", "--hard", version);
      const head = commit(worktree, "fix: name the unit", "unit.ts", "// kWh\n");
      const member = (taskId: string, commitSha: string, title: string) => ({
        taskId,
        branch: `inf/${taskId}`,
        head: commitSha,
        commit: commitSha,
        title,
        body: `${title}.`,
        at: 1,
      });
      harness.repos.recordBatch(harness.tasks.get(at.taskId)?.repoId ?? "", {
        ...EMPTY_BATCH_RECORD,
        open: {
          branch: "infinitary/batch/one",
          head: version,
          base: main,
          since: 1,
          members: [
            member(at.taskId, earlier, "Trim the meter words"),
            member("names", version, "Name the meter"),
          ],
        },
      });

      await at.review();
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
      const brief = reviewer.promptCalls[0] ?? "";
      expect(brief).toContain(`(git diff <default>...${head})`);
      expect(brief).toContain('- "meter.ts"');
      expect(brief).toContain('- "unit.ts"');
    } finally {
      repo.dispose();
    }
  });

  // INF-12199's review: a list read from the default branch holds the approved change under this one
  // too, so an earlier passed version read without it would show that change as added since.
  it("lines a passed version up with the head where the list holds another change's approved work", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree, harness } = at;
    try {
      const repoId = harness.tasks.get(at.taskId)?.repoId ?? "";
      const approved = commit(worktree, "feat: add the readings", "readings.ts", "// readings\n");
      seedTask(harness.tasks, {
        id: "readings",
        title: "Add the readings",
        status: "idle",
        repoId,
        branch: "inf/readings",
        worktreeDir: scratchDir("infinitary-review-readings-"),
      });
      seedDelivery(harness.tasks, "readings", {
        headSha: approved,
        mergeAuthorization: mergeApproval(repoId, [approved]),
      });
      const passed = commit(worktree, "fix: trim the meter words", "meter.ts", "// short\n");
      const head = commit(worktree, "fix: name the unit", "unit.ts", "// kWh\n");
      const builder = harness.tasks.get(at.taskId);
      if (!builder) throw new Error(`${at.taskId} is gone.`);

      const facts = await harness.supervisor["reviews"].reviewFacts(builder, { passed });
      expect(facts.headSha).toBe(head);
      expect([...(facts.changedFiles ?? [])].sort()).toEqual([
        "meter.ts",
        "readings.ts",
        "unit.ts",
      ]);
      const brief = renderReviewBrief(
        { goal: "g", userWords: "trim the meter words" },
        "direct-pr",
        { ...facts, passedHead: passed },
      );
      const [, before = "", after = ""] = /git range-diff (\S+) (\S+) lines/.exec(brief) ?? [];
      const lined = git(
        repo.dir,
        "range-diff",
        "--no-patch",
        before.replace("<default>", "main"),
        after.replace("<default>", "main"),
      );
      expect(
        lined.split("\n").map((line) => line.replace(/^.*?: +\S+ (.) .+?: +\S+ /, "$1 ")),
      ).toEqual([
        "= feat: add the readings",
        "= fix: trim the meter words",
        "> fix: name the unit",
      ]);
    } finally {
      repo.dispose();
    }
  });

  // INF-12199's review: a rebase gave the approved work under the passed version new commits, which
  // the commit that version starts at does not hold, so they show as removed from this change.
  it("says another change's rebased commits are out of scope beside a known start", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree, harness } = at;
    try {
      const repoId = harness.tasks.get(at.taskId)?.repoId ?? "";
      const main = git(repo.dir, "rev-parse", "main");
      const approved = commit(worktree, "feat: add the readings", "readings.ts", "// readings\n");
      seedTask(harness.tasks, {
        id: "readings",
        title: "Add the readings",
        status: "idle",
        repoId,
        branch: "inf/readings",
        worktreeDir: scratchDir("infinitary-review-readings-"),
      });
      seedDelivery(harness.tasks, "readings", {
        headSha: approved,
        mergeAuthorization: mergeApproval(repoId, [approved]),
      });
      commit(worktree, "fix: trim the meter words", "meter.ts", "// short\n");
      commit(repo.dir, "feat: add a clock", "clock.ts", "// clock\n");
      git(worktree, "rebase", "-q", "main");
      const passed = git(worktree, "rev-parse", "HEAD");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", main);
      git(repo.dir, "merge", "-q", "--squash", approved);
      git(repo.dir, "commit", "-q", "-m", "merge the readings");
      const version = git(repo.dir, "rev-parse", "HEAD");
      const newer = commit(repo.dir, "feat: add the units", "units.ts", "// units\n");
      git(repo.dir, "checkout", "-q", "main");
      at.recordBatch(main, version, newer);
      git(worktree, "reset", "-q", "--hard", newer);
      git(worktree, "cherry-pick", passed);
      const builder = harness.tasks.get(at.taskId);
      if (!builder) throw new Error(`${at.taskId} is gone.`);

      const facts = await harness.supervisor["reviews"].reviewFacts(builder, { passed });
      expect(facts.onBatch).toBe(newer);
      expect(facts.passedFrom).toBeDefined();
      const brief = renderReviewBrief(
        { goal: "g", userWords: "trim the meter words" },
        "direct-pr",
        { ...facts, passedHead: passed },
      );
      const [, before = "", after = "", words = ""] =
        /git range-diff (\S+) (\S+) lines the two versions up commit by commit; ([^;]+);/.exec(
          brief,
        ) ?? [];
      const lined = git(repo.dir, "range-diff", "--no-patch", before, after);
      expect(
        lined.split("\n").map((line) => line.replace(/^.*?: +\S+ (.) .+?: +\S+ /, "$1 ")),
      ).toEqual(["< feat: add the readings", "= fix: trim the meter words"]);
      // Never of the head: another change's commit that only it shows would merge with this one.
      expect(words).toMatch(new RegExp(`only ${passed} shows .* is out of scope$`));
    } finally {
      repo.dispose();
    }
  });

  // INF-12199's review: a reviewer's own clone holds the commits its branch names, and the commit
  // a change starts at is none of them once the change took newer commits from the default branch.
  it("names what to read in a clone that lacks the commit the change starts at", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree, reviewer } = at;
    const clone = scratchDir("infinitary-review-clone-");
    try {
      const main = git(repo.dir, "rev-parse", "main");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", "main");
      const version = commit(repo.dir, "feat: add the readings", "readings.ts", "// readings\n");
      const newer = commit(repo.dir, "feat: add the units", "units.ts", "// units\n");
      git(repo.dir, "checkout", "-q", "main");
      commit(repo.dir, "feat: add a clock", "clock.ts", "// clock\n");
      git(worktree, "reset", "-q", "--hard", version);
      commit(worktree, "fix: trim the meter words", "meter.ts", "// short\n");
      git(worktree, "merge", "-q", "--no-edit", "main");
      at.recordBatch(main, version, newer);

      await at.review();
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
      const brief = reviewer.promptCalls[0] ?? "";
      git(clone, "clone", "-q", "--no-local", repo.dir, ".");
      const [, start = "", head = ""] = /\(git diff (\S+) (\S+)\)/.exec(brief) ?? [];
      expect(() => git(clone, "cat-file", "-e", `${start}^{commit}`)).toThrow();
      const [, instead = ""] =
        new RegExp(`if ${start} is not in this working copy.*?git diff (\\S+) -- <path>`).exec(
          brief,
        ) ?? [];
      expect(instead).toBe(`<default>...${head}`);
      expect(
        git(clone, "diff", "--name-only", instead.replace("<default>", "main"), "--", "meter.ts"),
      ).toBe("meter.ts");
    } finally {
      repo.dispose();
    }
  });

  // INF-12199, for a change that runs on another computer: that computer reads it, and an answer
  // from one that names no batch version is `reviews.test.ts`'s placed case.
  it("gives the reviewer the paths and the commit another computer read the change from", async () => {
    const { prompt, head, version } = await placedReview(false);
    expect(prompt).toContain(`(git diff ${version} ${head})`);
    expect(prompt).toContain('- "src/meter.ts"');
    expect(prompt).not.toContain("src/readings.ts");
  });

  // INF-12199's review: that computer's first answer is read before it hears which of the version's
  // changes are the change's own, so it cannot stand in for the second.
  it("lists every file where another computer could not say which work of the version is the change's own", async () => {
    const { prompt, head } = await placedReview(true);
    expect(prompt).toContain(`(git diff <default>...${head})`);
    expect(prompt).toContain('- "src/meter.ts"');
    expect(prompt).toContain('- "src/readings.ts"');
  });
});
