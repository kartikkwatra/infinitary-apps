import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { readProjectNameFiles } from "./nameFiles";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/batch-branch-name.md): real git against a bare host.
vi.setConfig({ testTimeout: 20_000 });

// Intent: INF-23525's approved plan: saving a new batch branch name "looks in the project's files,
// at the branch batches go into, for the name in use", lists the check files and folds the others,
// and "batches go into a non-default branch: the page reads both branches".

const CI = ".github/workflows/ci.yml";

/** Commit `files` to `branch` where the project lives, and answer the commit. */
function push(at: Host, branch: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) write(at.work, path, text);
  run(at.work, "add", "-A");
  run(at.work, "commit", "-m", "ci: run the checks");
  run(at.work, "push", "origin", `HEAD:refs/heads/${branch}`);
  return run(at.work, "rev-parse", "HEAD");
}

const read = (at: Host, input: Partial<Parameters<typeof readProjectNameFiles>[0]> = {}) =>
  readProjectNameFiles({
    repoDir: at.home,
    remote: at.bare,
    into: "main",
    defaultBranch: "main",
    before: "infinitary-batch/",
    name: "acme/batch-",
    ...input,
  });

describe("the files that name a project's batch branches", () => {
  it("finds the name written plainly and as a pattern, tells check files from others, and skips a longer word", async () => {
    const at = host();
    push(at, "main", {
      [CI]: "on:\n  push:\n    branches: ['infinitary-batch/**', 'acme/batch-**']\n",
      ".gitlab-ci.yml": "rules:\n  - if: $CI_COMMIT_BRANCH =~ /^infinitary-batch\\//\n",
      ".github/workflows/nightly.yml": "on:\n  push:\n    branches: ['my-infinitary-batch/**']\n",
      "services/api/Jenkinsfile": "when { branch 'infinitary-batch/*' }\n",
      "docs/batches.md": "Each batch starts with infinitary-batch/.\n",
    });
    // An edit in the project's own folder is no commit of the branch.
    write(at.home, ".github/workflows/local.yml", "branches: ['infinitary-batch/**']\n");
    const [main, ...rest] = await read(at);
    expect(rest).toEqual([]);
    expect(main).toMatchObject({
      branch: "main",
      checksOld: [CI, ".gitlab-ci.yml", "services/api/Jenkinsfile"],
      othersOld: ["docs/batches.md"],
      checksNew: [CI],
    });
  });

  it("tells a name from one it starts with", async () => {
    const at = host();
    push(at, "main", {
      [CI]: "branches: ['acme/batch-**']\n",
      ".github/workflows/deploy.yml": "branches: ['acme/**']\n",
    });
    const [main] = await read(at, { before: "acme/", name: "acme/batch-" });
    expect(main?.checksOld).toEqual([".github/workflows/deploy.yml"]);
    expect(main?.checksNew).toEqual([CI]);
  });

  it("reads the batch's own base and the default branch, and which listed files are still there", async () => {
    const at = host();
    push(at, "main", { [CI]: "branches: ['infinitary-batch/**']\n" });
    const base = push(at, "next", {
      [CI]: "branches: ['infinitary-batch/**', 'acme/batch-**']\n",
    });
    // The branch moved on after the batch was combined onto `base`.
    push(at, "next", { [CI]: "branches: ['main']\n" });
    const listed = { next: [CI, ".circleci/config.yml"], main: [CI] };
    run(at.home, "fetch", "origin", "next");
    const [next, main] = await read(at, { into: "next", at: base, listed });
    expect(next).toMatchObject({
      branch: "next",
      commit: base,
      checksOld: [CI],
      checksNew: [CI],
      there: [CI],
    });
    expect(main).toMatchObject({ branch: "main", checksOld: [CI], checksNew: [], there: [CI] });
  });

  it("answers with a failure, never with no files, where the project cannot be reached", async () => {
    const at = host();
    await expect(read(at, { remote: `${dirname(at.bare)}/gone.git` })).rejects.toThrow();
  });
});
