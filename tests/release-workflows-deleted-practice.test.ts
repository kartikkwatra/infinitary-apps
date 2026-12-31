import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  codeChecksName,
  everyAnswer,
  nextRunId,
  type Push,
  phoneCheckout,
  phoneRequest,
  practiceOn,
  pushRun,
  repository,
  scratch,
  standIn,
} from "./helpers/pushedBranch";
import { root } from "./helpers/releaseWorkflows";

// The branch check's base step, and the phone request's chooser, finding a practice version the app has deleted from what
// GitHub's record kept of the checks beneath the change (docs/testing/deleted-practice-versions.md).
vi.setConfig({ testTimeout: 10_000 });

describe("the change's base (ci.yml)", () => {
  /**
   * The ask: "a branch started on another change that was built on a practice
   * version is measured from that version even after the app deletes the
   * practice ref, so its branch check judges only its own changes." In run
   * 51884042980 the fourth change above such a rebuild was measured from main:
   * it failed on two pages another change wrote and started 20 journey parts.
   */
  describe("a practice version whose ref the app has deleted", () => {
    const rebuilt = "inf/rebuilt-on-practice";

    /** The code checks a push of `branch` at `sha` ran, with the notices its base step wrote to `log`. */
    const checkedWith = (sha: string, branch: string, log: string): Push => ({
      ...pushRun(sha, branch),
      event: "push",
      jobs: [
        {
          id: nextRunId(),
          name: codeChecksName("push"),
          conclusion: "success",
          notes: [...log.matchAll(/^::notice title=(.*?)::(.*)$/gm)].map(
            ([, title = "", message = ""]) => ({ title, message }),
          ),
        },
      ],
    });

    /**
     * A change rebuilt on a practice version over an open batch, checked while
     * the version's ref stood, which the app has deleted since.
     */
    async function deletedPractice() {
      const repo = scratch();
      const { git, commit, changeBase } = repo;
      const left = commit("main.txt");
      git("checkout", "-q", "-b", "infinitary-batch/f6cd5837");
      const batch = commit("change-in-batch.txt", undefined, "UTC0");
      const practice = practiceOn(repo, batch, ["change-ahead-1.txt", "change-ahead-2.txt"]);
      git("checkout", "-q", "-b", rebuilt, practice);
      const rebuild = commit("rebuilt.txt");
      const { log } = await changeBase();
      git("push", "-q", "origin", "--delete", "refs/infinitary/practice/725b77f7");
      return { ...repo, left, batch, practice, rebuild, push: checkedWith(rebuild, rebuilt, log) };
    }

    it("is still where a change started on the rebuild is measured from, and one started on that change", async () => {
      const { git, commit, changeBase, practice, rebuild, push } = await deletedPractice();
      git("checkout", "-q", "-b", "inf/started-on-the-rebuild");
      commit("own-1.txt");
      const started = commit("own-2.txt");
      const result = await changeBase(await standIn({ runs: [], pushes: [push] }));
      expect(result).toMatchObject({ env: `CHANGE_BASE=${practice}`, output: "" });
      expect(result.log).toContain(
        `::notice title=Checked on its own::This branch is built on the practice version ${practice}, whose ref the app has deleted since, and carries commit ${rebuild}, which branch ${rebuilt} pushed`,
      );
      // That notice alone tells the next change up.
      git("checkout", "-q", "-b", "inf/started-on-that");
      commit("own-3.txt");
      const above = checkedWith(started, "inf/started-on-the-rebuild", result.log);
      expect(await changeBase(await standIn({ runs: [], pushes: [above] }))).toMatchObject({
        env: `CHANGE_BASE=${practice}`,
        output: "",
      });
    });

    it("is named by a rebuild's check that could not read whose commits it carried", async () => {
      const repo = scratch();
      const { git, commit, changeBase } = repo;
      const practice = practiceOn(repo, commit("main.txt"), ["change-ahead.txt"]);
      git("checkout", "-q", "-b", rebuilt, practice);
      const rebuild = commit("rebuilt.txt");
      const { log, output } = await changeBase(await standIn({ status: 403 }));
      expect(output).toBe("");
      git("push", "-q", "origin", "--delete", "refs/infinitary/practice/725b77f7");
      git("checkout", "-q", "-b", "inf/started-on-the-rebuild");
      commit("own.txt");
      const pushes = [checkedWith(rebuild, rebuilt, log)];
      expect(await changeBase(await standIn({ runs: [], pushes }))).toMatchObject({
        env: `CHANGE_BASE=${practice}`,
        output: "",
      });
    });

    // Measured from the version, main's newer lines would count as the branch's own.
    it("gives way to main's newer commit when the branch merged main in above it", async () => {
      const { git, commit, changeBase, push } = await deletedPractice();
      git("checkout", "-q", "main");
      const later = commit("main-later.txt");
      git("checkout", "-q", "-b", "inf/started-on-the-rebuild", rebuilt);
      git("merge", "-q", "--no-ff", "-m", "merge", "main");
      commit("own.txt");
      expect(await changeBase(await standIn({ runs: [], pushes: [push] }))).toMatchObject({
        env: `CHANGE_BASE=${later}`,
        output: "",
      });
    });

    it("leaves the change where it was, and says so, when GitHub's record cannot be read", async () => {
      const { git, commit, changeBase, batch } = await deletedPractice();
      git("checkout", "-q", "-b", "inf/started-on-the-rebuild");
      commit("own.txt");
      const result = await changeBase(await standIn({ status: 403 }));
      expect(result).toMatchObject({ env: `CHANGE_BASE=${batch}`, output: "" });
      expect(result.log).toMatch(
        /::warning title=Branch runs unread::.*built on no practice version whose ref is gone/,
      );
    });

    /**
     * INF-19357: the phone check picked its base from live refs and earlier
     * batch versions alone, so on version 460593c118 it compared 1,376 files,
     * 98 of them phone files, where the branch check compares 34. The chooser
     * runs the branch check's reader with the environment phone.yml gives its
     * step.
     */
    it("is where a phone request on a change started on the rebuild is measured from", async () => {
      const repo = await deletedPractice();
      const { git, commit, practice, batch, push } = repo;
      const branch = "inf/started-on-the-rebuild";
      git("checkout", "-q", "-b", branch);
      const head = commit("own.txt");
      git("push", "-q", "origin", branch);
      const api = await standIn({ runs: [], pushes: [push] });
      phoneCheckout(repo, head, branch);
      const given = phoneRequest.find((candidate) => candidate.id === "request-select")?.env ?? {};
      /**
       * The chooser's base for a request of `on` at `at` in the phone
       * checkout, without and with the reader, run with the environment
       * phone.yml gives its step. It runs in its own process, since the
       * reader holds the process it runs in until it ends, and the stand-in
       * answers from this one.
       */
      const chooserBase = async (at: string, on: string) => {
        const values: Record<string, string> = {
          "github.token": "token-of-this-run",
          "github.ref_name": on,
          "github.event.repository.default_branch": "main",
        };
        const stepEnv = Object.fromEntries(
          Object.entries(given).flatMap(([name, value]) => {
            const expression = /^\$\{\{ (.*) \}\}$/.exec(value)?.[1];
            return expression && expression in values ? [[name, values[expression]]] : [];
          }),
        );
        const chooser = [
          `import { execFileSync } from "node:child_process";`,
          `import { batchBase, recordedDeletedPractice } from ${JSON.stringify(join(root, "scripts/affected-phone.ts"))};`,
          `const git = (args) => execFileSync("git", args, { encoding: "utf8" });`,
          `const [head, root] = process.argv.slice(1);`,
          `const plain = batchBase("origin/main", head, git);`,
          `const found = batchBase("origin/main", head, git, undefined, [], recordedDeletedPractice(root));`,
          `console.log(JSON.stringify({ plain, found }));`,
        ].join("\n");
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ["--input-type=module", "-e", chooser, at, root],
          {
            cwd: join(repo.dir, "checked"),
            env: {
              ...repo.env,
              GITHUB_REPOSITORY: repository,
              GITHUB_API_URL: api.url,
              ...stepEnv,
            },
          },
        );
        return { stepEnv, ...(JSON.parse(stdout) as Record<"plain" | "found", unknown>) };
      };
      expect(await chooserBase(head, branch)).toEqual({
        stepEnv: {
          BATCH_RUNS_TOKEN: "token-of-this-run",
          OWN_BRANCH: branch,
          DEFAULT_BRANCH: "main",
        },
        plain: { base: batch, batch },
        found: { base: practice, batch: practice },
      });
      // The rebuild's own later version: only another branch's push names the version.
      git("checkout", "-q", rebuilt);
      const later = commit("rebuilt-later.txt");
      git("push", "-q", "origin", rebuilt);
      phoneCheckout(repo, later, rebuilt);
      expect(await chooserBase(later, rebuilt)).toMatchObject({ found: { base: batch, batch } });
    });

    // Every job of every push runs the step, on one hourly allowance of requests.
    it("is never asked about on a branch with no commit the app wrote beneath its own", async () => {
      const { git, commit, changeBase } = scratch();
      commit("main.txt");
      git("checkout", "-q", "-b", "inf/ordinary");
      for (const file of ["own-1.txt", "own-2.txt", "own-3.txt"]) commit(file);
      const api = await standIn({ runs: [] });
      await changeBase(api);
      expect(api.asked.filter(({ path }) => path.includes("/workflows/ci.yml/"))).toEqual([]);
    });

    /**
     * The rule, over every stack of one or two commits between a practice
     * version and a branch's newest commit, each in every state GitHub's
     * record can hold it in: the change is measured from the version when a
     * push of another task branch at one of them had its own code checks name
     * that version, through the nearest such commit, and never otherwise.
     */
    it("counts only when another branch's own check beneath named it, for every pair of states", async () => {
      const version = "a".repeat(40);
      const elsewhere = "b".repeat(40);
      const other = "inf/change-below";
      const notice = (named: string) => ({
        title: "Checked on its own",
        message: `This branch is built on the practice version ${named}, which carries the changes ahead of it in line, and carries commit ${elsewhere}.`,
      });
      const told = {
        title: "Checked in the batch",
        message: `This branch is built on the practice version ${version}, which carries the changes ahead of it in line, so the batch's own run checks it.`,
      };
      const onBatch = {
        title: "Checked in the batch",
        message: `This branch is built on the batch version ${version}, so the batch's own run checks it.`,
      };
      /** A push of `sha` whose code checks ran once for each list of notices given. */
      const noted = (
        sha: string,
        attempts: { title: string; message: string }[][],
        { branch = other, from = repository, event = "push", job = codeChecksName("push") } = {},
      ): Push => ({
        ...pushRun(sha, branch),
        head_repository: { full_name: from },
        event,
        jobs: attempts.map((notes) => ({
          id: nextRunId(),
          name: job,
          conclusion: "failure",
          notes,
        })),
      });
      const named = [[notice(version)]];
      const states: { [state: string]: { counts: boolean; run?: (sha: string) => Push } } = {
        "never pushed": { counts: false },
        "named it": { counts: true, run: (sha) => noted(sha, named) },
        "left to the batch from it": { counts: true, run: (sha) => noted(sha, [[told]]) },
        "named it before a later attempt did not": {
          counts: true,
          run: (sha) => noted(sha, [[notice(version)], []]),
        },
        "named nothing": { counts: false, run: (sha) => noted(sha, [[]]) },
        "named it as a batch version": { counts: false, run: (sha) => noted(sha, [[onBatch]]) },
        "named a version of another line": {
          counts: false,
          run: (sha) => noted(sha, [[notice(elsewhere)]]),
        },
        "named itself": { counts: false, run: (sha) => noted(sha, [[notice(sha)]]) },
        "named by another job": {
          counts: false,
          run: (sha) => noted(sha, named, { job: "Branch push · Tests a change reaches (Linux)" }),
        },
        "requested by hand": {
          counts: false,
          run: (sha) => noted(sha, named, { event: "workflow_dispatch" }),
        },
        "pushed by this very branch": {
          counts: false,
          run: (sha) => noted(sha, named, { branch: "inf/this-change" }),
        },
        "pushed by a batch's branch": {
          counts: false,
          run: (sha) => noted(sha, named, { branch: "infinitary-batch/7" }),
        },
        "pushed in a fork": {
          counts: false,
          run: (sha) => noted(sha, named, { from: "contributor/infinitary-apps" }),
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
        "--deleted-practice",
        stacks.map(({ shas }) => [...shas.map((sha) => `${sha} -0800`), `${version} +0000`]),
      );
      const wrong = stacks.flatMap(({ stack, shas }, at) => {
        const through = shas[stack.findIndex((name) => states[name]?.counts)];
        const expected = through ? `${version} ${through} ${other}\n` : "";
        return answers[at] === expected
          ? []
          : [`${stack.join(" over ")}: ${answers[at] || "none"}`];
      });
      expect(stacks).toHaveLength(182);
      expect(wrong).toEqual([]);
    });
  });
});
