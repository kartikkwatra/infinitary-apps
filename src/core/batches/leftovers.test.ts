import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { LEFTOVER_BRANCH_AGE_MS, removeLeftovers } from "./leftovers";

// This file runs real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/leftover-batch-branches.md): real git against a bare host.
vi.setConfig({ testTimeout: 20_000 });

// Intent: a push cut at its time limit left two batch branches that no batch named, and the fix
// removes such branches. The rule, in plain words: a branch goes only when it is a batch branch,
// no batch of this home names it, no pull request is open from it, and it was combined a day ago
// or more, since another person's home may have pushed it moments before opening its own.
// Bounded check: every one of the 16 mixes of those four facts, on a real bare repository.

const NOW = Date.UTC(2026, 10, 11, 18, 30);

/** One commit combined a day ago or a minute short of it, pushed as `branch`. */
function pushed(at: Host, branch: string, isOld: boolean): void {
  const date = new Date(NOW - LEFTOVER_BRANCH_AGE_MS + (isOld ? 0 : 60_000)).toISOString();
  write(at.work, "src/mix.ts", `export const mix = "${branch}";\n`);
  run(at.work, "add", "-A");
  // The committer's date is when the app combined it, which only the environment sets.
  execFileSync("git", ["-C", at.work, "commit", "--quiet", "-m", `chore: ${branch}`], {
    env: { ...process.env, GIT_COMMITTER_DATE: date },
  });
  run(at.work, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
}

const branchesOf = (at: Host) =>
  run(at.bare, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").sort();

describe("removing leftover batch branches", () => {
  it("removes exactly the old batch branches no batch and no open pull request names", async () => {
    const at = host();
    const named = new Set<string>();
    const offered = new Set<string>();
    const expected: string[] = [];
    const kept: string[] = ["main"];
    for (let mix = 0; mix < 16; mix++) {
      const [own, isNamed, isOffered, isOld] = [1, 2, 4, 8].map((bit) => (mix & bit) !== 0);
      const branch = `${own ? "infinitary-batch" : "inf"}/mix${mix}`;
      pushed(at, branch, Boolean(isOld));
      if (isNamed) named.add(branch);
      if (isOffered) offered.add(branch);
      (own && !isNamed && !isOffered && isOld ? expected : kept).push(branch);
    }
    expect(expected).toEqual(["infinitary-batch/mix9"]);

    const { removed, gone } = await removeLeftovers({
      repoDir: at.home,
      named,
      offered: async (branch) => offered.has(branch),
      now: NOW,
    });

    expect(removed).toEqual(expected);
    expect(gone).toEqual([]);
    expect(branchesOf(at)).toEqual(kept.sort());
  });

  // Intent: INF-23273, "Never delete a branch by a custom name's pattern". The rule, in plain
  // words: a branch under a name of the project's own goes only when this home saved it before
  // pushing it, whatever else is true of it. Bounded check: every one of the 16 mixes of saved,
  // named, offered and old.
  it("never removes a branch under the project's own name that this home did not save, in every mix", async () => {
    const at = host();
    const named = new Set<string>();
    const offered = new Set<string>();
    const own: { branch: string; at: number }[] = [];
    // A teammate's branch that starts the same way.
    const kept: string[] = ["main", "acme/batch-spring-cleanup"];
    pushed(at, "acme/batch-spring-cleanup", true);
    for (let mix = 0; mix < 16; mix++) {
      const [isSaved, isNamed, isOffered, isOld] = [1, 2, 4, 8].map((bit) => (mix & bit) !== 0);
      const branch = `acme/batch-0000000${mix.toString(16)}`;
      pushed(at, branch, Boolean(isOld));
      if (isSaved) own.push({ branch, at: NOW - LEFTOVER_BRANCH_AGE_MS });
      if (isNamed) named.add(branch);
      if (isOffered) offered.add(branch);
      // Mix 9 alone is saved and old, and neither named nor offered.
      if (mix !== 9) kept.push(branch);
    }

    const { removed, gone } = await removeLeftovers({
      repoDir: at.home,
      named,
      own,
      offered: async (branch) => offered.has(branch),
      now: NOW,
    });

    expect(removed).toEqual(["acme/batch-00000009"]);
    expect(gone).toEqual(["acme/batch-00000009"]);
    expect(branchesOf(at)).toEqual(kept.sort());
  });

  it("keeps a saved name until its branch is gone and a push cut on its way can no longer land", async () => {
    const at = host();
    const { removed, gone } = await removeLeftovers({
      repoDir: at.home,
      named: new Set(["acme/batch-0000000c"]),
      own: [
        { branch: "acme/batch-0000000a", at: NOW - LEFTOVER_BRANCH_AGE_MS },
        { branch: "acme/batch-0000000b", at: NOW - LEFTOVER_BRANCH_AGE_MS + 60_000 },
        { branch: "acme/batch-0000000c", at: NOW - LEFTOVER_BRANCH_AGE_MS },
      ],
      offered: async () => false,
      now: NOW,
    });

    expect(removed).toEqual([]);
    expect(gone).toEqual(["acme/batch-0000000a"]);
  });
});
