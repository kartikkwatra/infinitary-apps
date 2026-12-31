import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { batchBase } from "../scripts/affected-phone.ts";
import { LEFT_MAIN_REF } from "../scripts/stale-version.ts";
import { startGitHttpHost } from "./helpers/gitHttpHost";
import {
  codeChecksName,
  everyAnswer,
  type Job,
  nextRunId,
  type Push,
  phoneCheckout,
  practiceOn,
  pushRun,
  repository,
  scratch,
  signIn,
  standIn,
} from "./helpers/pushedBranch";
import { loadCi, root } from "./helpers/releaseWorkflows";

// The branch check's step that finds a change's base, and the phone request's
// checkout that reads the same batch and practice versions, each run against a
// scratch origin.
vi.setConfig({ testTimeout: 10_000 });

/**
 * INF-5379's plan, piece 2 (the captain chose to file it: "each round saves 30
 * to 40 minutes, and a bad repair is caught one rerun later"): a held batch's
 * repair is built on the batch's version, so its own check measures it from
 * that version, never the whole batch from main. The captain's later ask
 * ("we simply rely on them being covered by the batch's checks run") has the
 * step name that version as its `batch` output, which every later step skips
 * on. The real step's script runs in a scratch checkout that ci.yml's own
 * checkout of a pushed branch made from a scratch origin, and against a
 * stand-in for GitHub's list of the batch workflow's runs and each run's
 * jobs.
 */
describe("the change's base (ci.yml)", () => {
  // A run whose batch job started lists its called workflow's jobs under the
  // batch job's name, whatever each one's conclusion; one whose `if` refused
  // it lists that job alone, skipped, as runs 46190936933 and 46107047379
  // read.
  const ranJobs: Job[] = [
    { name: "Merge batch · Batch checks / Merge batch · Read the batch", conclusion: "success" },
    {
      name: "Merge batch · Batch checks / Merge batch · Watch for a stop",
      conclusion: "cancelled",
    },
  ];
  const skippedJobs: Job[] = [{ name: "Merge batch · Batch checks", conclusion: "skipped" }];
  // A run cancelled before its called workflow's jobs were listed.
  const wrapperOnlyJobs: Job[] = [{ name: "Merge batch · Batch checks", conclusion: "cancelled" }];
  /** The step's line when it read the runs, which no failed read writes. */
  const read = (named: number, started: number) =>
    new RegExp(
      `Read \\d+ batch workflow runs since [\\d-]+: ${named} from a batch branch named a commit of this branch, and ${started} of those started`,
    );
  const batchRun = (
    sha: string,
    { branch = "infinitary-batch/94722bef", from = repository, jobs = ranJobs } = {},
  ) => ({
    run: {
      id: nextRunId(),
      head_sha: sha,
      head_branch: branch,
      head_repository: { full_name: from },
    },
    jobs,
  });

  // A daily velocity review's fix, the captain's pick "Fetch only main, batch
  // branches, stable tags and the pushed commit in branch-check and docs site
  // jobs, instead of all 969 branches": a pushed branch's checkout holds its
  // own and main's whole history, each batch branch and every release tag,
  // stable and alpha (scripts/release-notes.ts reads both), and leaves out
  // the other task branches and the phone's tags, which no step reads.
  it("checks out a pushed branch with main, the batch branches and the release tags alone", () => {
    const { git, commit, checkout, checkedGit } = scratch();
    const first = commit("main.txt");
    git("tag", "v0.8.13", first);
    git("tag", "v0.8.14-alpha.113", first);
    git("tag", "phone-v0.26.0", first);
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const held = commit("change-1.txt");
    git("checkout", "-q", "main");
    git("checkout", "-q", "-b", "inf/someone-else");
    commit("other.txt");
    git("checkout", "-q", "main");
    const later = commit("main-later.txt");
    git("checkout", "-q", "-b", "inf/this-change", first);
    const head = commit("change.txt");
    const checked = checkout("push");
    expect(checkedGit("for-each-ref", "--format=%(refname) %(objectname)").split("\n")).toEqual([
      `refs/heads/inf/this-change ${head}`,
      `refs/remotes/origin/infinitary-batch/7 ${held}`,
      `refs/remotes/origin/main ${later}`,
      `refs/tags/v0.8.13 ${first}`,
      `refs/tags/v0.8.14-alpha.113 ${first}`,
    ]);
    expect(checkedGit("rev-parse", "--is-shallow-repository")).toBe("false");
    expect(checkedGit("rev-list", "HEAD").split("\n")).toEqual([head, first]);
    expect(checkedGit("status", "--porcelain")).toBe("");
    expect(readFileSync(join(checked, "change.txt"), "utf8")).toBe("change.txt\n");
    // The token went with the fetch alone, so no later step finds it saved.
    expect(checkedGit("config", "--list", "--local")).not.toContain("extraheader");
  });

  it("starts a held batch's repair at the batch's version, and keeps it there on a later push", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/7");
    commit("change-1.txt");
    const held = commit("change-2.txt");
    git("checkout", "-q", "main");
    commit("main-later.txt");
    git("checkout", "-q", "-b", "inf/repair-held", held);
    commit("repair.txt");
    const repair = { env: `CHANGE_BASE=${held}`, output: `batch=${held}` };
    expect(await changeBase()).toMatchObject(repair);
    commit("repair-again.txt");
    expect(await changeBase()).toMatchObject(repair);
  });

  it("starts at the newest batch version the branch is built on", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/older");
    commit("change-1.txt");
    git("checkout", "-q", "-b", "infinitary-batch/newer");
    const newer = commit("change-2.txt");
    git("checkout", "-q", "-b", "inf/repair-newer");
    commit("repair.txt");
    expect(await changeBase()).toMatchObject({
      env: `CHANGE_BASE=${newer}`,
      output: `batch=${newer}`,
    });
  });

  it("starts an ordinary branch where it left main, beside a batch it is not built on", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const version = commit("change-1.txt");
    git("checkout", "-q", "main");
    git("checkout", "-q", "-b", "inf/ordinary");
    commit("ordinary.txt");
    git("checkout", "-q", "main");
    commit("main-later.txt");
    git("checkout", "-q", "inf/ordinary");
    // The batch's runs name its version, which the branch does not hold.
    const api = await standIn({ runs: [batchRun(version)] });
    // It names no batch version, so its check runs every step.
    expect(await changeBase(api)).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
    // GitHub was asked once, with this run's token, for the batch workflow's
    // pull request runs since the day before the branch left main.
    expect(api.asked).toHaveLength(1);
    const asked = new URL(api.asked[0]?.path ?? "", api.url);
    expect(asked.pathname).toBe(
      `/repos/${repository}/actions/workflows/batch-pull-request.yml/runs`,
    );
    expect(asked.searchParams.get("event")).toBe("pull_request");
    const day = git("show", "-s", "--format=%cs", left);
    const dayBefore = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(asked.searchParams.get("created")).toBe(`>=${dayBefore}`);
    expect(api.asked[0]?.authorization).toBe("Bearer token-of-this-run");
  });

  // INF-7820's audit, addition 5, the captain's pick: "Recognize a branch
  // built on an earlier version of a batch, so it is not blamed for its
  // batch-mates' changes." Six branch checks on five branches failed on their
  // batch-mates' changes after the batch they were built on moved on.
  it("starts at an earlier batch version after the batch is combined again onto a newer main", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/94722bef");
    commit("change-1.txt");
    const earlier = commit("change-2.txt");
    git("checkout", "-q", "-b", "inf/repair-earlier");
    commit("repair.txt");
    // The app combines the batch again on main's newer version: the same
    // changes under new commits, and the earlier version is no branch's.
    git("checkout", "-q", "main");
    const later = commit("main-later.txt");
    git("checkout", "-q", "-B", "infinitary-batch/94722bef", later);
    commit("change-1.txt");
    const current = commit("change-2.txt");
    git("checkout", "-q", "inf/repair-earlier");
    const api = await standIn({ runs: [batchRun(current), batchRun(earlier)] });
    expect(await changeBase(api)).toMatchObject({
      env: `CHANGE_BASE=${earlier}`,
      output: `batch=${earlier}`,
    });
  });

  it("starts at an earlier batch version after the batch merged with new hashes", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/94722bef");
    const change = commit("change-1.txt");
    git("push", "-q", "origin", "infinitary-batch/94722bef");
    git("checkout", "-q", "-b", "inf/repair-merged");
    commit("repair.txt");
    // A rebase merge writes the change again on main, and the app deletes
    // the batch branch.
    git("checkout", "-q", "main");
    commit("main-later.txt");
    git("cherry-pick", change);
    git("branch", "-q", "-D", "infinitary-batch/94722bef");
    git("push", "-q", "origin", "--delete", "infinitary-batch/94722bef");
    git("checkout", "-q", "inf/repair-merged");
    const api = await standIn({ runs: [batchRun(change)] });
    expect(await changeBase(api)).toMatchObject({
      env: `CHANGE_BASE=${change}`,
      output: `batch=${change}`,
    });
  });

  it("starts at the version under a batch's regenerated commit", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/94722bef");
    const earlier = commit("change-1.txt");
    git("checkout", "-q", "-b", "inf/repair-regenerated");
    commit("repair.txt");
    // The batch's checks push the regenerated files on top with the run's
    // own token, which starts no run of its own.
    git("checkout", "-q", "infinitary-batch/94722bef");
    commit("regenerated.txt");
    git("checkout", "-q", "inf/repair-regenerated");
    const api = await standIn({ runs: [batchRun(earlier)] });
    expect(await changeBase(api)).toMatchObject({
      env: `CHANGE_BASE=${earlier}`,
      output: `batch=${earlier}`,
    });
  });

  it("counts only runs from this repository's own batch branches", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "inf/built-on-others");
    const fork = commit("fork-version.txt");
    const task = commit("task-version.txt");
    commit("own.txt");
    // A fork's branch may take the batch prefix, and a task branch's pull
    // request runs the same workflow; neither is a batch version.
    const api = await standIn({
      runs: [
        batchRun(fork, { from: "contributor/infinitary-apps" }),
        batchRun(task, { branch: "inf/copy-on-select-setting-10dc" }),
      ],
    });
    expect(await changeBase(api)).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
  });

  it("counts no run whose batch job did not start", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "inf/built-on-a-refused-run");
    const refused = commit("refused-version.txt");
    commit("own.txt");
    // A branch of this repository under the batch prefix whose pull request
    // targets another branch starts the workflow, and its batch job skips.
    const api = await standIn({ runs: [batchRun(refused, { jobs: skippedJobs })] });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
    // The runs and the run's jobs were read, so the refusal is no failed read.
    expect(result.log).toMatch(read(1, 0));
    expect(api.asked.some(({ path }) => path.includes("/jobs?"))).toBe(true);
  });

  it("counts no run cancelled before its batch workflow's jobs were listed", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "inf/built-on-a-wrapper-run");
    const wrapper = commit("wrapper-version.txt");
    commit("own.txt");
    const api = await standIn({ runs: [batchRun(wrapper, { jobs: wrapperOnlyJobs })] });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
    expect(result.log).toMatch(read(1, 0));
  });

  it("counts no earlier batch version merged in from the side", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/94722bef");
    const earlier = commit("change-1.txt");
    git("checkout", "-q", "-B", "infinitary-batch/94722bef", left);
    commit("change-1-again.txt");
    git("checkout", "-q", "-b", "inf/merged-a-batch", left);
    commit("own.txt");
    // The branch is built on main and merges the earlier version in, so the
    // version is its second parent's, never the branch's own line.
    git("merge", "-q", "--no-ff", "-m", "merge", earlier);
    const api = await standIn({ runs: [batchRun(earlier)] });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
    // The runs were read; the version is simply not on the branch's own line.
    expect(result.log).toMatch(read(0, 0));
  });

  // INF-8389: a change told to rebuild on a practice version was measured
  // from main, so its branch check failed the size headroom on a file only
  // the changes it carried grew, and listed every one of their release notes.
  it("starts a branch rebuilt on a practice version at that version, and keeps it there on a later push", async () => {
    const repo = scratch();
    const { git, commit, changeBase } = repo;
    const left = commit("main.txt");
    const practice = practiceOn(repo, left, ["change-ahead-1.txt", "change-ahead-2.txt"]);
    git("checkout", "-q", "main");
    commit("main-later.txt");
    git("checkout", "-q", "-b", "inf/rebuilt-on-practice", practice);
    commit("own.txt");
    const rebuilt = { env: `CHANGE_BASE=${practice}`, output: `batch=${practice}` };
    const result = await changeBase();
    expect(result).toMatchObject(rebuilt);
    expect(result.log).toContain(
      `::notice title=Checked in the batch::This branch is built on the practice version ${practice}, which carries the changes ahead of it in line`,
    );
    // INF-21759: the notice names what this run does on the version, and a
    // request for the branch check runs the typecheck a push leaves out.
    expect(result.log).not.toContain("typecheck");
    const requested = await changeBase(undefined, "workflow_dispatch");
    expect(requested).toMatchObject(rebuilt);
    expect(requested.log).toContain("runs only the release notes check, the typecheck, pnpm check");
    commit("own-again.txt");
    expect(await changeBase()).toMatchObject(rebuilt);
  });

  it("starts a branch rebuilt on a practice version over an open batch at the practice version", async () => {
    const repo = scratch();
    const { git, commit, changeBase } = repo;
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/f6cd5837");
    const batch = commit("change-in-batch.txt");
    const practice = practiceOn(repo, batch, ["change-ahead.txt"]);
    git("checkout", "-q", "-b", "inf/rebuilt-over-batch", practice);
    commit("own.txt");
    expect(await changeBase()).toMatchObject({
      env: `CHANGE_BASE=${practice}`,
      output: `batch=${practice}`,
    });
  });

  // A pipe holds 64 KiB, and a list longer than that leaves its writer still
  // writing when a search that stops at its first match has ended, which a
  // pipefail shell reads as no match.
  const pipeHolds = 64 * 1024;

  it("names a practice version first in a long list of practice versions as the branch's base", async () => {
    const repo = scratch();
    const { git, commit, changeBase, dir } = repo;
    const left = commit("main.txt");
    const practice = practiceOn(repo, left, ["change-ahead.txt"]);
    const refs = Array.from(
      { length: Math.ceil((3 * pipeHolds) / practice.length) },
      (_, at) => `create refs/infinitary/practice/${String(at).padStart(8, "0")} ${practice}\n`,
    ).join("");
    execFileSync("git", ["update-ref", "--stdin"], { cwd: join(dir, "origin.git"), input: refs });
    git("checkout", "-q", "-b", "inf/rebuilt-on-practice", practice);
    commit("own.txt");
    const result = await changeBase();
    expect(result).toMatchObject({ env: `CHANGE_BASE=${practice}`, output: `batch=${practice}` });
    expect(result.log).toContain(
      `This branch is built on the practice version ${practice}, which carries the changes ahead of it in line`,
    );
  });

  it("starts a branch where it left main beside a practice version told to another change", async () => {
    const repo = scratch();
    const { git, commit, changeBase } = repo;
    const left = commit("main.txt");
    practiceOn(repo, left, ["change-ahead.txt"]);
    git("checkout", "-q", "-b", "inf/ordinary", left);
    commit("own.txt");
    expect(await changeBase()).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
  });

  // The weekly CI audit's approved base-downloads option: a ref advertised by
  // the remote is not evidence of ancestry, and asking Git must stay local.
  it("checks advertised practice versions locally in a blobless checkout", async () => {
    const repo = scratch();
    const { git, commit, changeBase, dir } = repo;
    const left = commit("docs/testing.md", "where the branch left main\n");
    const first = practiceOn(repo, left, ["docs/checks.md"]);
    const second = practiceOn(repo, left, ["docs/release.md"], "refs/infinitary/practice/other");
    for (const setting of ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"])
      git("--git-dir", join(dir, "origin.git"), "config", setting, "true");
    const host = await startGitHttpHost(() => true);
    onTestFinished(() => host.close());
    host.setRoot(dir);
    const api = await standIn({ runs: [] });

    const cases = [
      { branch: "ordinary", parent: left, output: "" },
      { branch: "first-rebuild", parent: first, output: `batch=${first}` },
      { branch: "second-rebuild", parent: second, output: `batch=${second}` },
    ];
    for (const { branch, parent, output } of cases) {
      git("checkout", "-q", "-b", `inf/${branch}`, parent);
      commit("docs/branch-check.md");
      const before = host.seen.length;
      const result = await changeBase(api, "push", "20", {
        origin: `${host.origin}/origin.git`,
        serverUrl: host.origin,
      });
      expect(result, branch).toMatchObject({ env: `CHANGE_BASE=${parent}`, output });
      const wanted = host.seen
        .slice(before)
        .flatMap(({ body }) =>
          Array.from(body.toString().matchAll(/want ([0-9a-f]+)/g), ([, sha]) => sha),
        );
      expect(wanted, branch).toEqual([]);
    }
  });

  // INF-11264, the captain's "why this merge card showed up before checks
  // passed? bug?": a new change started on a held batch's approved fix sat on
  // the practice version under that fix, so its check skipped every step and
  // its merge card went up with no check of its own. Only a fix or a told
  // rebuild, which add their own commits alone, leave their steps to the batch.
  it("runs every step on a new change started on a held batch's fix, measured from the batch's version", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const held = commit("change-1.txt");
    git("checkout", "-q", "-b", "inf/repair-held");
    const fix = commit("repair.txt");
    git("checkout", "-q", "-b", "inf/started-on-the-fix");
    commit("own.txt");
    const api = await standIn({
      runs: [],
      pushes: [pushRun(fix, "inf/repair-held")],
    });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${held}`, output: "" });
    expect(result.log).toContain(
      `::notice title=Checked on its own::This branch is built on the batch version ${held}, and carries commit ${fix}, which branch inf/repair-held pushed`,
    );
    // The fix's own branch, whose runs name only its own commits, still skips.
    git("checkout", "-q", "inf/repair-held");
    expect(await changeBase(api)).toMatchObject({
      env: `CHANGE_BASE=${held}`,
      output: `batch=${held}`,
    });
  });

  it("runs every step on a new change started on a fix over a held batch's practice version", async () => {
    const repo = scratch();
    const { git, commit, changeBase } = repo;
    const left = commit("main.txt");
    const practice = practiceOn(repo, left, ["held-change-1.txt", "held-change-2.txt"]);
    git("checkout", "-q", "-b", "inf/repair-held", practice);
    const fix = commit("repair.txt");
    git("checkout", "-q", "-b", "inf/started-on-the-fix");
    commit("own.txt");
    const api = await standIn({ runs: [], pushes: [pushRun(fix, "inf/repair-held")] });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${practice}`, output: "" });
    expect(result.log).toContain(
      "::notice title=Checked on its own::This branch is built on the practice version",
    );
  });

  it("keeps a fix in the batch when its own earlier pushes and main's runs name its commits", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const held = commit("change-1.txt");
    git("checkout", "-q", "-b", "inf/repair-held");
    const first = commit("repair.txt");
    const second = commit("repair-again.txt");
    const api = await standIn({
      runs: [],
      pushes: [pushRun(first, "inf/repair-held"), pushRun(second, "main")],
    });
    expect(await changeBase(api)).toMatchObject({
      env: `CHANGE_BASE=${held}`,
      output: `batch=${held}`,
    });
    // Each commit the fix adds was asked about, with the run's token.
    const asked = api.asked.filter(({ path }) => path.includes("/actions/workflows/ci.yml/runs?"));
    expect(
      asked.map(({ path }) => new URL(path, api.url).searchParams.get("head_sha")).sort(),
    ).toEqual([first, second].sort());
    expect(asked[0]?.authorization).toBe("Bearer token-of-this-run");
  });

  it("names the first of many commits other branches pushed, however long their names", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const held = commit("change-1.txt");
    git("checkout", "-q", "-b", "inf/started-on-others");
    const theirs = ["theirs-1.txt", "theirs-2.txt", "theirs-3.txt", "theirs-4.txt"].map((file) =>
      commit(file),
    );
    // The answer lists every commit with the branch that pushed it, four pipes long.
    const branch = (at: number) => `inf/${String(at).repeat(pipeHolds)}`;
    const api = await standIn({
      runs: [],
      pushes: theirs.map((sha, at) => pushRun(sha, branch(at))),
    });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${held}`, output: "" });
    expect(result.log).toContain(
      `::notice title=Checked on its own::This branch is built on the batch version ${held}, and carries commit ${theirs[3]}, which branch ${branch(3)} pushed`,
    );
  });

  it("runs every step on a branch over a batch version when GitHub's runs cannot be read", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const held = commit("change-1.txt");
    git("checkout", "-q", "-b", "inf/repair-unread");
    commit("repair.txt");
    const result = await changeBase(await standIn({ status: 403 }));
    expect(result).toMatchObject({ env: `CHANGE_BASE=${held}`, output: "" });
    expect(result.log).toContain("::warning title=Branch runs unread::");
  });

  /**
   * INF-17455: "A change stacked on another change's approved version is
   * measured for file growth from that version, so only its own lines count,
   * and a base change that passes the size check does not fail the change
   * above it." The code checks' own base step, headroom step and job names are
   * read from ci.yml, so the reader of GitHub's record cannot drift from them.
   */
  describe("the size headroom's base", () => {
    const codeChecks = loadCi().jobs["code-checks"]?.steps ?? [];
    const headroom = codeChecks.find((candidate) => candidate.run?.includes("--headroom"));
    const baseStep = codeChecks.find(
      (candidate) => candidate.uses === "./.github/actions/change-base",
    );
    const sizeHeadroom = String(baseStep?.with?.["size-headroom"]);
    const other = "inf/split-shared-files";

    /** A ci.yml run of the code checks at `sha`, as GitHub lists it: the job's end and its size headroom's. */
    const checked = (
      sha: string,
      job: string | null,
      size: string | null,
      { branch = other, event = "push" as "push" | "workflow_dispatch", from = repository } = {},
    ): Push => ({
      id: nextRunId(),
      head_sha: sha,
      head_branch: branch,
      head_repository: { full_name: from },
      event,
      jobs: [
        {
          name: codeChecksName(event),
          conclusion: job,
          steps: [
            { name: "Find the change's base", conclusion: "success" },
            { name: headroom?.name ?? "", conclusion: size },
          ],
        },
      ],
    });

    const migrations = "src/core/storage/migrations.ts";
    const lines = (count: number) => "// a migration\n".repeat(count);

    /** Runs ci.yml's size headroom step in the checkout, with what the base step handed it: what it refused. */
    async function refusals({ dir, env }: ReturnType<typeof scratch>, handed: string) {
      const bases = Object.fromEntries(handed.split("\n").map((line) => line.split("=")));
      return promisify(execFile)(
        "bash",
        ["--noprofile", "--norc", "-eo", "pipefail", "-c", headroom?.run ?? "false"],
        { cwd: join(dir, "checked"), env: { ...env, ...bases } },
      ).then(
        () => "",
        ({ stdout, stderr }: { stdout: string; stderr: string }) => stdout + stderr,
      );
    }

    /**
     * INF-17330 as GitHub ran it (runs 51570692524 and 51573674200): a file
     * at the 1,800-line warning line in a batch's version, a change over that
     * version whose own check skipped the headroom and passed, two lines
     * longer, and a new change started on it.
     */
    function stacked() {
      const repo = scratch();
      const { git, commit } = repo;
      for (const script of ["file-sizes.ts", "github-errors.ts"]) {
        mkdirSync(join(repo.dir, "work/scripts"), { recursive: true });
        copyFileSync(join(root, "scripts", script), join(repo.dir, "work/scripts", script));
      }
      commit("package.json", '{ "type": "module" }\n');
      git("checkout", "-q", "-b", "infinitary-batch/7");
      const batch = commit(migrations, lines(1800));
      git("checkout", "-q", "-b", other);
      const below = commit(migrations, lines(1802));
      git("checkout", "-q", "-b", "inf/docs-facts");
      commit("docs/helper/own.md");
      return { ...repo, repo, batch, below };
    }

    it("counts only a stacked change's own lines, not those of the change below that passed its check", async () => {
      const { repo, batch, below, commit, changeBase } = stacked();
      const api = await standIn({ runs: [], pushes: [checked(below, "success", "skipped")] });
      const result = await changeBase(api, "push", "20", { sizeHeadroom });
      expect(result).toMatchObject({
        env: `CHANGE_BASE=${batch}\nSIZE_BASE=${below}`,
        output: "",
      });
      expect(result.log).toContain(
        `::notice title=Size measured from the change below::The size headroom starts at commit ${below}, which branch ${other} pushed`,
      );
      expect(await refusals(repo, result.env)).toBe("");
      // A line of its own past the warning line is still refused.
      commit(migrations, lines(1803));
      const grown = await changeBase(api, "push", "20", { sizeHeadroom });
      expect(await refusals(repo, grown.env)).toContain(
        `${migrations}: 1802 lines at the change's base, 1803 now`,
      );
    });

    it("counts every line since the change's base when GitHub's runs cannot be read", async () => {
      const { batch, changeBase } = stacked();
      const result = await changeBase(await standIn({ status: 403 }), "push", "20", {
        sizeHeadroom,
      });
      expect(result.env).toBe(`CHANGE_BASE=${batch}\nSIZE_BASE=${batch}`);
    });

    /**
     * INF-19372: "pnpm check in the branch check no longer fails because GitHub refuses an unsigned download of an
     * older file at the change's base." Run 52005653565 lost four steps to it, reading the batch's version and where
     * the branch left main. The checkout's own fetch leaves the older files behind, the host serves only the run's
     * token, and once the step ends the origin is gone, so a file still missing cannot be read.
     */
    it("leaves later steps no older file to download, at any commit they compare with", async () => {
      const { git, commit, changeBase, checkedGit, dir } = scratch();
      const page = "docs/testing.md";
      const left = commit(page, "as main had it\n");
      git("checkout", "-q", "-b", "infinitary-batch/7");
      const batch = commit(page, "as the batch has it\n");
      git("checkout", "-q", "-b", other);
      const below = commit(page, "as the change below has it\n");
      git("checkout", "-q", "-b", "inf/docs-facts");
      commit(page, "as this branch has it\n");
      git("checkout", "-q", "main");
      commit("docs/newer.md", "as main has it now\n");
      git("checkout", "-q", "inf/docs-facts");
      // GitHub leaves file contents out of a fetch that asks, and serves one by its id.
      for (const setting of ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"])
        git("--git-dir", join(dir, "origin.git"), "config", setting, "true");
      const host = await startGitHttpHost((authorization) => authorization === `basic ${signIn}`);
      onTestFinished(() => host.close());
      host.setRoot(dir);
      const github = { origin: `${host.origin}/origin.git`, serverUrl: host.origin };
      const readable = (version: string, file: string) => {
        checkedGit("remote", "set-url", "origin", join(dir, "gone.git"));
        return checkedGit("show", `${version}:${file}`);
      };

      const api = await standIn({ runs: [], pushes: [checked(below, "success", "skipped")] });
      const mainFiles = String(baseStep?.with?.["main-files"]);
      await changeBase(api, "push", "20", { ...github, sizeHeadroom, mainFiles });
      expect(readable(batch, page)).toBe("as the batch has it");
      expect(readable(below, page)).toBe("as the change below has it");
      expect(readable(left, page)).toBe("as main had it");
      expect(readable("origin/main", "docs/newer.md")).toBe("as main has it now");

      // The other jobs read the change's base and, for a failed test step's generators (INF-16989's follow-up), where
      // the branch left main, by the ref that outlives main's.
      await changeBase(api, "push", "20", github);
      expect(readable(batch, page)).toBe("as the batch has it");
      expect(readable(LEFT_MAIN_REF, page)).toBe("as main had it");
    });

    // A pull request's commits may come from a fork, which could carry another branch's version,
    // so its merge commit's second parent is never read.
    it("measures a pull request from its base and asks GitHub nothing", async () => {
      const { git, commit, changeBase } = scratch();
      const main = commit("main.txt");
      git("checkout", "-q", "-b", "inf/proposed");
      const below = commit("below.txt");
      commit("own.txt");
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "-m", "merge", "inf/proposed");
      const api = await standIn({ runs: [], pushes: [checked(below, "success", "success")] });
      const { env } = await changeBase(api, "pull_request", "20", { sizeHeadroom });
      expect(env).toBe(`CHANGE_BASE=${main}\nSIZE_BASE=${main}`);
      expect(api.asked).toEqual([]);
    });

    // Measured from a version under the merge, main's newer lines would count as the branch's own.
    it("starts at main's newer commit when the branch merged main in above the change below", async () => {
      const { git, commit, changeBase } = scratch();
      commit("main.txt");
      git("checkout", "-q", "-b", other);
      const below = commit("below.txt");
      git("checkout", "-q", "main");
      const later = commit("main-later.txt");
      git("checkout", "-q", "-b", "inf/started-on-it", below);
      git("merge", "-q", "--no-ff", "-m", "merge", "main");
      commit("own.txt");
      const api = await standIn({ runs: [], pushes: [checked(below, "success", "success")] });
      const { env } = await changeBase(api, "push", "20", { sizeHeadroom });
      expect(env).toBe(`CHANGE_BASE=${later}\nSIZE_BASE=${later}`);
    });

    /**
     * The rule, over every stack of one or two versions under a branch's
     * newest, each in every state GitHub's record can hold it in: the headroom
     * starts at the nearest one that another task branch pushed and whose own
     * check let its size through, and at the change's base when none is.
     */
    it("starts at the nearest version below whose own check let its size through, for every pair of states", async () => {
      const states: { [state: string]: { counts: boolean; run?: (sha: string) => Push } } = {
        "never pushed": { counts: false },
        passed: { counts: true, run: (sha) => checked(sha, "success", "success") },
        "size passed, another step failed": {
          counts: true,
          run: (sha) => checked(sha, "failure", "success"),
        },
        "size left to the batch": {
          counts: true,
          run: (sha) => checked(sha, "success", "skipped"),
        },
        "size refused": { counts: false, run: (sha) => checked(sha, "failure", "failure") },
        "stopped before its size was read": {
          counts: false,
          run: (sha) => checked(sha, "failure", "skipped"),
        },
        "still running": { counts: false, run: (sha) => checked(sha, null, null) },
        "requested by hand, with no branch check": {
          counts: false,
          run: (sha) => checked(sha, "success", "skipped", { event: "workflow_dispatch" }),
        },
        "passed on this very branch": {
          counts: false,
          run: (sha) => checked(sha, "success", "success", { branch: "inf/this-change" }),
        },
        "passed on a batch's branch": {
          counts: false,
          run: (sha) => checked(sha, "success", "success", { branch: "infinitary-batch/7" }),
        },
        "passed in a fork": {
          counts: false,
          run: (sha) => checked(sha, "success", "success", { from: "contributor/infinitary-apps" }),
        },
      };
      const names = Object.keys(states);
      const stacks = [
        ...names.map((name) => [name]),
        ...names.flatMap((nearer) => names.map((further) => [nearer, further])),
      ].map((stack, at) => ({
        stack,
        shas: stack.map((_, depth) => `${at}${depth}`.padStart(40, "0")),
      }));
      const api = await standIn({
        runs: [],
        pushes: stacks.flatMap(({ stack, shas }) =>
          stack.flatMap((name, depth) => states[name]?.run?.(shas[depth] ?? "") ?? []),
        ),
      });
      const answers = await everyAnswer(
        api,
        "--size-passed",
        stacks.map(({ shas }) => shas),
      );
      const wrong = stacks.flatMap(({ stack, shas }, at) => {
        const expected = shas[stack.findIndex((name) => states[name]?.counts)] ?? "";
        const found = answers[at]?.split(" ")[0];
        return found === expected ? [] : [`${stack.join(" over ")}: ${found || "none"}`];
      });
      expect(stacks).toHaveLength(132);
      expect(wrong).toEqual([]);
    });
  });

  // Fix 7 of a daily velocity review, the captain's "Give the practice-version
  // list the token and three tries": one refused unsigned list made a branch
  // on a practice version test every change it carried, 11.7 minutes.
  it("lists the practice versions with the run's token, trying again after a refused list", async () => {
    const repo = scratch();
    const { git, commit, changeBase, gitStandIn } = repo;
    const left = commit("main.txt");
    const practice = practiceOn(repo, left, ["change-ahead.txt"]);
    git("checkout", "-q", "-b", "inf/listed-on-a-third-try", practice);
    commit("own.txt");
    const github = await gitStandIn({ refuseFirst: 2 });
    const result = await changeBase(undefined, "push", "20", {
      origin: github.origin,
      serverUrl: github.url,
    });
    expect(result).toMatchObject({ env: `CHANGE_BASE=${practice}`, output: `batch=${practice}` });
    expect(github.asked).toEqual([`basic ${signIn}`, `basic ${signIn}`, `basic ${signIn}`]);
  });

  // The captain's trade for that fix: "a list still refused after three tries
  // fails the job for a rerun instead of testing everything".
  it("fails the step for a rerun when the practice versions cannot be listed after three tries", async () => {
    const repo = scratch();
    const { git, commit, changeBase, gitStandIn } = repo;
    const left = commit("main.txt");
    const practice = practiceOn(repo, left, ["change-ahead.txt"]);
    git("checkout", "-q", "-b", "inf/unlisted", practice);
    commit("own.txt");
    const github = await gitStandIn({ refuseFirst: 3 });
    const failed = await changeBase(undefined, "push", "20", {
      origin: github.origin,
      serverUrl: github.url,
    }).catch((error: { code: number; stdout: string; stderr: string }) => error);
    expect(failed).toMatchObject({ code: 1 });
    expect((failed as { stdout: string }).stdout).toContain(
      "::error title=Practice versions unread::",
    );
    expect(github.asked).toHaveLength(3);
  });

  // Fix 7 of a daily velocity review, the captain's "let phone requests read
  // practice versions, and fetch only main, batches and practice versions
  // there": phone.yml's request checkout fetched every branch and no practice
  // ref, so a request on a practice version counted every change it carried.
  it("checks out a phone request with main, the batches and the practice versions, and reads it from its practice version", () => {
    const repo = scratch();
    const { git, commit, checkedGit } = repo;
    const left = commit("main.txt");
    git("tag", "phone-v0.26.0", left);
    git("checkout", "-q", "-b", "infinitary-batch/7");
    const held = commit("change-1.txt");
    git("checkout", "-q", "-b", "inf/someone-else", left);
    const stacked = commit("other.txt");
    const practice = practiceOn(repo, left, ["change-ahead.txt"]);
    git("checkout", "-q", "main");
    const later = commit("main-later.txt");
    git("checkout", "-q", "-b", "inf/on-practice", practice);
    const head = commit("own.txt");
    git("push", "-q", "--force", "--all", "origin");
    git("push", "-q", "--force", "--tags", "origin");
    const requestCheckout = (base: string) => phoneCheckout(repo, head, "inf/on-practice", base);
    requestCheckout("");
    expect(checkedGit("for-each-ref", "--format=%(refname) %(objectname)").split("\n")).toEqual([
      `refs/heads/inf/on-practice ${head}`,
      `refs/infinitary/practice/725b77f7 ${practice}`,
      `refs/remotes/origin/infinitary-batch/7 ${held}`,
      `refs/remotes/origin/main ${later}`,
    ]);
    expect(checkedGit("status", "--porcelain")).toBe("");
    expect(checkedGit("config", "--list", "--local")).not.toContain("extraheader");
    const checkedRead = (args: string[]) => checkedGit(...args);
    expect(batchBase("origin/main", head, checkedRead)).toEqual({
      base: practice,
      batch: practice,
    });
    // A stacked branch's base, named by its branch, is fetched beside them.
    requestCheckout("inf/someone-else");
    expect(checkedGit("rev-parse", "origin/inf/someone-else")).toBe(stacked);
  });

  it("never asks a pull request for practice versions, whose commits a fork may carry", async () => {
    const repo = scratch();
    const { git, commit, changeBase } = repo;
    const left = commit("main.txt");
    const practice = practiceOn(repo, left, ["change-ahead.txt"]);
    git("checkout", "-q", "-b", "inf/pull-request", practice);
    commit("own.txt");
    // A pull request's merge commit, whose first parent is its base.
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "inf/pull-request");
    expect(await changeBase(undefined, "pull_request")).toMatchObject({
      env: `CHANGE_BASE=${left}`,
      output: "",
    });
  });

  it("never asks a pull request's runs, whose commits a fork may carry", async () => {
    const { git, commit, changeBase } = scratch();
    commit("main.txt");
    git("checkout", "-q", "-b", "inf/pull-request");
    const version = commit("change-1.txt");
    commit("own.txt");
    // A pull request's merge commit, whose first parent is its base.
    git("checkout", "-q", "main");
    commit("main-later.txt");
    const base = git("rev-parse", "HEAD");
    git("merge", "-q", "--no-ff", "-m", "merge", "inf/pull-request");
    const api = await standIn({ runs: [batchRun(version)] });
    expect(await changeBase(api, "pull_request")).toMatchObject({
      env: `CHANGE_BASE=${base}`,
      output: "",
    });
    expect(api.asked).toEqual([]);
  });

  it("runs every step when GitHub's runs cannot be read", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "inf/unread");
    commit("own.txt");
    const api = await standIn({ status: 403 });
    const result = await changeBase(api);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
    expect(result.log).toContain("::warning title=Batch versions unread::");
  });

  // INF-7820's addition 5 adds no time, and every job of the check waits on
  // this step, so a read still arriving at the deadline is abandoned.
  it("runs every step when GitHub's answer outlasts the deadline", async () => {
    const { git, commit, changeBase } = scratch();
    const left = commit("main.txt");
    git("checkout", "-q", "-b", "inf/slow");
    commit("own.txt");
    const api = await standIn({ slow: true });
    const started = Date.now();
    const result = await changeBase(api, "push", "1");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toMatchObject({ env: `CHANGE_BASE=${left}`, output: "" });
    expect(result.log).toContain(
      "::warning title=Batch versions unread::Could not read the batch runs (no answer within 1 seconds)",
    );
  });
});
