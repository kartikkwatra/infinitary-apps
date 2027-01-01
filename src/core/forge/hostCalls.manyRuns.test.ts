import { expect, it } from "vitest";
import { HourlyLimit } from "../../../tests/helpers/hourlyLimit";
import { CREATED, watchedGitHub, watchedRun } from "../../../tests/helpers/watchedGitHub";
import { workflowService } from "../../../tests/helpers/workflowReader";
import { runHeading } from "../axi/appToolAnswers";
import type { TaskService } from "../tasks/taskService";
import { HostCalls, readingRuns } from "./hostCalls";
import type { ConditionalGets } from "./providers/github/conditionalGets";

/**
 * INF-21726's approved plan, where INF-21725 reads up to 50 runs in one
 * request: past 4,000 calls of GitHub's hour a task that has read more than
 * 100 finished runs or logs waits before it reads another, read together or
 * alone, while its own runs and those it already read go on.
 */

const FIRST = 51_849_533;
const OWN = FIRST + 900;
const HELD = "finished runs and logs on this count";
const ids = (from: number, many: number) => Array.from({ length: many }, (_, at) => from + at);

function world({ going = false } = {}) {
  const now = Date.parse("2026-12-28T13:40:00Z");
  const run = (id: number) =>
    watchedRun(id, {
      head: "1fe170f8670d1c5b8f4c2f0f1d4c9a6be2d50a11",
      branch: "main",
      ...(going && id < FIRST + 200 ? {} : { status: "completed", conclusion: "success" }),
      updated: CREATED,
    });
  const runs = [...ids(FIRST, 300), OWN].map(run);
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const github = watchedGitHub(
    () => runs,
    undefined,
    (fetcher) =>
      calls.hearing(
        "github",
        () => "github.com",
        "https://api.github.com",
        fetcher,
        (fetcher as ConditionalGets).settled,
      ),
  );
  const rest = new HourlyLimit(15_000, () => now, "core");
  const graphql = new HourlyLimit(5000, () => now, "graphql");
  github.control.limits = { rest, graphql, points: () => 1 };
  const tasks = {
    get: (id: string) => ({
      id,
      repoId: "r",
      worktreeDir: "/unused",
      status: "merged",
      delivery: { ownRuns: [OWN] },
    }),
  } as unknown as TaskService;
  const service = workflowService(() => github.forge, tasks);
  return {
    ...github,
    graphql,
    read: (runId: number[]) => service.read("t", { runId }),
    /** The rest of the account's use, heard with another project read. */
    othersTo: async (used: number) => {
      rest.others(used - rest.used);
      await github.forge.api.call("GET", "/repos/acme/meter/pulls");
      github.requests.length = 0;
    },
  };
}

it("holds a new finished run in a read of many past 4,000 calls, and answers the task's own and those already read", async () => {
  const { read, othersTo, requests } = world();
  for (const from of [0, 50]) await read(ids(FIRST + from, 50));
  await othersTo(4100);
  // It has read 100, not more, so one more read of many goes.
  expect(await read(ids(FIRST + 100, 50))).not.toContain(HELD);
  requests.length = 0;

  const answer = await read([FIRST, FIRST + 200, FIRST + 201, OWN]);
  const about = (id: number) =>
    answer.slice(answer.indexOf(runHeading(id))).split("\n\n")[0] as string;
  for (const id of [FIRST + 200, FIRST + 201]) expect(about(id)).toContain(HELD);
  for (const id of [FIRST, OWN]) expect(about(id)).toContain("completed");
  // Neither held run, nor the request that would have named it, was sent.
  const sent = requests.map(({ method, path }) => `${method} ${path}`).join("\n");
  expect(sent).not.toContain("graphql");
  expect(sent).not.toContain(String(FIRST + 200));

  // Runs it already read still go in one request.
  requests.length = 0;
  expect(await read(ids(FIRST, 50))).not.toContain(HELD);
  expect(requests.map(({ path }) => path)).toEqual(["/graphql"]);
});

it("counts no run of a read of many that has not finished", async () => {
  const { read, othersTo, graphql } = world({ going: true });
  for (const from of [0, 50, 100]) await read(ids(FIRST + from, 50));
  await othersTo(4100);
  // GraphQL's own count is past the line too, which the next read of many hears.
  graphql.others(4100);
  await read([FIRST, FIRST + 1]);
  expect(await read([FIRST + 200, FIRST + 201])).not.toContain(HELD);
});

it("asks before a GitHub server's GraphQL request, which is not under its REST address", async () => {
  const now = Date.parse("2026-12-28T13:40:00Z");
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const hour = new HourlyLimit(5000, () => now, "core");
  const sent: string[] = [];
  const send = calls.hearing(
    "github",
    () => "github.example.com",
    "https://github.example.com/api/v3",
    (async (address: string) => {
      sent.push(address);
      hour.spend(1);
      return Response.json({}, { headers: hour.headers() });
    }) as typeof fetch,
  );
  const read = (items: string[], address: string) =>
    readingRuns({ caller: "t", place: "GitHub", items }, async () => {
      await send(`https://github.example.com/api/${address}`);
      return { value: undefined, finished: items };
    });
  await read(ids(1, 101).map(String), "v3/repos/acme/meter/actions/runs/1");
  hour.others(4000);
  await send("https://github.example.com/api/v3/repos/acme/meter/pulls");
  sent.length = 0;
  await expect(read(["102"], "graphql")).rejects.toThrow(HELD);
  expect(sent).toEqual([]);
});
