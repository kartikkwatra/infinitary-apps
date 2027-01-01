import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type PullFixture,
  type WatchedJob,
  type WatchedRunFixture,
  watchedGitHub,
  watchedRun,
} from "../../../../../tests/helpers/watchedGitHub";
import { callsByWaitingPulls } from "../../callOwners";
import { WHOLE_READ_EVERY_MS } from "./waitingPulls";

/**
 * INF-21728's approved fix: the app still checks every waiting pull request
 * every five minutes, reads whole only those whose state, version, comments
 * or checks changed, and news of comments, checks and merges arrives as
 * quickly as before. Its rule: a pass answers a waiting pull request from
 * what it kept only while GitHub says everything about it is as it was when
 * that was read, so every pass says what GitHub says then. A merge state
 * GitHub is still working out is no news: the last one it said may stand in.
 *
 * A bounded check on the real client and its conditional reads: five passes
 * over one pull request, with every way up to two of them can follow a change
 * of any kind below, or meet a question GitHub refuses or leaves out.
 */

const PULL = 2_943;
const HEAD = "476d3a3194126b4978e3a6412c44ed51672823d5";
const PUSHED = "8dd8c5483c5c8d1b393cb5cdd22a786b8c8726c3";
const BRANCH = "feat/keep-my-place";
const START = Date.parse("2026-12-30T21:20:00Z");
const PASS_MS = 5 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const job = (conclusion: string | null): WatchedJob => ({
  id: 160_298_871_861,
  name: "unit-tests",
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  started: "2026-12-25T21:00:47Z",
  completed: conclusion ? "2026-12-25T21:19:22Z" : null,
});

function world() {
  const run = watchedRun(51_849_533_596, {
    head: HEAD,
    branch: BRANCH,
    pull: PULL,
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    jobs: [job("failure")],
  });
  const runs: WatchedRunFixture[] = [run];
  const github = watchedGitHub(() => runs);
  const pull: Partial<PullFixture> = { mergeState: "unstable" };
  github.control.pulls[PULL] = pull;
  let refused = false;
  github.control.refuse = (_method, path) =>
    refused && path === "/graphql"
      ? Response.json(
          { message: "Something went wrong while executing your query." },
          { status: 502 },
        )
      : undefined;
  const moved = () => new Date().toISOString();
  const ends = (conclusion: string | null) => {
    run.status = conclusion ? "completed" : "in_progress";
    run.conclusion = conclusion;
    run.updated = moved();
    run.jobs = [job(conclusion)];
  };
  const changes: Record<string, () => void> = {
    "a comment": () => Object.assign(pull, { updated: moved() }),
    "a new title": () => Object.assign(pull, { updated: moved(), title: "Keep my place" }),
    "a push": () => Object.assign(run, { head: PUSHED, updated: moved() }),
    "a rerun": () => ends(null),
    "checks passed": () => ends("success"),
    "a status": () => {
      github.control.statuses[run.head] = [
        { context: "Careful review", state: "failure", created_at: moved(), updated_at: moved() },
      ];
    },
    "another app's check passed": () =>
      Object.assign(pull, { otherApp: { conclusion: "success", ended: moved() } }),
    "another app's check failed": () =>
      Object.assign(pull, { otherApp: { conclusion: "failure", ended: moved() } }),
    "a conflict": () => Object.assign(pull, { mergeState: "dirty" }),
    "behind its base": () => Object.assign(pull, { mergeState: "behind" }),
    "a merge state not worked out yet": () => Object.assign(pull, { mergeState: "unknown" }),
    "a check newly required": () => github.control.required.push("contributors"),
    "another base": () => Object.assign(pull, { base: "next", updated: moved() }),
    "a draft": () => Object.assign(pull, { draft: true, updated: moved() }),
    "a close": () => Object.assign(pull, { state: "closed", updated: moved() }),
    "a merge": () => Object.assign(pull, { state: "closed", merged: true, updated: moved() }),
    "left out": () => Object.assign(pull, { leftOut: true }),
    "over 50 suites": () => Object.assign(pull, { suites: 51 }),
    "a question refused": () => {
      refused = true;
    },
  };
  const { forge } = github;
  /** One pass as the quiet refresh makes it, and the REST requests it sent for the pull request. */
  const pass = async () => {
    const from = github.requests.length;
    const kept = (await forge.waitingPulls([PULL])).get(PULL);
    const read = await callsByWaitingPulls(async () => {
      const state = await forge.pull(PULL);
      const change = await forge.changeFor(BRANCH, { number: PULL });
      const checks = change && (await forge.checks(change));
      return { state, change, checks };
    }, kept);
    vi.setSystemTime(Date.now() + PASS_MS);
    const made = github.requests
      .slice(from)
      .filter(({ path }) => /\/pulls|\/commits\/|\/actions\//.test(path));
    return { ...read, made };
  };
  let workedOut = "unstable";
  /** What the record itself says a pass must answer. */
  const said = () => {
    const merge = pull.mergeState ?? "unstable";
    if (merge !== "unknown") workedOut = merge;
    const open = (pull.state ?? "open") === "open";
    const check = { null: "pending", failure: "failure", success: "success" }[
      String(run.conclusion) as "null"
    ];
    const missing = github.control.required.length > 0;
    return {
      state: expect.objectContaining({
        state: pull.state ?? "open",
        merged: pull.merged ?? false,
        headSha: run.head,
        base: pull.base ?? "main",
        title: pull.title ?? "Keep the round together",
        updatedAt: pull.updated ?? "2026-12-25T21:00:47Z",
        mergeableState: expect.toSatisfy(
          (state) => state === merge || (merge === "unknown" && state === workedOut),
        ),
      }),
      change: open ? expect.objectContaining({ headSha: run.head }) : null,
      checks: open
        ? [
            ["unit-tests", check],
            ...(pull.otherApp ? [["Vercel Agent Approval", pull.otherApp.conclusion]] : []),
            ...(github.control.statuses[run.head] ? [["Careful review", "failure"]] : []),
            ...(missing ? [["contributors", "neutral"]] : []),
            ...(run.conclusion ? [] : [["ci (run 1)", "pending"]]),
          ]
        : undefined,
    };
  };
  return { ...github, changes, pass, said, pull, run };
}

const KINDS = Object.keys(world().changes);
const PASSES = 5;

describe("the passes over a waiting pull request", () => {
  it.each(KINDS)(
    "say what GitHub says then, with %s before any of five passes and any second change",
    async (first) => {
      let cases = 0;
      for (let at = 0; at < PASSES; at++)
        for (let later = at; later < PASSES; later++)
          for (const second of later === at ? [undefined] : KINDS) {
            const w = world();
            for (let pass = 0; pass < PASSES; pass++) {
              if (pass === at) w.changes[first]?.();
              if (second && pass === later) w.changes[second]?.();
              const { state, change, checks } = await w.pass();
              const name = `pass ${pass}: ${first} at ${at}, ${second} at ${later}`;
              expect(
                { state, change, checks: checks?.items.map((c) => [c.name, c.state]) },
                name,
              ).toEqual(w.said());
            }
            cases += 1;
          }
      expect(cases).toBe(PASSES + (KINDS.length * PASSES * (PASSES - 1)) / 2);
    },
  );

  it("send nothing but the question once two passes have read an unchanged one whole", async () => {
    const w = world();
    expect((await w.pass()).made).not.toEqual([]);
    expect((await w.pass()).made).not.toEqual([]);
    for (let quiet = 0; quiet < 3; quiet++) expect((await w.pass()).made).toEqual([]);
    w.changes["a merge state not worked out yet"]?.();
    expect((await w.pass()).made).toEqual([]);
    w.changes["a comment"]?.();
    expect((await w.pass()).made).not.toEqual([]);
  });

  it("say it is clean the pass after GitHub's own page does, when its first answer lagged", async () => {
    const w = world();
    for (let pass = 0; pass < 3; pass++) await w.pass();
    Object.assign(w.pull, { mergeState: "clean", restMergeState: "blocked" });
    expect((await w.pass()).state.mergeableState).toBe("blocked");
    delete w.pull.restMergeState;
    for (let pass = 0; pass < 2; pass++)
      expect((await w.pass()).state.mergeableState).toBe("clean");
  });

  it("read one with more check suites than the question lists whole every time", async () => {
    const w = world();
    w.changes["over 50 suites"]?.();
    for (let pass = 0; pass < 4; pass++) expect((await w.pass()).made).not.toEqual([]);
  });

  it("read one whose other app has more checks than the question lists whole every time", async () => {
    const w = world();
    w.changes["another app's check passed"]?.();
    Object.assign(w.pull, { otherChecks: 51 });
    for (let pass = 0; pass < 4; pass++) expect((await w.pass()).made).not.toEqual([]);
  });

  it("send nothing but the questions for an unchanged one with another app's check", async () => {
    const w = world();
    w.changes["another app's check passed"]?.();
    for (let pass = 0; pass < 2; pass++) await w.pass();
    const from = w.requests.length;
    expect((await w.pass()).made).toEqual([]);
    expect(w.requests.slice(from).filter(({ path }) => path === "/graphql")).toHaveLength(2);
  });

  it("read an unchanged one whole again after six hours", async () => {
    const w = world();
    for (let pass = 0; pass < 3; pass++) await w.pass();
    vi.setSystemTime(START + PASS_MS + WHOLE_READ_EVERY_MS);
    expect((await w.pass()).made).not.toEqual([]);
    expect((await w.pass()).made).toEqual([]);
  });

  it("ask about 130 in five requests, each once", async () => {
    const w = world();
    const numbers = Array.from({ length: 130 }, (_, at) => 2_000 + at);
    await w.forge.waitingPulls(numbers);
    const asked = w.requests.filter(({ path }) => path === "/graphql");
    expect(asked).toHaveLength(5);
    const named = asked.flatMap(({ body }) => [...body.matchAll(/number: (\d+)/g)]);
    expect(named.map(([, number]) => Number(number)).sort()).toEqual(numbers);
  });

  it("answer nobody else from what they kept", async () => {
    const w = world();
    for (let pass = 0; pass < 3; pass++) await w.pass();
    const from = w.requests.length;
    await w.forge.pull(PULL);
    expect(w.requests.slice(from).map(({ path }) => path)).toEqual([
      `/repos/acme/meter/pulls/${PULL}`,
    ]);
  });
});
