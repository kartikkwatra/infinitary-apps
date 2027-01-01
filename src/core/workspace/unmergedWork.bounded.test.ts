import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { copiesThere, THERE } from "../../../tests/helpers/copiesThere";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type ComputerCopiesSide, retireCopy } from "../computers/copies";
import { homeCopies } from "../computers/homeCopies";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { keptRefFor, WorkspaceService } from "./workspaceService";

/**
 * The rules (#1600; docs/helper.md, "One rule on every computer"):
 * 1. A task's working copy counts as its unmerged commits every commit of
 *    its task branch and every commit it made on its checkout that is not
 *    on the main line, and never a commit its checkout only took in by a
 *    checkout or a reset: a pull request's head or another branch's commits.
 * 2. Removing that copy at its close still keeps every commit its checkout
 *    and its branch hold off the main line, the ones it only took in too.
 * A bounded check: every combination below runs on real git, at the home
 * through `WorkspaceService` and on a computer that runs work through its
 * own `WorkingCopies` with each order answered by that computer's handler,
 * on a fresh copy and on one the pool handed on from an earlier task that
 * fast-forwarded to every commit a case takes in. The copy is read as the
 * close reads it (the copies side's `shape`) and removed by `retireCopy`;
 * the expected answer is worked out from what the case made, never from the
 * code's own reading.
 */

// Integration budget (docs/test-cohorts.md): real git on every case, about
// 250 gits a case, nearly all of them the product's own. Each test is one
// side's six cases for one kind of copy and one way it takes in commits, in
// three lanes: a side's 84 cases in one test can pass a limit's ten-minute
// wall cap on a slow hosted Linux machine.
vi.setConfig({ testTimeout: 90_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** What the checkout takes in, someone else's commits off the main line. */
const TAKES = ["nothing", "merged pull request", "another branch"] as const;
/** How the checkout moves to what it takes in. */
const HOWS = ["detached", "local branch", "reset"] as const;

type Case = {
  /** A fresh copy, or one the pool handed on from an earlier task. */
  copy: "fresh" | "pooled";
  /** The task committed on its own branch before anything else. */
  branchCommit: boolean;
  take: (typeof TAKES)[number];
  how: (typeof HOWS)[number];
  /** The task committed on its checkout after the take; with nothing taken, on a detached checkout. */
  checkoutCommit: boolean;
  /** It switched to its task branch and back to its checkout before the reading. */
  revisit: boolean;
};

function cases(): Case[] {
  const all: Case[] = [];
  for (const copy of ["fresh", "pooled"] as const)
    for (const branchCommit of [false, true])
      for (const take of TAKES)
        for (const how of take === "nothing" ? (["detached"] as const) : HOWS)
          for (const checkoutCommit of [false, true])
            for (const revisit of checkoutCommit ? [false, true] : [false])
              all.push({ copy, branchCommit, take, how, checkoutCommit, revisit });
  return all;
}

const HOW_WORDS: Record<Case["how"], string> = {
  detached: "on a detached checkout",
  "local branch": "on a local branch",
  reset: "by a reset",
};

/**
 * The copy a case runs in and what its checkout takes in, by which move: the
 * group its tests run, six cases each.
 */
function standing(c: Case): string {
  const takes =
    c.take === "nothing"
      ? "takes nothing in"
      : `takes in ${c.take === "merged pull request" ? "a merged pull request" : "another branch"} ${HOW_WORDS[c.how]}`;
  return `for a ${c.copy} copy that ${takes}, in every combination of commits and revisit`;
}

/** Every case, each in the one group its standing names. */
function groups(): Map<string, Case[]> {
  const by = new Map<string, Case[]>();
  for (const c of cases()) by.set(standing(c), [...(by.get(standing(c)) ?? []), c]);
  return by;
}

function named(c: Case): string {
  return [
    c.copy,
    c.branchCommit ? "branch commit" : "no branch commit",
    c.take === "nothing" ? "takes nothing" : `takes ${c.take} by ${c.how}`,
    c.checkoutCommit ? "checkout commit" : "no checkout commit",
    ...(c.revisit ? ["revisits"] : []),
  ].join(", ");
}

const PULL = 7;
const MAINTAINER = ["-c", "user.name=Maintainer", "-c", "user.email=maintainer@example.invalid"];
const CONTRIBUTOR = ["-c", "user.name=Contributor", "-c", "user.email=contributor@example.invalid"];
const CREWMATE = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];

async function commitFile(
  cwd: string,
  file: string,
  text: string,
  message: string,
  who: readonly string[],
): Promise<string> {
  writeFileSync(join(cwd, file), text);
  await git(cwd, ["add", "-A"]);
  await git(cwd, [...who, "commit", "--quiet", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

/**
 * Where the project lives, as #1600's reporter had it: pull request #7's
 * two commits squash-merged into `main` as GitHub merges one, its branch
 * deleted and its head kept at `refs/pull/7/head`, and a `develop` branch
 * three commits past `main`. Every lane reads this one repository and none
 * writes to it: the cases only fetch and clone from it.
 */
async function projectOrigin(): Promise<string> {
  const root = scratchDir("infinitary-taken-in-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const seed = join(root, "seed");
  await git(root, ["clone", "--quiet", origin, seed]);
  writeFileSync(join(seed, ".gitignore"), "node_modules/\n");
  await commitFile(seed, "README.md", "# meter\n", "chore: start the meter", MAINTAINER);
  await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
  await git(seed, ["switch", "--quiet", "--create", "fix-drift"]);
  await commitFile(seed, "clock.txt", "drift fixed\n", "fix: the clock's drift", CONTRIBUTOR);
  await commitFile(seed, "clock-check.txt", "drift\n", "test: the clock's drift", CONTRIBUTOR);
  await git(seed, ["push", "--quiet", "origin", `fix-drift:refs/pull/${PULL}/head`]);
  await git(seed, ["switch", "--quiet", "main"]);
  await git(seed, ["merge", "--quiet", "--squash", "fix-drift"]);
  await git(seed, [...MAINTAINER, "commit", "--quiet", "-m", `fix: the clock's drift (#${PULL})`]);
  await git(seed, ["push", "--quiet", "origin", "main"]);
  await git(seed, ["switch", "--quiet", "--create", "develop"]);
  for (const n of [1, 2, 3])
    await commitFile(seed, `develop-${n}.txt`, `${n}\n`, `feat: develop step ${n}`, MAINTAINER);
  await git(seed, ["push", "--quiet", "origin", "develop"]);
  return origin;
}

let origin: string;
beforeAll(async () => {
  origin = await projectOrigin();
});

/** The home's clone of the project, one for each lane. */
async function homeClone(): Promise<string> {
  const home = scratchDir("infinitary-taken-in-home-");
  await git(home, ["clone", "--quiet", origin, "."]);
  return home;
}

/** Fetches what a case takes in, as a crewmate reads a pull request or a branch, and names it. */
async function target(cwd: string, take: Exclude<Case["take"], "nothing">): Promise<string> {
  if (take === "another branch") {
    await git(cwd, ["fetch", "--quiet", "origin", "develop"]);
    return "origin/develop";
  }
  await git(cwd, ["fetch", "--quiet", "origin", `refs/pull/${PULL}/head`]);
  return git(cwd, ["rev-parse", "FETCH_HEAD"]);
}

/**
 * An earlier task in the copy the pool hands on next: it fast-forwards to
 * every commit a case takes in, so its HEAD log shows each as made there,
 * and leaves a mark in its dependency tree, which the pool keeps.
 */
async function primeAndRetire(
  cwd: string,
  primer: string,
  side: ComputerCopiesSide,
  home: string,
  settled: () => Promise<void>,
): Promise<void> {
  mkdirSync(join(cwd, "node_modules"), { recursive: true });
  writeFileSync(join(cwd, "node_modules", ".primer"), primer);
  for (const take of ["merged pull request", "another branch"] as const) {
    const to = await target(cwd, take);
    await git(cwd, ["checkout", "--quiet", "--detach", await git(cwd, ["merge-base", "HEAD", to])]);
    await git(cwd, ["merge", "--quiet", "--ff-only", to]);
  }
  expect((await retireCopy(side, primer, { home: async () => home })).outcome).toBe("removed");
  await settled();
}

/** Runs one case in the task's copy at `cwd` and checks both rules against what it made. */
async function check(
  c: Case,
  task: string,
  cwd: string,
  side: ComputerCopiesSide,
  home: string,
  primer: string | null,
): Promise<void> {
  const marker = join(cwd, "node_modules", ".primer");
  expect(existsSync(marker) ? readFileSync(marker, "utf8") : null, named(c)).toBe(primer);
  const branch = await git(cwd, ["symbolic-ref", "--short", "HEAD"]);
  if (c.branchCommit)
    await commitFile(cwd, "notes.md", `notes of ${task}\n`, "docs: the meter's notes", CREWMATE);
  if (c.take === "nothing") {
    if (c.checkoutCommit) await git(cwd, ["checkout", "--quiet", "--detach"]);
  } else {
    const to = await target(cwd, c.take);
    if (c.how === "detached") await git(cwd, ["checkout", "--quiet", "--detach", to]);
    else if (c.how === "local branch")
      await git(cwd, ["checkout", "--quiet", "-b", `look-${task}`, to]);
    else {
      await git(cwd, ["checkout", "--quiet", "-b", `look-${task}`]);
      await git(cwd, ["reset", "--quiet", "--hard", to]);
    }
  }
  if (c.checkoutCommit)
    await commitFile(
      cwd,
      "reading.md",
      `read by ${task}\n`,
      "docs: what the reading found",
      CREWMATE,
    );
  if (c.revisit) {
    await git(cwd, ["checkout", "--quiet", branch]);
    await git(cwd, ["checkout", "--quiet", "-"]);
  }
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  const branchTip = await git(cwd, ["rev-parse", `refs/heads/${branch}`]);

  const own = Number(c.branchCommit) + Number(c.checkoutCommit);
  expect((await side.shape(task)).unmerged, named(c)).toEqual({
    dirty: false,
    unlandedCommits: own,
  });

  const retired = await retireCopy(side, task, { home: async () => home });
  expect(retired.outcome, named(c)).toBe("removed");
  const offMain = [
    ...(c.take !== "nothing" || c.branchCommit || c.checkoutCommit ? [head] : []),
    ...(c.branchCommit ? [branchTip] : []),
  ];
  const kept = await git(home, ["rev-parse", "--verify", "--quiet", keptRefFor(task)]).catch(
    () => null,
  );
  if (offMain.length === 0) {
    expect(kept, named(c)).toBeNull();
    return;
  }
  for (const sha of offMain)
    await expect(
      git(home, ["merge-base", "--is-ancestor", sha, kept ?? "no kept commit"]),
      `${named(c)}: ${sha} kept`,
    ).resolves.toBe("");
}

/** A group's cases, split into lanes that each run on a home's clone and working copies of their own. */
async function inLanes(
  group: readonly Case[],
  run: (lane: Case[], index: number) => Promise<void>,
): Promise<void> {
  const lanes = Array.from({ length: LANES }, (_, index) =>
    group.filter((_, at) => at % LANES === index),
  );
  await Promise.all(lanes.map(run));
}

const LANES = 3;

describe("#1600: a working copy's unmerged commits are those it made, never those it only took in, and its removal keeps both", () => {
  // The groups run one after another, each group's two sides at once.
  for (const [title, group] of groups())
    describe(title, () => {
      it.concurrent("holds at the home", async () => {
        await inLanes(group, async (lane, index) => {
          const home = await homeClone();
          const fresh = new WorkspaceService(
            appPathsFor(scratchDir("infinitary-taken-in-fresh-")),
            { pool: false },
          );
          const pooled = new WorkspaceService(appPathsFor(scratchDir("infinitary-taken-in-pool-")));
          let n = 0;
          for (const c of lane) {
            const task = `h${index}-${++n}`;
            const workspace = c.copy === "fresh" ? fresh : pooled;
            const sideOf = (made: Awaited<ReturnType<WorkspaceService["createTaskWorktree"]>>) =>
              homeCopies(workspace, async () => made);
            let primer: string | null = null;
            if (c.copy === "pooled") {
              primer = `hp${index}-${n}`;
              const made = await workspace.createTaskWorktree(primer, home);
              await primeAndRetire(made.cwd, primer, sideOf(made), home, () =>
                workspace.poolSettled(),
              );
            }
            const made = await workspace.createTaskWorktree(task, home);
            await check(c, task, made.cwd, sideOf(made), home, primer);
            await workspace.poolSettled();
          }
        });
      });

      it.concurrent("holds on a computer that runs work", async () => {
        await inLanes(group, async (lane, index) => {
          const home = await homeClone();
          const freshDir = scratchDir("infinitary-taken-in-there-fresh-");
          const pooledDir = scratchDir("infinitary-taken-in-there-pool-");
          const there = {
            fresh: { dataDir: freshDir, copies: new WorkingCopies(freshDir, { pool: false }) },
            pooled: { dataDir: pooledDir, copies: new WorkingCopies(pooledDir) },
          };
          let n = 0;
          for (const c of lane) {
            const task = `t${index}-${++n}`;
            const { dataDir, copies } = there[c.copy];
            const side = copiesThere({ dataDir, copies }).copiesOn(THERE);
            let primer: string | null = null;
            if (c.copy === "pooled") {
              primer = `tp${index}-${n}`;
              const { dir } = await copies.prepare(primer, { origin });
              await primeAndRetire(dir, primer, side, home, () => copies.poolSettled());
            }
            const { dir } = await copies.prepare(task, { origin });
            await check(c, task, dir, side, home, primer);
            await copies.poolSettled();
          }
        });
      });
    });
});
