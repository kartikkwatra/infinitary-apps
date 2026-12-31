import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { closingRelease } from "../scripts/intake/shadow/closing.mjs";
import { commitsSince, cutIn, sinceOf } from "../scripts/intake/shadow/closing-facts.mjs";
import { jobStarts, loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * What GitHub's look for fixed and repeated issues reads from git (docs/outside-intake.md, "Closed on
 * GitHub"), from the approved plan's closing part (INF-20515, INF-20605): the commits since an issue
 * opened with their files, what a start by hand leaves for the next run, and the first published release that holds all of a fix, a phone fix only
 * once its store offers it; and that the workflows hold the closers' answers against these alone.
 */

type WorkflowStep = { id?: string; if?: string; run?: string };

const repository = "infinitary-labs/infinitary-apps";
const listed = (tag: string, publishedAt: string) => ({
  tag,
  url: `https://github.com/${repository}/releases/tag/${tag}`,
  prerelease: tag.includes("-"),
  publishedAt,
});

function project() {
  const cwd = scratchDir("intake-closing-git-");
  const git = (args: string[], at = "2026-12-20T10:00:00Z") =>
    execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(["init", "--quiet", "--initial-branch=main"]);
  const commit = (message: string, paths: string[], at?: string) => {
    for (const path of paths) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), message);
    }
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", message], at);
    return git(["rev-parse", "HEAD"]);
  };
  commit("chore: start", ["src/start.ts"], "2026-12-01T10:00:00Z");
  return { cwd, git, commit };
}

describe("the commits a closer is given", () => {
  it("are those since the issue's time, newest first, each with every file it changed", () => {
    const { cwd, commit } = project();
    const files = ["docs/a page.md", "src/core/turns.ts"];
    const first = commit("fix: count awake time", files, "2026-12-21T10:00:00Z");
    const second = commit(
      "test: the wait\n\nOutside-issue: #3260",
      ["tests/turns.test.ts"],
      "2026-12-22T10:00:00Z",
    );
    expect(
      commitsSince({ cwd, since: "2026-12-10T00:00:00Z" }).map(({ commit, subject, files }) => ({
        commit,
        subject,
        files,
      })),
    ).toEqual([
      { commit: second, subject: "test: the wait", files: ["tests/turns.test.ts"] },
      { commit: first, subject: "fix: count awake time", files },
    ]);
  });
});

describe("a fix that landed while a release was being published", () => {
  // A release is published hours after its cut, and a batch can bring a commit older than the cut.
  it("is offered for an issue reported on that release, dated when main took it, and what the release holds is not", () => {
    const { cwd, git, commit } = project();
    git(["checkout", "--quiet", "-b", "work"]);
    const made = commit("fix: count awake time", ["src/core/turns.ts"], "2026-12-23T10:00:00Z");
    git(["checkout", "--quiet", "main"]);
    commit("fix: the window", ["src/core/window.ts"], "2026-12-24T10:00:00Z");
    git(["tag", "v0.8.22"]);
    git(["merge", "--quiet", "--no-ff", "-m", "merge: the batch", "work"], "2026-12-25T16:00:00Z");
    const later = commit("fix: the wait", ["src/core/wait.ts"], "2026-12-25T17:00:00Z");
    const since = sinceOf({
      digest: { version: "0.8.22", platform: "mac" },
      openedAt: "2026-12-28T11:03:34Z",
      cutOf: cutIn(cwd),
    });
    const offered = commitsSince({ cwd, since });
    expect(offered.find(({ commit }) => commit === made)?.at).toBe("2026-12-25T16:00:00.000Z");
    expect(offered[0]!.commit).toBe(later);
    // The cut itself is in the list; the release that holds it rules it out as a fix.
    expect(offered.map(({ subject }) => subject)).toEqual([
      "fix: the wait",
      "merge: the batch",
      "fix: count awake time",
      "fix: the window",
    ]);
    expect(cutIn(cwd)("v0.8.99")).toBeNull();
  });
});

describe("a start by hand", () => {
  const api = "/repos/infinitary-labs/infinitary-apps";
  // GitHub's answers, as `fetch` gives them to the two scripts the workflow runs.
  const STUB = `
    const answers = ${JSON.stringify({
      [`${api}/issues`]: [
        {
          number: 416,
          created_at: "2026-12-10T10:00:00Z",
          labels: [{ name: "pr-welcome" }],
        },
      ],
      [`${api}/releases`]: [
        {
          tag_name: "v0.8.22",
          name: "v0.8.22",
          published_at: "2026-12-25T18:00:00Z",
          html_url: listed("v0.8.22", "").url,
        },
      ],
    })};
    globalThis.fetch = async (url) => {
      const { pathname } = new URL(url);
      if (pathname in answers) return Response.json(answers[pathname]);
      return pathname.endsWith("/runs") ? Response.json({ total_count: 0, workflow_runs: [] }) : Response.json({ message: "Not Found" }, { status: 404 });
    };`;

  // The trial reads every welcomed issue by hand, and the hourly run read them all again after it.
  it("is remembered at the newest stable release, as the hourly run's readings are, with the digests it failed to make", () => {
    const dir = scratchDir("intake-closing-list-");
    const stub = join(dir, "stub.mjs");
    writeFileSync(stub, STUB);
    const run = (...args: string[]) =>
      execFileSync(
        process.execPath,
        ["--import", pathToFileURL(stub).href, "scripts/intake/shadow/closing-list.mjs", ...args],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH, GITHUB_REPOSITORY: repository, GITHUB_TOKEN: "token" },
        },
      );
    run("--issues", "416", "--out", dir);
    writeFileSync(
      join(dir, "finds.json"),
      JSON.stringify({
        finds: [{ number: 416, read: true, found: null, files: ["src/main/updater.ts"] }],
        stopped: null,
      }),
    );
    const listedFile = join(dir, "listed.json");
    const out = join(dir, "state.json");
    run("--keep", join(dir, "finds.json"), "--listed", listedFile, "--out", out);
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({
      read: { 416: { at: "v0.8.22", files: ["src/main/updater.ts"] } },
      failed: { 416: 1 },
      digested: 0,
    });
  });
});

describe("the release that holds a fix", () => {
  it("is the first stable with all of it, an alpha only while no stable has it, and waits for a phone's store", () => {
    const { cwd, git, commit } = project();
    const half = commit("fix: half of it", ["src/core/turns.ts"]);
    git(["tag", "v0.8.22"]);
    const rest = commit("fix: the rest", ["src/core/wait.ts"]);
    git(["tag", "v0.8.23-alpha.1"]);
    const phone = commit("fix: the phone's half", ["ios/App/Turns.swift"]);
    git(["tag", "phone-v0.38.0"]);
    const alphaOnly = [
      listed("v0.8.23-alpha.1", "2026-12-22T10:00:00Z"),
      listed("v0.8.22", "2026-12-21T10:00:00Z"),
    ];
    git(["tag", "v0.8.23"]);
    const withStable = [listed("v0.8.23", "2026-12-27T10:00:00Z"), ...alphaOnly];
    const ask = (commits: string[], releases = withStable, storeVersion = "0.37.0") => {
      const store = { version: storeVersion, releasedAt: "2026-12-26T10:00:00Z" };
      const out = closingRelease({ commits, releases, store, repository, cwd });
      return out.release?.name ?? out.waits;
    };
    git(["tag", "phone-v0.37.0", half]);
    expect(ask([half])).toBe("v0.8.22");
    expect(ask([half, rest])).toBe("v0.8.23");
    expect(ask([half, rest], alphaOnly)).toBe("v0.8.23-alpha.1");
    expect(ask([phone])).toBe("the App Store, which offers 0.37.0");
    expect(ask([phone], withStable, "0.38.0")).toBe("version 0.38.0 for iPhone and iPad");
  });
});

describe("the step that holds the closers' answers against git", () => {
  const settles = (path: string, factsFail: boolean) => {
    const { close } = (loadYamlFile(path) as { jobs: Record<string, { steps: WorkflowStep[] }> })
      .jobs;
    const running = (script: string) => close!.steps.find((step) => step.run?.includes(script))!;
    const facts = running("closing-facts.mjs");
    const temp = scratchDir("intake-facts-step-");
    const output = join(temp, "output");
    writeFileSync(output, "");
    // Only the step's own shell is under test; the scripts it starts have tests of their own.
    writeFileSync(
      join(temp, "node"),
      `#!/bin/sh\ncase "$1" in *closing-facts.mjs) exit ${factsFail ? 2 : 0};; esac\n`,
      { mode: 0o755 },
    );
    // A pipe from Node is a socket, on which bash reads the person's rc file and drops this PATH.
    const ran = spawnSync("bash", ["--norc", "-e", "-c", facts.run!], {
      encoding: "utf8",
      env: {
        PATH: [temp, process.env.PATH].join(delimiter),
        RUNNER_TEMP: temp,
        GITHUB_WORKSPACE: temp,
        GITHUB_OUTPUT: output,
        INDEX: "1",
        ISSUES: "3260",
      },
    });
    expect(ran.status, ran.stderr).toBe(factsFail ? 2 : 0);
    const outputs = Object.fromEntries(
      readFileSync(output, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("=")),
    );
    // A closer that gave no answer has failed the job by now, as failed facts have.
    const status = { success: false, failure: true, always: true, cancelled: false };
    return jobStarts(running("--settle").if!, { steps: { [facts.id!]: { outputs } } }, status);
  };

  it("runs after a closer failed, since what the others read still counts, and never without the facts", () => {
    for (const path of [
      ".github/workflows/intake-shadow.yml",
      ".github/workflows/intake-closing.yml",
    ]) {
      expect(settles(path, false), path).toBe(true);
      expect(settles(path, true), path).toBe(false);
    }
  });
});
