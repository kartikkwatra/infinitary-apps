import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { onTestFinished } from "vitest";
import { pathWithOwnPython } from "./ownPython";
import { ciJobs, loadCi, loadYamlFile, root } from "./releaseWorkflows";
import { scratchDir } from "./scratchDirs";

// The branch check's base step and the phone request's checkout, each run against a scratch origin and a stand-in for
// GitHub's record of runs, for the tests/release-workflows-*.test.ts files that measure a change from its base.

const BRANCH_CHECKOUT = "Check out the branch with main, the batches and the release tags";
const CREW_CLOCK = "PST8";
const PHONE_CHECKOUT = "Check out the request with main, the batches and the practice versions";

// The four jobs of the branch check share one composite action; its script
// is what runs.
const action = loadYamlFile(".github/actions/change-base/action.yml") as {
  runs: { steps: { run?: string }[] };
};
const step = action.runs.steps[0];
const branchCheckout =
  loadCi().jobs["code-checks"]?.steps.find((candidate) => candidate.name === BRANCH_CHECKOUT)
    ?.run ?? "false";
export const repository = "infinitary-labs/infinitary-apps";
// The sign-in git sends for the run's token, "token-of-this-run", as
// x-access-token:<token> in base64.
export const signIn = "eC1hY2Nlc3MtdG9rZW46dG9rZW4tb2YtdGhpcy1ydW4=";

/**
 * A batch-pull-request.yml run as GitHub lists it, with the fields the step
 * reads, and the jobs GitHub lists for it.
 */
type Run = {
  id: number;
  head_sha: string;
  head_branch: string;
  head_repository: { full_name: string };
};
export type Job = {
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
  /** Its check run's id and what its steps noted there, where a test reads them. */
  id?: number;
  notes?: { title: string; message: string }[];
};
/** A ci.yml run, with the event that started it and its jobs where a test reads them. */
export type Push = Run & { event?: string; jobs?: Job[] };
export type Manual = Run & {
  event: string;
  status: string;
  conclusion: string;
  run_attempt: number;
};
let nextRun = 46_190_936_933;
/** The next id GitHub would give a run or a job. */
export const nextRunId = () => nextRun++;

/**
 * GitHub's runs list and each run's jobs, answered from the runs given,
 * failing with the status given, or answering so slowly that a byte
 * arrives every tenth of a second and the answer never ends; it records
 * each path it was asked for.
 */
export async function standIn(
  answer:
    | { runs: { run: Run; jobs: Job[] }[]; pushes?: Push[]; manual?: Manual; manualJobs?: Job[] }
    | { status: number }
    | { slow: true },
) {
  const asked: { path: string; authorization?: string }[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    asked.push({ path, authorization: request.headers.authorization });
    if ("status" in answer) {
      response.writeHead(answer.status).end();
      return;
    }
    if ("slow" in answer) {
      response.writeHead(200, { "content-type": "application/json" });
      const drip = setInterval(() => response.write(" "), 100);
      response.on("close", () => clearInterval(drip));
      return;
    }
    const url = new URL(path, "http://x");
    if (url.searchParams.get("event") === "workflow_dispatch") {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ workflow_runs: answer.manual ? [answer.manual] : [] }));
      return;
    }
    if (
      path.includes(`/runs/${answer.manual?.id}/attempts/${answer.manual?.run_attempt}/jobs?`) ||
      (path.includes(`/runs/${answer.manual?.id}/jobs?`) &&
        url.searchParams.get("filter") === "all")
    ) {
      const jobs = answer.manualJobs ?? [];
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ total_count: jobs.length, jobs }));
      return;
    }
    const notesOf = /\/check-runs\/(\d+)\/annotations\?/.exec(path);
    const jobsOf = /\/actions\/runs\/(\d+)\/jobs\?/.exec(path);
    // ci.yml's runs, which GitHub narrows to the head_sha asked for.
    const pushed = path.includes("/actions/workflows/ci.yml/runs?")
      ? (answer.pushes ?? [])
          .filter((run) => run.head_sha === new URL(path, "http://x").searchParams.get("head_sha"))
          .map(({ jobs: _listedApart, ...run }) => run)
      : undefined;
    const jobsById = (id: string | undefined) =>
      answer.runs.find(({ run }) => String(run.id) === id)?.jobs ??
      answer.pushes?.find((run) => String(run.id) === id)?.jobs ??
      [];
    // A run's jobs, oldest attempt first: every one when all are asked for, else each job's latest.
    const attempts = (jobs: Job[]) =>
      new URL(path, "http://x").searchParams.get("filter") === "all"
        ? jobs
        : jobs.filter(({ name }, at) => !jobs.slice(at + 1).some((job) => job.name === name));
    const noted = (id: string | undefined) =>
      (answer.pushes ?? [])
        .flatMap((run) => run.jobs ?? [])
        .find((job) => String(job.id) === id)
        ?.notes?.map((note) => ({ path: ".github", annotation_level: "notice", ...note })) ?? [];
    const body = pushed
      ? { total_count: pushed.length, workflow_runs: pushed }
      : jobsOf
        ? { jobs: attempts(jobsById(jobsOf[1])).map(({ notes: _listedApart, ...job }) => job) }
        : notesOf
          ? noted(notesOf[1])
          : { total_count: answer.runs.length, workflow_runs: answer.runs.map(({ run }) => run) };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  onTestFinished(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  return { url: `http://127.0.0.1:${port}`, asked };
}

export function scratch() {
  const dir = scratchDir("infinitary-change-base-");
  const env = {
    PATH: pathWithOwnPython(process.env.PATH),
    HOME: dir,
    // The crewmates' clocks, never at UTC's offset, which the app's commits carry.
    TZ: CREW_CLOCK,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@localhost",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@localhost",
  };
  const work = join(dir, "work");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();
  const commit = (file: string, text = `${file}\n`, clock = CREW_CLOCK) => {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    writeFileSync(join(work, file), text);
    git("add", "-A");
    execFileSync("git", ["commit", "-q", "-m", `feat: ${file}`], {
      cwd: work,
      env: { ...env, TZ: clock },
    });
    return git("rev-parse", "HEAD");
  };
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")], { env });
  execFileSync("git", ["clone", "-q", join(dir, "origin.git"), work], { env });
  git("checkout", "-q", "-b", "main");
  const checked = join(dir, "checked");
  const checkedGit = (...args: string[]) =>
    execFileSync("git", args, { cwd: checked, env, encoding: "utf8" }).trim();
  // Runs ci.yml's pushed-branch checkout against the scratch origin; a pull
  // request's actions/checkout stands in as a fetch of every branch.
  const checkout = (event: string) => {
    git("push", "-q", "--force", "--all", "origin");
    git("push", "-q", "--force", "--tags", "origin");
    if (event === "pull_request") {
      git("fetch", "-q", "--prune", "origin");
      return work;
    }
    rmSync(checked, { recursive: true, force: true });
    mkdirSync(checked);
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", branchCheckout], {
      cwd: checked,
      env: {
        ...env,
        TOKEN: "token-of-this-run",
        GITHUB_SERVER_URL: dir,
        GITHUB_REPOSITORY: "origin.git",
        GITHUB_SHA: git("rev-parse", "HEAD"),
        GITHUB_REF_NAME: git("rev-parse", "--abbrev-ref", "HEAD"),
      },
      stdio: "pipe",
    });
    return checked;
  };
  /**
   * Checks out as the event's checkout does, then runs the step at HEAD for
   * the event given: the base it hands later steps, the batch or practice
   * version it names, if any, and what it wrote to its log.
   */
  const changeBase = async (
    api?: { url: string },
    event = "push",
    deadlineSeconds = "20",
    {
      origin,
      serverUrl,
      sizeHeadroom = "",
      mainFiles = "",
      reuse = "",
    }: {
      origin?: string;
      serverUrl?: string;
      sizeHeadroom?: string;
      mainFiles?: string;
      reuse?: string;
    } = {},
  ) => {
    // GitHub with no run naming any commit of the branch, unless the test gives its own.
    const github = api ?? (await standIn({ runs: [] }));
    const cwd = checkout(event);
    const at = (...args: string[]) => execFileSync("git", args, { cwd, env });
    // The remote the step lists after the checkout fetched it, such as a
    // stand-in for GitHub's.
    if (origin) at("remote", "set-url", "origin", origin);
    const files = {
      GITHUB_ENV: join(dir, "github-env"),
      GITHUB_OUTPUT: join(dir, "github-output"),
      GITHUB_STEP_SUMMARY: join(dir, "github-summary"),
    };
    for (const file of Object.values(files)) writeFileSync(file, "");
    // GitHub runs a composite step's `shell: bash` as this command.
    const { stdout, stderr } = await promisify(execFile)(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", step?.run ?? "false"],
      {
        cwd,
        env: {
          ...env,
          FROM: event === "pull_request" ? "HEAD^1" : "origin/main",
          SIZE_HEADROOM: sizeHeadroom,
          MAIN_FILES: mainFiles,
          REUSE_REQUEST: reuse,
          GITHUB_SHA: git("rev-parse", "HEAD"),
          EVENT: event,
          BATCH_RUNS_TOKEN: "token-of-this-run",
          GITHUB_API_URL: github.url,
          OWN_BRANCH: git("rev-parse", "--abbrev-ref", "HEAD"),
          DEFAULT_BRANCH: "main",
          GITHUB_REPOSITORY: repository,
          GITHUB_ACTION_PATH: join(root, ".github/actions/change-base"),
          BATCH_RUNS_DEADLINE_SECONDS: deadlineSeconds,
          PRACTICE_LIST_PAUSE_SECONDS: "0",
          GIT_TERMINAL_PROMPT: "0",
          ...(serverUrl ? { GITHUB_SERVER_URL: serverUrl } : {}),
          ...files,
        },
      },
    ).finally(() => at("remote", "set-url", "origin", join(dir, "origin.git")));
    return {
      env: readFileSync(files.GITHUB_ENV, "utf8").trim(),
      output: readFileSync(files.GITHUB_OUTPUT, "utf8").trim(),
      log: stdout + stderr,
      summary: readFileSync(files.GITHUB_STEP_SUMMARY, "utf8").trim(),
    };
  };
  /**
   * GitHub's git address for the scratch origin: it lists the origin's refs
   * as git's own upload-pack advertises them, only to a list carrying the
   * run's token, and refuses the number of lists given first with a 502;
   * it records each list's sign-in.
   */
  async function gitStandIn({ refuseFirst = 0 } = {}) {
    const asked: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      asked.push(request.headers.authorization);
      if (!request.url?.startsWith("/origin.git/info/refs?service=git-upload-pack")) {
        response.writeHead(404).end();
        return;
      }
      if (asked.length <= refuseFirst) {
        response.writeHead(502).end();
        return;
      }
      if (request.headers.authorization !== `basic ${signIn}`) {
        response.writeHead(403).end();
        return;
      }
      const refs = execFileSync(
        "git",
        ["upload-pack", "--advertise-refs", "--stateless-rpc", join(dir, "origin.git")],
        { env },
      );
      response.writeHead(200, { "content-type": "application/x-git-upload-pack-advertisement" });
      response.end(Buffer.concat([Buffer.from("001e# service=git-upload-pack\n0000"), refs]));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    onTestFinished(
      () =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    );
    const url = `http://127.0.0.1:${port}`;
    return { url, origin: `${url}/origin.git`, asked };
  }
  return { git, commit, changeBase, checkout, checkedGit, gitStandIn, dir, env };
}

/**
 * The practice combine writes each change ahead in line onto the version
 * given as a commit of its own, keeps no branch, and publishes the result
 * at a practice ref for the change told to rebuild on it (docs/forge.md, "A
 * change rebuilt while it waits"). It dates each at UTC's offset
 * (src/core/batches/combine.ts).
 */
export function practiceOn(
  { git, commit }: ReturnType<typeof scratch>,
  onto: string,
  carried: string[],
  ref = "refs/infinitary/practice/725b77f7",
) {
  git("checkout", "-q", "--detach", onto);
  let version = onto;
  for (const change of carried) version = commit(change, undefined, "UTC0");
  git("push", "-q", "origin", `${version}:${ref}`);
  return version;
}

/** A ci.yml run GitHub recorded for a push of a branch of this repository at the commit given. */
export const pushRun = (sha: string, branch: string): Run => ({
  id: nextRunId(),
  head_sha: sha,
  head_branch: branch,
  head_repository: { full_name: repository },
});

export const phoneRequest = (
  loadYamlFile(".github/workflows/phone.yml") as {
    jobs: {
      request: {
        steps: { id?: string; name?: string; run?: string; env?: Record<string, string> }[];
      };
    };
  }
).jobs.request.steps;

/**
 * Runs phone.yml's request checkout of `branch` at `head`, asking for the
 * stacked base `base`, against the scratch origin, into the clone
 * `checkedGit` reads.
 */
export function phoneCheckout(
  { dir, env }: ReturnType<typeof scratch>,
  head: string,
  branch: string,
  base = "",
) {
  const checked = join(dir, "checked");
  rmSync(checked, { recursive: true, force: true });
  mkdirSync(checked);
  const run = phoneRequest.find((candidate) => candidate.name === PHONE_CHECKOUT)?.run ?? "false";
  execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", run], {
    cwd: checked,
    env: {
      ...env,
      TOKEN: "token-of-this-run",
      BASE_REF: base,
      GITHUB_SERVER_URL: dir,
      GITHUB_REPOSITORY: "origin.git",
      GITHUB_SHA: head,
      GITHUB_REF_NAME: branch,
    },
    stdio: "pipe",
  });
}

/** The code checks' name on GitHub, read from ci.yml. */
export const codeChecksName = (event: "push" | "workflow_dispatch") =>
  ciJobs(event, false).find((job) => job.id === "code-checks")?.name ?? "";

/**
 * What other-branches.py prints for each list of lines given. One Python
 * process runs the script afresh for every list, since a process each would
 * spend a test's limit on interpreter starts on hosted Linux; the other
 * tests start the script as the step does. A run the script refuses ends the
 * process, and so fails the test.
 */
export async function everyAnswer(api: { url: string }, option: string, lists: string[][]) {
  const everyList = [
    "import contextlib, io, json, runpy, sys",
    "script, option = sys.argv[1:]",
    "lists = json.load(sys.stdin)",
    "sys.argv = [script, option]",
    "answers = []",
    "for lines in lists:",
    '    sys.stdin = io.StringIO("".join(f"{line}\\n" for line in lines))',
    "    with contextlib.redirect_stdout(io.StringIO()) as printed:",
    '        runpy.run_path(script, run_name="__main__")',
    "    answers.append(printed.getvalue())",
    "print(json.dumps(answers))",
  ].join("\n");
  const running = promisify(execFile)(
    "python3",
    ["-I", "-c", everyList, join(root, ".github/actions/change-base/other-branches.py"), option],
    {
      env: {
        PATH: pathWithOwnPython(process.env.PATH),
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        OWN_BRANCH: "inf/this-change",
        DEFAULT_BRANCH: "main",
      },
    },
  );
  running.child.stdin?.end(JSON.stringify(lists));
  return JSON.parse((await running).stdout) as string[];
}
