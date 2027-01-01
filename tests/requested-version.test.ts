import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import {
  isCheckout,
  loadYamlFile,
  workflowString,
  workflowValue,
} from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * A check requested by hand runs only a version a branch of this project
 * holds (docs/public-ci.md, "A check requested by hand"). Every workflow a
 * request can name a version to opens with the same step, run here as a
 * runner runs it against a real git repository standing in for GitHub's
 * address. Like GitHub, the stand-in hands a commit only a pull request holds
 * to anyone who names it, so a refusal here is the step's, not the stand-in's.
 */

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
};
type Job = { needs?: string | string[]; if?: string; steps?: Step[] };
type Inputs = Record<string, { type?: string }>;
type Workflow = {
  name: string;
  on: {
    workflow_dispatch?: { inputs?: Inputs } | null;
    workflow_call?: { inputs?: Inputs } | null;
  };
  jobs: Record<string, Job>;
};

const GUARD = "Check a branch of this project holds the requested version";
const WORKFLOWS = ".github/workflows";
// Each workflow whose request names the version it checks out, and the job
// that refuses one no branch holds.
const REQUESTS = [
  { file: "verify.yml", jobs: ["request"] },
  { file: "source-journeys.yml", jobs: ["source-desktop"] },
  { file: "windows.yml", jobs: ["build", "tests"] },
  { file: "linux-packages.yml", jobs: ["build", "build-arm64"] },
];

const workflow = (file: string) => loadYamlFile(`${WORKFLOWS}/${file}`) as unknown as Workflow;
const guardOf = (file: string, job: string) => {
  const step = workflow(file).jobs[job]?.steps?.find((candidate) => candidate.name === GUARD);
  if (!step) throw new Error(`${file}'s ${job} job has no step "${GUARD}"`);
  return step;
};
const needsOf = (job: Job) => (job.needs === undefined ? [] : [job.needs].flat());

/** A step's script as a runner runs it, in a scratch folder of its own unless the caller shares one. */
function runStep(
  step: Step,
  contexts: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  temp = scratchDir("infinitary-requested-version-run-"),
) {
  const result = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run ?? ""],
    {
      cwd: temp,
      env: {
        ...env,
        RUNNER_TEMP: temp,
        ...Object.fromEntries(
          Object.entries(step.env ?? {}).map(([key, value]) => [
            key,
            workflowString(value, contexts),
          ]),
        ),
      },
      encoding: "utf8",
    },
  );
  return { ...result, temp };
}

describe("a check requested by hand", () => {
  it("refuses a version in every workflow a request names one to, before anything checks it out", () => {
    const named = readdirSync(WORKFLOWS)
      .filter((file) => file.endsWith(".yml"))
      .filter((file) => workflow(file).on.workflow_dispatch?.inputs?.ref !== undefined)
      .toSorted();
    expect(named).toEqual(REQUESTS.map(({ file }) => file).toSorted());

    for (const { file, jobs: guardJobs } of REQUESTS) {
      const { name, jobs } = workflow(file);
      for (const job of guardJobs) {
        const steps = jobs[job]?.steps ?? [];
        const guard = steps.findIndex((step) => step.name === GUARD);
        const checkout = steps.findIndex(isCheckout);
        expect(guard, `${file}:${job}`).toBeGreaterThanOrEqual(0);
        if (checkout >= 0) expect(guard, `${file}:${job}`).toBeLessThan(checkout);

        // It reads the workflow's own request; a caller chose the version it passes.
        const runs = (github: Record<string, string>) =>
          workflowValue(guardOf(file, job).if ?? "", { github });
        expect(runs({ event_name: "workflow_dispatch", workflow: name }), `${file}:${job}`).toBe(
          true,
        );
        for (const caller of ["verify", "release", "main"].filter((other) => other !== name)) {
          expect(
            runs({ event_name: "workflow_dispatch", workflow: caller }),
            `${file}:${job}`,
          ).toBe(false);
        }
        expect(runs({ event_name: "push", workflow: name }), `${file}:${job}`).toBe(false);
        expect(runs({ event_name: "pull_request", workflow: name }), `${file}:${job}`).toBe(false);
      }

      // Every other job waits for one of the refusing jobs, directly or through another.
      const guardSet = new Set(guardJobs);
      const reaches = (id: string, seen = new Set<string>()): boolean =>
        guardSet.has(id) ||
        needsOf(jobs[id] ?? {}).some((need) => !seen.has(need) && reaches(need, seen.add(need)));
      for (const id of Object.keys(jobs)) expect(reaches(id), `${file}: ${id}`).toBe(true);
    }
  });

  it("lets nothing check out or run a version it refused", () => {
    // A failed step leaves later steps and jobs to their conditions: one that
    // names no status function needs success(), and the rest are read here
    // with every request's choice switched on.
    const afterRefusal = { success: false, failure: true, always: true, cancelled: false };
    const condition = (value = "") => {
      const expression = value.trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1") || "true";
      return /\b(success|failure|always|cancelled)\(\)/.test(expression)
        ? expression
        : `success() && (${expression})`;
    };
    for (const { file, jobs: guardJobs } of REQUESTS) {
      const { on, jobs } = workflow(file);
      const guardSet = new Set(guardJobs);
      const inputs = Object.fromEntries(
        Object.entries({ ...on.workflow_call?.inputs, ...on.workflow_dispatch?.inputs }).map(
          ([input, { type }]) => [input, type === "boolean" ? true : "chosen"],
        ),
      );
      const contexts = (steps: Record<string, unknown>, needs: Record<string, unknown>) => ({
        github: { event_name: "workflow_dispatch" },
        inputs,
        matrix: {},
        steps,
        needs,
        env: {},
        vars: {},
        runner: {},
      });

      for (const job of guardJobs) {
        const steps = jobs[job]?.steps ?? [];
        const guard = steps.findIndex((step) => step.name === GUARD);
        const outcomes = Object.fromEntries(
          steps.flatMap((step, index) =>
            step.id
              ? [[step.id, { outcome: index < guard ? "success" : "skipped", outputs: {} }]]
              : [],
          ),
        );
        for (const step of steps.slice(guard + 1)) {
          if (!isCheckout(step)) continue;
          if (!String(step.with?.ref ?? step.env?.SOURCE_REF ?? "").includes("inputs.ref"))
            continue;
          const runs = workflowValue(condition(step.if), contexts(outcomes, {}), afterRefusal);
          expect(runs, `${file}:${job}: ${step.name}`).toBeFalsy();
        }
      }

      for (const [id, other] of Object.entries(jobs)) {
        if (guardSet.has(id)) continue;
        const needs = Object.fromEntries(
          needsOf(other).map((need) => [
            need,
            { result: guardSet.has(need) ? "failure" : "skipped", outputs: {} },
          ]),
        );
        const runs = workflowValue(condition(other.if), contexts({}, needs), afterRefusal);
        expect(runs, `${file}: ${id}`).toBeFalsy();
      }
    }
  });

  it("is the same step in each of them", () => {
    const [first, ...rest] = REQUESTS.flatMap(({ file, jobs }) =>
      jobs.map((job) => guardOf(file, job)),
    );
    for (const step of rest) {
      expect(step.env).toEqual(first?.env);
      expect(step.run).toEqual(first?.run);
    }
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, matched literally.
    expect(first?.env?.VERSION).toBe("${{ inputs.ref }}");
    // A held batch's focused request names its version in an input of its own.
    expect(guardOf("ci.yml", "focused-files").run).toEqual(first?.run);
  });

  describe("against a stand-in for GitHub's address", () => {
    const step = guardOf("verify.yml", "request");
    const env = { ...hostEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Stand-in", "-c", "user.email=stand-in@example.com", ...args],
        {
          cwd,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      ).trim();
    let server = "";
    const versions: Record<string, string> = {};

    beforeAll(() => {
      server = scratchDir("infinitary-requested-version-");
      const origin = join(server, "origin.git");
      const work = join(server, "work");
      git(server, "init", "--quiet", "--bare", origin);
      // GitHub serves partial fetches and any commit its refs reach, pull requests' included.
      git(origin, "config", "uploadpack.allowFilter", "true");
      git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
      git(server, "init", "--quiet", "--initial-branch=main", work);
      // Each version carries a file of its own, which the step must never fetch.
      const commit = (message: string) => {
        writeFileSync(join(work, "version.txt"), `${message}\n`);
        git(work, "add", "version.txt");
        git(work, "commit", "--quiet", "-m", message);
        return git(work, "rev-parse", "HEAD");
      };
      versions.older = commit("older");
      versions.main = commit("main");
      git(work, "tag", "light");
      git(work, "tag", "-a", "-m", "annotated", "annotated");
      git(work, "checkout", "--quiet", "-b", "side");
      versions.side = commit("side");
      git(work, "checkout", "--quiet", "--detach", versions.main);
      versions.pull = commit("only a pull request holds this");
      git(work, "checkout", "--quiet", "--detach", versions.main);
      versions.tagged = commit("only a tag holds this");
      git(work, "tag", "stray");
      git(work, "checkout", "--quiet", "--detach", versions.main);
      versions.trial = commit("a trial of the request itself");
      git(
        work,
        "push",
        "--quiet",
        origin,
        `${versions.main}:refs/heads/main`,
        `${versions.side}:refs/heads/side`,
        `${versions.trial}:refs/heads/tmp/trial`,
        `${versions.pull}:refs/pull/7/head`,
        "refs/tags/light",
        "refs/tags/annotated",
        "refs/tags/stray",
      );
    });

    const github = () => ({
      server_url: `file://${server}`,
      repository: "origin.git",
      token: "stand-in",
    });

    function request(ref: string) {
      const { temp, ...result } = runStep(step, { inputs: { ref }, github: github() }, env);
      // The copy the step read, if it made one.
      const copy = readdirSync(temp, { withFileTypes: true }).find((entry) => entry.isDirectory());
      return { ...result, copy: copy ? join(temp, copy.name) : undefined };
    }

    it("passes a version a branch holds, by id or by name, and a request that names none", () => {
      const held = [
        ["", ""],
        [versions.main, "main"],
        [versions.older, "main"],
        [versions.side, "side"],
        [versions.side?.toUpperCase(), "side"],
        ["main", "main"],
        ["refs/heads/side", "side"],
        ["light", "main"],
        ["annotated", "main"],
        ["refs/tags/annotated", "main"],
      ] as const;
      for (const [ref, branch] of held) {
        const result = request(ref ?? "");
        expect(result.status, `${ref}: ${result.stdout}${result.stderr}`).toBe(0);
        if (ref) expect(result.stdout).toContain(`Branch ${branch} holds ${ref}.`);
      }
    });

    it("refuses a version only a pull request or a tag holds, or a name no branch has", () => {
      const refused = [
        versions.pull,
        "refs/pull/7/head",
        "pull/7/head",
        "REFS/PULL/7/HEAD",
        versions.tagged,
        "stray",
        "refs/tags/stray",
        versions.main?.slice(0, 12),
        "no-such-branch",
        "--upload-pack=touch uploaded",
      ];
      for (const ref of refused) {
        const result = request(ref ?? "");
        expect(result.status, `${ref}: ${result.stdout}${result.stderr}`).toBe(1);
        expect(result.stdout).toContain(`No branch of origin.git holds ${ref}`);
      }

      // GitHub would have handed it out: a fetch that names it gets it.
      const fetcher = scratchDir("infinitary-requested-version-fetch-");
      git(fetcher, "init", "--quiet");
      git(fetcher, "fetch", "--quiet", join(server, "origin.git"), versions.pull ?? "");
      expect(git(fetcher, "cat-file", "-t", versions.pull ?? "")).toBe("commit");
    });

    it("reads the branches' and tags' commits alone, never a file or the named commit", () => {
      const result = request(versions.pull ?? "");
      expect(result.status).toBe(1);
      expect(result.copy).toBeDefined();
      const kinds = new Set(
        git(result.copy ?? "", "cat-file", "--batch-all-objects", "--batch-check=%(objecttype)")
          .split("\n")
          .filter(Boolean),
      );
      expect([...kinds].toSorted()).toEqual(["commit", "tag"]);
      const named = spawnSync("git", ["cat-file", "-e", versions.pull ?? ""], {
        cwd: result.copy,
        env: { ...env, GIT_NO_LAZY_FETCH: "1" },
      });
      expect(named.status).not.toBe(0);
    });

    // INF-24281, from the approved plan of batch #3739's incident: a focused pass is a diagnostic, so its run stands
    // on no commit whose checks a batch or a change reads.
    it("runs a focused request on main's commit or a trial's, never on a change's", () => {
      const focused = (sha: string) => {
        const guard = guardOf("ci.yml", "focused-files");
        const contexts = { inputs: { focused_version: versions.older }, github: github() };
        const held = runStep(guard, contexts, env);
        expect(held.status, held.stderr).toBe(0);
        const stands = focusedStep("Check this run stands on no change's branch");
        return runStep(stands, contexts, { ...env, GITHUB_SHA: sha }, held.temp);
      };
      for (const sha of [versions.main, versions.trial]) expect(focused(sha ?? "").status).toBe(0);
      const change = focused(versions.side ?? "");
      expect(change.status).toBe(1);
      expect(change.stdout).toContain("also the newest of side, so its result would stand");
    });
  });
});

function focusedStep(name: string): Step {
  const step = workflow("ci.yml").jobs["focused-files"]?.steps?.find((each) => each.name === name);
  if (!step) throw new Error(`ci.yml's focused-files job has no step "${name}"`);
  return step;
}

// INF-24281: the approved plan of batch #3739's incident asks for "a narrow, read-only hosted request pinned to a source
// commit", with "no shell fragments, broad sweeps, writes, secrets or self-hosted jobs".
describe("a held batch's focused request", () => {
  const version = "23eb811f431022407899972b248cb2020e59c0fb";
  const main = "1a3f6d7d83d8ca8332e6cd63f3cf2cb47b68476b";
  const env = { PATH: process.env.PATH };

  // Bounded check: every mix of a right or wrong version, file list, neighbour, ref and commit, 192 in all.
  it("passes only a full commit and a file list, alone, on main or a tmp/ branch at another commit", () => {
    const step = focusedStep("Check what the request names");
    const alone = { edited_rounds: "", sweep: false, branch_check: false };
    const besides = [
      alone,
      { ...alone, edited_rounds: version },
      { ...alone, sweep: true },
      { ...alone, branch_check: true },
    ];
    const versions = [version, version.slice(0, 12), "inf/a-change", ""];
    const lists = ["src/a.test.ts; exit 0", ""];
    const refs = ["refs/heads/main", "refs/heads/tmp/trial", "refs/heads/inf/a-change"];
    const commits = [main, version];
    let cases = 0;
    for (const focused_version of versions)
      for (const focused_files of lists)
        for (const beside of besides)
          for (const ref of refs)
            for (const sha of commits) {
              cases += 1;
              const inputs = { focused_version, focused_files, ...beside };
              const { status, stdout } = runStep(
                step,
                { inputs },
                { ...env, GITHUB_REF: ref, GITHUB_SHA: sha },
                process.cwd(),
              );
              const right =
                focused_version === version &&
                focused_files !== "" &&
                beside === alone &&
                ref !== "refs/heads/inf/a-change" &&
                sha !== version;
              const at = JSON.stringify({ inputs, ref, sha });
              expect(status, at).toBe(right ? 0 : 1);
              if (!right) expect(stdout, at).toContain("::error title=Focused request refused::");
            }
    expect(cases).toBe(192);
  });

  it("starts its own job alone, on GitHub's machine, with a token that only reads", () => {
    const { jobs } = workflow("ci.yml") as Workflow & {
      jobs: Record<string, { "runs-on"?: string; permissions?: object }>;
    };
    const needs = {
      "code-checks": { outputs: { "reach-parts": "[]" } },
      "journeys-list": { outputs: { "reader-parts": "[]", browser: "" } },
      "edited-rounds-list": { outputs: { parts: "" } },
    };
    // Half a request starts the same job, whose first step refuses it, and never the ordinary check.
    for (const given of [
      { focused_version: version, focused_files: "src/a.test.ts" },
      { focused_version: version },
      { focused_files: "src/a.test.ts" },
    ]) {
      const inputs = { edited_rounds: "", focused_version: "", focused_files: "", ...given };
      const contexts = {
        github: { event_name: "workflow_dispatch", ref: "refs/heads/main" },
        inputs,
        needs,
      };
      const started = Object.entries(jobs).filter(
        ([, job]) => job.if === undefined || workflowValue(job.if, contexts) === true,
      );
      expect(started.map(([id]) => id)).toEqual(["focused-files"]);
    }
    expect(jobs["focused-files"]?.["runs-on"]).toBe("ubuntu-24.04");
    expect(jobs["focused-files"]?.permissions).toEqual({ contents: "read" });
  });

  it("checks the request, its branch and its files before the version's packages install", () => {
    const steps = workflow("ci.yml").jobs["focused-files"]?.steps ?? [];
    const at = (name: string) => steps.findIndex((step) => step.name === name);
    const checks = [
      at("Check what the request names"),
      at(GUARD),
      at("Check this run stands on no change's branch"),
      steps.findIndex((step) => step.name?.startsWith("Check out the version")),
      at("Check the version holds each named test file"),
      steps.findIndex((step) => step.uses?.startsWith("./")),
    ];
    expect(checks).toEqual(checks.toSorted((a, b) => a - b));
    expect(checks[0]).toBe(0);
  });

  // The file check once ended without checking anything when its folder was reached through a link, and passed.
  it("refuses a file the version does not hold through the check's own command", () => {
    const link = join(scratchDir("infinitary-focused-link-"), "scripts");
    symlinkSync(join(process.cwd(), "scripts"), link);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const check = (asked: string, files: string) => {
      const args = ["--root", process.cwd(), "--version", asked, "--files", files];
      return spawnSync(process.execPath, [join(link, "focused-files.ts"), ...args], {
        encoding: "utf8",
      });
    };
    const held = "tests/requested-version.test.ts";
    expect(check(head, held)).toMatchObject({ status: 0, stdout: `${head} holds ${held}\n` });
    expect(check(head, "tests/$(id).test.ts")).toMatchObject({
      status: 1,
      stdout:
        '::error title=Focused request refused::"tests/$(id).test.ts" is no unit test file of this version.\n',
    });
    const stale = check(version, held);
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain(`The checkout holds ${head}, not the requested ${version}.`);
  });
});
