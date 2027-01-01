import { describe, expect, it } from "vitest";
import {
  CREATED,
  type WatchedJob,
  type WatchedRunFixture,
  watchedGitHub,
  watchedRun,
} from "../../../../../tests/helpers/watchedGitHub";
import { workflowReader, workflowService } from "../../../../../tests/helpers/workflowReader";
import { runHeading } from "../../../axi/appToolAnswers";
import { openInMemoryDatabase } from "../../../storage/db";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { seedProject } from "../../../workspace/seedProject";
import type { Forge } from "../../forge";

/**
 * INF-18531's approved plan, part read-together: "read up to 50 finished runs
 * in one request, and a log for one call", where "anything GitHub does not
 * answer whole falls back to the REST reads". Its rule: every run in a read
 * of several is answered exactly as its own single read answers it, whatever
 * GitHub leaves out. Every pair of the shapes below, in both orders, is read
 * by the real reader with its batched request answered, failed, and refused
 * for GraphQL's own rate limit.
 */
const HEAD = "1fe170f8670d1c5b8f4c2f0f1d4c9a6be2d50a11";
const ended = "2026-12-25T21:19:22Z";
const SIGN_IN = "github.com 583231 1";

const job = (id: number, name: string, over: Partial<WatchedJob> = {}): WatchedJob => ({
  id,
  name,
  status: "completed",
  conclusion: "success",
  started: CREATED,
  completed: ended,
  ...over,
});
const failure = { conclusion: "failure", failedStep: "Typecheck" };

/** A finished run of two jobs, the second failed, each job's number from its run's. */
const finished = (id: number, over: Partial<WatchedRunFixture> = {}): WatchedRunFixture =>
  watchedRun(id, {
    head: HEAD,
    branch: "inf/keep-the-round-together",
    status: "completed",
    conclusion: "failure",
    updated: ended,
    jobs: [job(id * 10 + 1, "linux-checks"), job(id * 10 + 2, "unit-tests", failure)],
    ...over,
  });

/** What GitHub may hold or say of one run, and whether the batched request answers it whole. */
const SHAPES: Record<string, { together: boolean; run: (id: number) => WatchedRunFixture[] }> = {
  whole: { together: true, run: (id) => [finished(id)] },
  rerun: { together: true, run: (id) => [finished(id, { attempt: 3 })] },
  "without a job": { together: true, run: (id) => [finished(id, { jobs: [] })] },
  "still going": {
    together: false,
    run: (id) => [
      finished(id, {
        status: "in_progress",
        conclusion: null,
        jobs: [
          job(id * 10 + 1, "linux-checks", {
            status: "in_progress",
            conclusion: null,
            completed: null,
          }),
        ],
      }),
    ],
  },
  "unknown to GitHub": { together: false, run: () => [] },
  "left out": { together: false, run: (id) => [finished(id, { leftOut: true })] },
  "answered as another run": {
    together: false,
    run: (id) => [finished(id, { answeredAs: id + 1 })],
  },
  "past a page of jobs": { together: false, run: (id) => [finished(id, { total: 101 })] },
  "attempts that differ": {
    together: false,
    run: (id) => [finished(id, { attempt: 2, every: 3 })],
  },
  "a check that is no job": {
    together: false,
    run: (id) => [
      finished(id, {
        jobs: [job(id * 10 + 1, "linux-checks"), job(id * 10 + 2, "coverage", { notAJob: true })],
      }),
    ],
  },
  "failed steps cut short": {
    together: false,
    run: (id) => [
      finished(id, { jobs: [job(id * 10 + 1, "unit-tests", { ...failure, steps: 101 })] }),
    ],
  },
  "past ten failed jobs": {
    together: false,
    run: (id) => [
      finished(id, {
        jobs: Array.from({ length: 11 }, (_, at) => job(id * 100 + at, `shard ${at}`, failure)),
      }),
    ],
  },
};
const NAMES = Object.keys(SHAPES);
const FIRST = 51_849_533;
const SECOND = 51_849_999;

/** Each run's section of a read of several, whole. */
function sections(answer: string, ids: readonly number[]): string[] {
  const starts = ids.map((id) => answer.indexOf(`${runHeading(id)}\n`));
  expect(starts.every((at, i) => at >= 0 && at > (starts[i - 1] ?? -1))).toBe(true);
  return ids.map((id, i) =>
    answer.slice((starts[i] as number) + runHeading(id).length + 1, starts[i + 1]).trimEnd(),
  );
}

const LIMITED = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1766698000" };
/** How GitHub may turn down the batched request whole; GraphQL says its limit in a 200. */
const REFUSALS: Record<string, (() => Response) | undefined> = {
  no: undefined,
  "a failure": () => new Response("Bad Gateway", { status: 502 }),
  "its rate limit": () =>
    Response.json(
      { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }] },
      { headers: LIMITED },
    ),
};
const restLimited = () =>
  Response.json(
    { message: "API rate limit exceeded for user ID 1." },
    { status: 403, headers: LIMITED },
  );

describe("several runs read together", () => {
  it("answer each run as its own read does, over every pair of shapes and a refused request", async () => {
    let tried = 0;
    for (const first of NAMES)
      for (const second of NAMES)
        for (const [how, refused] of Object.entries(REFUSALS)) {
          const ids = [FIRST, SECOND];
          const shapes = [SHAPES[first], SHAPES[second]] as (typeof SHAPES)[string][];
          const runs = shapes.flatMap((shape, i) => shape.run(ids[i] as number));
          const together = watchedGitHub(() => runs);
          const alone = watchedGitHub(() => runs);
          if (refused)
            together.control.refuse = (_method, path) =>
              path === "/graphql" ? refused() : undefined;
          const which = `${first}, ${second}, refused: ${how}`;

          const answer = await workflowReader(() => together.forge)({ runId: ids });
          const single = workflowReader(() => alone.forge);
          const expected = [];
          for (const id of ids) expected.push(await single({ runId: id }));
          expect(sections(answer, ids), which).toEqual(expected);

          const listedAlone = together.requests.filter(({ path }) => path.includes("/jobs?"));
          const byRest = ids.filter(
            (_, i) =>
              (refused || !shapes[i]?.together) && shapes[i] !== SHAPES["unknown to GitHub"],
          );
          expect(listedAlone.map(({ path }) => Number(path.split("/")[6])).sort(), which).toEqual(
            byRest,
          );
          tried++;
        }
    expect(tried).toBe(432);
  });

  it.each([
    ["whole", 0],
    // GitHub's list of 40 real runs was 594 KB, past the 256 KiB one answer holds.
    ["past one answer's length", 12_000],
  ])(
    "cost one GraphQL request and no counted REST call for 50 runs a list named (%s)",
    async (_, extra) => {
      const runs = Array.from({ length: 50 }, (_, at) => finished(FIRST + at));
      const { forge, requests, control } = watchedGitHub(() => runs);
      const list = "/repos/acme/meter/actions/runs?status=completed&per_page=50";
      const listed = await watchedGitHub(() => runs).forge.api.call("GET", list);
      const { workflow_runs } = JSON.parse(listed.body);
      control.refuse = (_method, path) =>
        path === list && extra > 0
          ? Response.json({
              workflow_runs: workflow_runs.map((run: object) => ({
                ...run,
                head_commit: { message: "x".repeat(extra) },
              })),
            })
          : undefined;
      const listing = forge.api.call("GET", list);
      if (extra > 0) await expect(listing).rejects.toThrow("256 KiB read limit");
      else await listing;
      requests.length = 0;

      const ids = runs.map(({ id }) => id);
      const answer = await workflowReader(() => forge)({ runId: ids });
      expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /graphql"]);
      const single = workflowReader(() => watchedGitHub(() => runs).forge);
      expect(sections(answer, ids)).toEqual(
        await Promise.all(ids.map((id) => single({ runId: id }))),
      );
    },
  );

  it("stop at GitHub's rate limit, naming its words for each run it could not read", async () => {
    const runs = Array.from({ length: 12 }, (_, at) => finished(FIRST + at, { leftOut: true }));
    const { forge, requests, control } = watchedGitHub(() => runs);
    control.refuse = (method) => (method === "GET" ? restLimited() : undefined);
    const ids = runs.map(({ id }) => id);
    const answer = await workflowReader(() => forge)({ runId: ids });
    for (const section of sections(answer, ids)) expect(section).toMatch(/rate limit/i);
    // Five runs at once were already asked for when the first refusal came.
    expect(requests.filter(({ method }) => method === "GET")).toHaveLength(5);
  });

  it("keep each run read before GitHub's rate limit, giving the others its words", async () => {
    const runs = Array.from({ length: 50 }, (_, at) => finished(FIRST + at));
    const { forge, requests, control } = watchedGitHub(() => runs);
    let left = 4;
    control.refuse = (method) => (method === "GET" && left-- <= 0 ? restLimited() : undefined);
    const ids = runs.map(({ id }) => id);
    const shown = sections(await workflowReader(() => forge)({ runId: ids }), ids);
    const single = workflowReader(() => watchedGitHub(() => runs).forge);
    expect(shown.slice(0, 4)).toEqual(
      await Promise.all(ids.slice(0, 4).map((id) => single({ runId: id }))),
    );
    for (const section of shown.slice(4)) expect(section).toMatch(/rate limit/i);
    // Ten facts were asked for at once when the first refusal came, then five runs alone.
    expect(requests.filter(({ method }) => method === "GET")).toHaveLength(15);
  });

  it("name the runs past the answer's length and keep the watch on each", async () => {
    // 50 runs of 100 jobs with a matrix's long names pass 400,000 characters.
    const matrix = "end-to-end (ubuntu-24.04-arm, node 24, storage threads, saved-data upgrade)";
    const runs = Array.from({ length: 50 }, (_, at) =>
      finished(FIRST + at, {
        jobs: Array.from({ length: 100 }, (_, n) => job((FIRST + at) * 100 + n, `${matrix} ${n}`)),
      }),
    );
    const db = openInMemoryDatabase();
    seedProject(db, { id: "r", name: "meter", path: "/unused", delivery: "direct-pr", addedAt: 1 });
    const tasks = new TaskService({
      db,
      repos: { get: () => ({ delivery: "direct-pr" as const }) },
      now: () => Date.parse(ended),
      strict: true,
    });
    seedTask(tasks, {
      id: "t",
      title: "Read the week's runs",
      repoId: "r",
      status: "running",
      worktreeDir: "/unused",
      branch: "inf/read-the-runs",
    });
    const service = workflowService(() => watchedGitHub(() => runs).forge, tasks);
    const ids = runs.map(({ id }) => id);
    const last = ids.at(-1) as number;
    service.watchStarted("t", FIRST);
    service.watchStarted("t", last);

    const answer = await service.read("t", { runId: ids });
    const [shown, named] = answer.split(
      "\n\nNot shown, past this answer's length; read them again: ",
    );
    const left = (named as string).split(", ").map(Number);
    expect(left).toEqual(ids.slice(-left.length));
    expect(ids.filter((id) => shown?.includes(`${runHeading(id)}\n`))).toEqual(
      ids.slice(0, -left.length),
    );
    expect(tasks.get("t")?.delivery?.runWatches?.map(({ runId }) => runId)).toEqual([last]);
  });

  it("refuse a job's log for several runs, naming the read that passes", async () => {
    const { forge, requests } = watchedGitHub(() => [finished(FIRST), finished(SECOND)]);
    const answer = await workflowReader(() => forge)({
      runId: [FIRST, SECOND],
      jobId: FIRST * 10 + 1,
    });
    expect(answer).toContain("For a job's log give its one runId with jobId.");
    expect(requests).toEqual([]);
  });
});

/**
 * The same plan's second rule: a job's log is answered only under the run
 * whose own list named it, and as the ordinary reads answer it for that
 * sign-in. Every order of up to four events runs on the real reader; each
 * log is compared with one from a client that knows nothing.
 */
describe("a log of a finished job already listed", () => {
  const OTHER_SIGN_IN = "github.com 7310442 1";
  const EVENTS = ["read together", "read alone", "other reads", "log", "other's log", "rerun"];

  /** The ordinary reads' answers, each read once: the project's state is the same after as many reruns. */
  const ordinary = new Map<string, Promise<string>>();

  function world() {
    let runs = [finished(FIRST), finished(SECOND)];
    const github = watchedGitHub(() => runs);
    // The home sets the stamp on the client itself; these readers take turns with one client.
    const as = (signIn: string) => {
      (github.forge as Forge).signInStamp = () => signIn;
      return github.forge;
    };
    return {
      github,
      mine: workflowReader(() => as(SIGN_IN)),
      others: workflowReader(() => as(OTHER_SIGN_IN)),
      cold: (asked: { runId: number; jobId: number }) => {
        const key = [runs[0]?.attempt, asked.runId, asked.jobId].join();
        const read =
          ordinary.get(key) ?? workflowReader(() => watchedGitHub(() => runs).forge)(asked);
        ordinary.set(key, read);
        return read;
      },
      rerun: async () => {
        await github.forge.api.call("POST", `/repos/acme/meter/actions/runs/${FIRST}/rerun`);
        // A rerun lists every job again under a new number.
        const attempt = (runs[0]?.attempt ?? 1) + 1;
        runs = [
          finished(FIRST, {
            attempt,
            jobs: [job(FIRST * 100 + attempt, "linux-checks", failure)],
            earlier: runs[0]?.jobs,
          }),
          finished(SECOND),
        ];
      },
      jobNow: () => runs[0]?.jobs[0]?.id as number,
      jobBefore: () => (runs[0]?.earlier ?? runs[0]?.jobs)?.[0]?.id as number,
    };
  }

  // After a file that builds hundreds of whole apps in the same worker, this takes seven times as long.
  it("is the log the ordinary reads give, in every order of reads, sign-ins and reruns", async () => {
    const orders = (length: number): string[][] =>
      length === 0 ? [[]] : orders(length - 1).flatMap((rest) => EVENTS.map((e) => [...rest, e]));
    for (const order of orders(4)) {
      const w = world();
      const ids = { runId: [FIRST, SECOND] };
      for (const event of order) {
        if (event === "read together") await w.mine(ids);
        else if (event === "read alone") await w.mine({ runId: FIRST });
        else if (event === "other reads") await w.others(ids);
        else if (event === "rerun") await w.rerun();
        else {
          const read = event === "log" ? w.mine : w.others;
          // The job listed before a rerun goes first: any read of the newer one hears of the rerun.
          for (const jobId of new Set([w.jobBefore(), w.jobNow()])) {
            const asked = { runId: FIRST, jobId };
            expect(await read(asked), order.join(", ")).toBe(await w.cold(asked));
          }
        }
      }
      const foreign = { runId: SECOND, jobId: w.jobNow() };
      const refused = await w.mine(foreign);
      expect(refused, order.join(", ")).toBe(await w.cold(foreign));
      expect(refused).toContain("The job belongs to a different workflow run.");
    }
  }, 60_000);

  // Past a rerun the run is read again, which GitHub does not count while unchanged, then the job.
  it.each([
    ["starting a workflow", "/workflows/ci.yml/dispatches", 1],
    ["cancelling another run", `/runs/${SECOND}/cancel`, 1],
    ["rerunning its run's failed jobs", `/runs/${FIRST}/rerun-failed-jobs`, 2],
    ["rerunning another of its jobs", `/jobs/${FIRST * 10 + 1}/rerun`, 2],
  ])("after %s takes as many calls as it must", async (_, path, calls) => {
    const { github, mine } = world();
    await mine({ runId: [FIRST, SECOND] });
    await github.forge.api.call("POST", `/repos/acme/meter/actions${path}`);
    github.requests.length = 0;
    await mine({ runId: FIRST, jobId: FIRST * 10 + 2 });
    expect(github.requests.filter(({ counted }) => counted)).toHaveLength(calls);
  });

  it("costs its download alone, for this sign-in only", async () => {
    const { github, mine, others } = world();
    await mine({ runId: [FIRST, SECOND] });
    const counted = () => github.requests.filter((request) => request.counted);
    const paths = () => counted().map(({ path }) => path.replace("/repos/acme/meter/actions", ""));

    github.requests.length = 0;
    await mine({ runId: FIRST, jobId: FIRST * 10 + 1 });
    await mine({ runId: FIRST, jobId: FIRST * 10 + 2 });
    expect(paths()).toEqual([`/jobs/${FIRST * 10 + 1}/logs`, `/jobs/${FIRST * 10 + 2}/logs`]);

    github.requests.length = 0;
    await others({ runId: SECOND, jobId: SECOND * 10 + 1 });
    expect(
      github.requests.map(({ path }) => path.replace("/repos/acme/meter/actions", "")),
    ).toEqual(expect.arrayContaining([`/runs/${SECOND}`, `/jobs/${SECOND * 10 + 1}`]));
  });
});
