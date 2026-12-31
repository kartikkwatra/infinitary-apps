import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { host, run } from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { batchBranchClash, batchBranchNameRefusal } from "./batchBranchCheck";
import { RepoRegistry } from "./repoRegistry";
import { seedProject } from "./seedProject";

// Integration budget (docs/test-cohorts/batch-branch-name.md): real git, one process per name.
vi.setConfig({ testTimeout: 30_000 });

// Intent: INF-23273, "that branch name should be customizable", refusing "a name Git does not
// accept or that clashes with existing branches or task branches, in plain words beside the
// field".

/** A code as `Batches` ends every batch's branch with. */
const CODE = "1a2b3c4d";

describe("a batch branch name", () => {
  // The rule, in plain words: a name is taken exactly when Git takes the branch a batch would get
  // from it. Bounded check, against real git: every ASCII character inside a name but NUL and the
  // line break that ends one here, and every name of one to three of these parts.
  it("is refused exactly where Git takes no branch that starts with it", () => {
    const parts = ["a", "-", "/", ".", ".lock", "@{", "~", " ", "\t", "HEAD", "é"];
    const names = [
      ...Array.from({ length: 127 }, (_, at) => String.fromCharCode(at + 1))
        .filter((character) => character !== "\n")
        .map((character) => `a${character}b`),
      ...parts.flatMap((first) => [
        first,
        ...parts.flatMap((second) => [
          `${first}${second}`,
          ...parts.map((third) => `${first}${second}${third}`),
        ]),
      ]),
    ];
    const answers = execFileSync(
      "sh",
      [
        "-c",
        `while IFS= read -r name; do git check-ref-format --branch "\${name}${CODE}" >/dev/null 2>&1 && echo taken || echo refused; done`,
      ],
      { input: `${names.join("\n")}\n`, encoding: "utf8" },
    );
    const git = answers.trim().split("\n");
    expect(git).toHaveLength(126 + 11 + 11 ** 2 + 11 ** 3);
    expect(names.map((name) => (batchBranchNameRefusal(name) ? "refused" : "taken"))).toEqual(git);
    // Both answers were met often enough for the comparison to say something.
    expect(git.filter((answer) => answer === "taken").length).toBeGreaterThan(100);
    expect(git.filter((answer) => answer === "refused").length).toBeGreaterThan(100);
  });

  it("says in plain words why it is refused", () => {
    expect(batchBranchNameRefusal("acme batch/")).toBe(
      "Git takes no branch that starts with acme batch/. Use letters, digits, hyphens and single slashes, such as acme/batch-.",
    );
    for (const [name, start] of [
      ["inf/batch-", "inf/"],
      ["inf", "inf/"],
      ["fm/task-batch-", "fm/task-"],
      ["fm/", "fm/task-"],
    ] as const)
      expect(batchBranchNameRefusal(name)).toBe(
        `Branches that start with ${start} are for your crew's own work. Choose another name.`,
      );
  });

  // The rule, in plain words: a name is refused where Git could make no batch branch beside a
  // branch already there, or where a branch that is no batch's starts the same way. Bounded check:
  // every pair of these names and branches, against a real repository that holds the one branch.
  it("clashes with each branch Git keeps none beside, and each other branch that starts the same way", () => {
    /** Each name, and the branches below that clash with it. */
    const clashes: Record<string, string[]> = {
      "acme/": [
        ...["acme", "acme/batch", "acme/batch-", "acme/batch-spring"],
        ...[`acme/${CODE}/x`, `acme/batch-${CODE}`],
      ],
      "acme/batch-": ["acme", "acme/batch-", "acme/batch-spring"],
      "acme/batch/": ["acme", "acme/batch"],
      batch: ["batch", "batch-9", "batches/old"],
      release: ["release", "release-notes", "release/next", `release/${CODE}`],
      "release/": ["release", "release/next"],
    };
    const branches = [
      "main",
      "acme",
      "acme/batch",
      "acme/batch-",
      "acme/batch-spring",
      `acme/${CODE}/x`,
      `acme/${CODE}`,
      `acme/batch-${CODE}`,
      "batch",
      "batch-9",
      "batches/old",
      `batch${CODE}`,
      "release",
      "release-notes",
      "release/next",
      `release/${CODE}`,
    ];
    const repo = scratchDir("batch-branch-clash-");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" })
        .toString()
        .trim();
    git("init", "--quiet");
    const commit = git(
      ...["-c", "user.name=Ada", "-c", "user.email=ada@example.com"],
      ...["commit-tree", "-m", "start", git("hash-object", "-t", "tree", "-w", "/dev/null")],
    );
    const makes = (branch: string) => {
      try {
        git("update-ref", `refs/heads/${branch}`, commit);
        return true;
      } catch {
        return false;
      }
    };
    for (const [name, clashing] of Object.entries(clashes)) {
      const refused = branches.filter((branch) => batchBranchClash(name, [branch]));
      expect(refused, name).toEqual(
        clashing.sort((a, b) => branches.indexOf(a) - branches.indexOf(b)),
      );
      // Nothing it takes leaves Git unable to make the next batch's branch.
      for (const branch of branches.filter((one) => !refused.includes(one))) {
        expect(makes(branch), branch).toBe(true);
        expect(makes(`${name}9f8e7d6c`), `${name} beside ${branch}`).toBe(true);
        for (const made of [branch, `${name}9f8e7d6c`])
          git("update-ref", "-d", `refs/heads/${made}`);
      }
    }
  });
});

describe("saving a project's batch branch name", () => {
  /** A project where `at` lives, whose tasks work on `taskBranches`. */
  function project(taskBranches: string[] = []) {
    const at = host();
    const db = freshDatabase();
    const repos = new RepoRegistry(db, at.home);
    repos.knowTaskBranches(() => taskBranches);
    seedProject(db, { id: "meter", name: "meter", path: at.home, origin: at.bare });
    const save = async (batchBranch: string | null) => {
      await repos.checkDetails("meter", { batchBranch });
      repos.recordBatchNames("meter", { inUse: batchBranch ?? "" });
    };
    return { at, repos, save, saved: () => repos.get("meter")?.batchBranch };
  }

  it("keeps the name as text, and the app's own or an empty one as none", async () => {
    const { save, saved } = project();
    expect(saved()).toBeUndefined();
    await save(" acme/batch- ");
    expect(saved()).toBe("acme/batch-");
    for (const own of ["infinitary-batch/", "", null]) {
      await save("acme/batch-");
      await save(own);
      expect(saved(), String(own)).toBeUndefined();
    }
  });

  it("refuses a name that clashes where the project lives or with a task's branch, and keeps the one before", async () => {
    const { at, save, saved } = project(["feat/csv-export"]);
    await save("acme/batch-");
    run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/train/spring");
    await expect(save("train/")).rejects.toThrow(
      "Your project has a branch named train/spring, which starts the same way and is not a batch's.",
    );
    await expect(save("main/")).rejects.toThrow(
      "Your project has a branch named main, and Git keeps no other branch under it.",
    );
    // A task's branch may not be pushed yet, so only the app can know of it.
    await expect(save("feat/")).rejects.toThrow("feat/csv-export");
    expect(saved()).toBe("acme/batch-");
  });

  it("saves a name again, or the start of one, whose earlier batches are still there, and nothing while the branches cannot be read", async () => {
    const { at, repos, save, saved } = project();
    const branch = `acme/batch-${CODE}`;
    run(at.work, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    await save("acme/batch-");
    expect(saved()).toBe("acme/batch-");
    // The start of the earlier name: only the project's record tells its batch from a teammate's
    // branch.
    await expect(save("acme/")).rejects.toThrow(`Your project has a branch named ${branch}`);
    const ownBranches = [{ branch, origin: at.bare, at: 1 }];
    repos.recordBatch("meter", { line: [], receipts: [], leftOut: [], ownBranches });
    await save("acme/");
    expect(saved()).toBe("acme/");
    run(at.home, "remote", "set-url", "origin", join(at.home, "gone.git"));
    await expect(save("train/")).rejects.toThrow("so the name was not saved");
    expect(saved()).toBe("acme/");
  });
});
