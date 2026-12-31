/**
 * The real gateway over the home's own forge wiring (`startHomeForges`),
 * sharing what each host's answers say is left (INF-18500's approved plan,
 * part 3; docs/forge.md, "Sharing the calls that are left"). Only the hosts
 * are stand-ins: each counts its calls and names them in the headers that
 * host documents.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostCapabilities } from "@core/host";
import type { IntegrationAsk } from "@shared/writeAsk";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import {
  forgeHostIntegration,
  IntegrationSettingsStore,
  IntegrationsService,
} from "../integrations";
import { integrationGateway } from "../integrations/integrationGateway";
import { GithubGatewayService } from "../orchestrator/githubGateway";
import { RunWatcher } from "../orchestrator/runWatch";
import { WorkflowEvidenceService } from "../orchestrator/workflowEvidence";
import { ownRunsWith } from "../tasks/ownRuns";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { callsByBatchLine } from "./callOwners";
import { startHomeForges } from "./homeForges";
import { forRound } from "./hostCalls";

fakeCrewTimersEachTest();

const MINUTE = 60_000;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Count = { used: number; limit: number; resetAt: number };

const secondsOf = (ms: number) => String(Math.floor(ms / 1000));

/**
 * GitHub's two REST counts, both named core, as INF-18500 read them live:
 * runs, jobs and issues on one, pull requests on the other. A read sent with
 * its tag is a 304 that counts nothing, and GraphQL has a count of its own.
 */
function github(counts: { runs: Count; pulls: Count; graphql: Count; search?: Count }) {
  return (path: string, init: RequestInit | undefined): Response => {
    const searched = path.startsWith("/search/") ? counts.search : undefined;
    const count =
      searched ??
      (path === "/graphql" ? counts.graphql : path.includes("/pulls") ? counts.pulls : counts.runs);
    const unchanged = new Headers(init?.headers).get("if-none-match") === '"one"';
    // The sign-in's own read comes before a test's count begins.
    if (!unchanged && path !== "/user") count.used += 1;
    const headers = {
      "Content-Type": "application/json",
      "x-ratelimit-limit": String(count.limit),
      "x-ratelimit-remaining": String(Math.max(0, count.limit - count.used)),
      "x-ratelimit-used": String(count.used),
      "x-ratelimit-reset": secondsOf(count.resetAt),
      "x-ratelimit-resource": searched ? "search" : path === "/graphql" ? "graphql" : "core",
      ...(path.endsWith("/labels") ? { etag: '"one"' } : {}),
    };
    if (unchanged) return new Response(null, { status: 304, headers });
    if (path === "/graphql")
      return new Response(JSON.stringify({ data: { viewer: { pullRequests: { nodes: [] } } } }), {
        headers,
      });
    if (path === "/user")
      return new Response(JSON.stringify({ login: "octo", id: 1 }), { headers });
    if (path.endsWith("/dispatches"))
      return new Response(JSON.stringify({ workflow_run_id: 39631227000 }), { headers });
    return new Response(JSON.stringify([{ number: 1 }]), { headers });
  };
}

const HOSTS = {
  github: {
    address: "github.example.com",
    key: "ghp_disposable_first_key_0001",
    env: "INFINITARY_GITHUB_ENTERPRISE_API_URL",
    api: "https://api.github.test",
    origin: "https://github.example.com/octo/meter.git",
  },
  gitlab: {
    address: "gitlab.com",
    key: "glpat-disposable_first_key",
    env: "INFINITARY_GITLAB_API_URL",
    api: "https://api.gitlab.test/api/v4",
    origin: "https://gitlab.com/octo/meter.git",
  },
  bitbucket: {
    address: "bitbucket.org",
    key: "ATATT3xFfGF0disposable_first-key=0A1B2C3D",
    env: "INFINITARY_BITBUCKET_API_URL",
    api: "https://api.bitbucket.test/2.0",
    origin: "https://bitbucket.org/octo/meter.git",
  },
} as const;

async function home(
  kind: keyof typeof HOSTS,
  answer: (path: string, init: RequestInit | undefined) => Response,
  tasks = 1,
) {
  const host = HOSTS[kind];
  vi.stubEnv(host.env, host.api);
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).slice(host.api.length).split("?")[0] ?? "";
      sent.push(`${init?.method ?? "GET"} ${path}`);
      return answer(path, init);
    }),
  );
  const ctx = setup(fakeCrewmate());
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Pick<HostCapabilities, "app">,
    paths: ctx.paths,
    repos: ctx.repos,
    push: () => {},
  });
  seedProject(ctx.db, {
    id: "repo-1",
    name: "meter",
    path: ctx.paths.fleetDir,
    origin: host.origin,
    addedAt: 1,
  });
  expect(
    await forges.signIns.signInWithKey({ kind, address: host.address, key: host.key }),
  ).toMatchObject({ ok: true });
  const ids = Array.from({ length: tasks }, (_, index) => `task-${index + 1}`);
  for (const id of ids)
    seedTask(ctx.tasks, {
      id,
      title: "Fix",
      status: "idle",
      repoId: "repo-1",
      branch: `fm/${id}`,
      worktreeDir: ctx.paths.fleetDir,
    });
  const gateway = new GithubGatewayService({
    tasks: ctx.tasks,
    repos: ctx.repos,
    forgeFor: forges.forgeFor,
    accountForge: forges.accountForge,
    readChecks: async () => "",
    now: Date.now,
    sleep: async () => {},
  });
  const evidence = new WorkflowEvidenceService({
    tasks: ctx.tasks,
    repos: ctx.repos,
    forgeFor: forges.forgeFor,
    now: Date.now,
  });
  /** One task's read of a run, or of a job's log; whether it was answered, and the words that came back. */
  const readRun = async (task: string, runId: number, jobId?: number) => {
    const before = sent.length;
    const text = await evidence.read(task, { runId, ...(jobId === undefined ? {} : { jobId }) });
    return {
      sent: sent.length - before,
      held: text.includes("finished runs and logs on this count"),
      answered: !text.startsWith("Cannot read workflow evidence"),
      text,
    };
  };
  sent.length = 0;
  /** One read; whether it reached the host, and the words that came back. */
  const read = async (task: string, path: string) => {
    const before = sent.length;
    const text = await gateway.read(task, { path });
    return { went: sent.length > before, text };
  };
  const callsLog = () => readFileSync(join(ctx.paths.forgesDir, "calls.log"), "utf8");
  return { ctx, gateway, forges, ids, sent, read, evidence, readRun, callsLog };
}

const AT = "github.example.com";
const RUNS = "/repos/octo/meter/actions/runs";
const PULLS = "/repos/octo/meter/pulls";
const count = (used: number, minutesLeft: number, limit = 5000): Count => ({
  used,
  limit,
  resetAt: (Math.floor(Date.now() / 1000) + minutesLeft * 60) * 1000,
});

it("lets one task alone make 1,000 calls of a 5,000 hour with no stop", async () => {
  const { read } = await home(
    "github",
    github({ runs: count(0, 60), pulls: count(0, 60), graphql: count(0, 60) }),
  );
  let went = 0;
  for (let call = 0; call < 1000; call++) if ((await read("task-1", RUNS)).went) went += 1;
  expect(went).toBe(1000);
});

it("gives each of sixty tasks headed past the limit an even share, and keeps the last tenth", async () => {
  const counts = { runs: count(4080, 50), pulls: count(300, 40), graphql: count(0, 60) };
  const { read, ids, gateway, sent } = await home("github", github(counts), 60);
  // Sixty tasks calling, headed past 5,000 with 420 calls left under the last tenth.
  for (const id of ids) await read(id, RUNS);
  expect(counts.runs.used).toBe(4140);
  const went = new Map(ids.map((id) => [id, 0]));
  let refusal = "";
  // The first task asks fifty times before any other asks once more.
  for (const id of ids)
    for (let call = 0; call < (id === "task-1" ? 50 : 10); call++) {
      const answer = await read(id, RUNS);
      if (answer.went) went.set(id, (went.get(id) ?? 0) + 1);
      else refusal ||= answer.text;
    }
  // 360 calls among 60 tasks are 6 each, whoever asks first or most often.
  expect([...went.values()].every((calls) => calls >= 5 && calls <= 7)).toBe(true);
  expect(counts.runs.used).toBe(4500);
  expect(refusal).toContain("you have had your share");
  expect(refusal).toContain(`Calls return at ${new Date(counts.runs.resetAt).toISOString()}`);

  // The hour's last tenth: a task's read waits, and a check still starts.
  expect((await read("task-1", RUNS)).text).toContain("the last tenth is kept");
  sent.length = 0;
  const started = await gateway.write("task-1", {
    method: "POST",
    path: "/repos/octo/meter/actions/workflows/verify.yml/dispatches",
    body: '{"ref":"fm/task-1","return_run_details":true}',
  });
  expect(started).toContain('"status": 200');
  expect(sent).toEqual(["POST /repos/octo/meter/actions/workflows/verify.yml/dispatches"]);

  // The other count, also named core, has room and stops nobody.
  await read("task-1", PULLS);
  expect((await read("task-1", PULLS)).went).toBe(true);

  // The hour ends: calls return at the time the refusal named.
  vi.setSystemTime(counts.runs.resetAt + 1000);
  Object.assign(counts.runs, count(0, 60));
  expect((await read("task-1", RUNS)).went).toBe(true);
});

it("sends a panel's read in the last tenth, while the first mate's own read waits", async () => {
  const counts = { runs: count(4600, 50), pulls: count(0, 60), graphql: count(0, 60) };
  const { gateway, read, sent } = await home("github", github(counts));
  // The first answer places the path on the count that has run low.
  await read("task-1", RUNS);
  sent.length = 0;
  expect(await gateway.readAsSeat({ path: RUNS }, AT)).toContain("the last tenth is kept");
  expect(sent).toEqual([]);
  await gateway.readAsPanel("installed:pr-checks", { path: RUNS }, AT);
  expect(sent).toEqual([`GET ${RUNS}`]);
});

const comment = (repo: string) => ({
  method: "POST" as const,
  path: `/repos/octo/${repo}/issues/1/comments`,
  body: '{"body":"Done."}',
});

/** A home in the hour's last tenth, where a comment or a read with no click waits, with the connection's approval cards. */
async function lastTenth() {
  const counts = { runs: count(4600, 50), pulls: count(0, 60), graphql: count(0, 60) };
  const { ctx, gateway, forges, sent } = await home("github", github(counts));
  const firstmateAsks: IntegrationAsk[] = [];
  const { delivery } = ctx.tasks;
  const integrations = new IntegrationsService({
    bindings: [
      forgeHostIntegration("github-enterprise", {
        signIns: forges.signIns,
        // The app's own wiring (`startHomeIntegrations`).
        gateway: (host) => integrationGateway(gateway, host),
      }),
    ],
    store: new IntegrationSettingsStore(join(ctx.paths.fleetDir, "integration-settings")),
    asks: {
      keep: (taskId, ask) => delivery.keepWriteAsk(taskId, ask),
      keepForFirstmate: (ask) => {
        firstmateAsks.push(ask);
        return `integration-ask-${ask.id}`;
      },
      take: (taskId, askId) => delivery.takeWriteAsk(taskId, askId),
      record: (taskId, askId, outcome) => delivery.recordWriteAskOutcome(taskId, askId, outcome),
    },
  });
  // The first answers place comments and runs on the count that has run low.
  await gateway.write("task-1", comment("meter"));
  await gateway.read("task-1", { path: RUNS });
  sent.length = 0;
  expect(await gateway.write("task-1", comment("meter"))).toContain("the last tenth is kept");
  await expect(gateway.writeAsSeat(comment("meter"), AT)).rejects.toThrow("the last tenth is kept");
  expect(await gateway.read("task-1", { path: RUNS })).toContain("the last tenth is kept");
  // A task with no project has no github_read of its own for this host, so its read asks.
  seedTask(ctx.tasks, { id: "task-2", title: "Answer", status: "idle" });
  const newestAsk = (id = "task-1") => ctx.tasks.get(id)?.delivery?.writeAsks?.at(-1)?.id ?? "";
  const row = integrations.view().integrations[0]?.id ?? "";
  return { gateway, integrations, row, firstmateAsks, newestAsk, sent };
}

// INF-18690: a click passes through each of these doors, so each keeps its word that one was made.
it("sends a kept write the captain clicks in the last tenth", async () => {
  const { gateway, newestAsk, sent } = await lastTenth();
  await gateway.write("task-1", comment("gauge"));
  expect(sent).toEqual([]);
  expect(await gateway.sendAsk("task-1", newestAsk())).toMatchObject({ ok: true });
  expect(sent).toEqual([`POST ${comment("gauge").path}`]);
});

it("sends a task's integration call the captain clicks in the last tenth", async () => {
  const { integrations, row, newestAsk, sent } = await lastTenth();
  const crew = integrations.forTask("task-1");
  await crew.call(row, "write", comment("gauge"), undefined, "To answer the issue.");
  expect(sent).toEqual([]);
  expect(await integrations.sendAsk("task-1", newestAsk())).toMatchObject({ ok: true });
  expect(sent).toEqual([`POST ${comment("gauge").path}`]);
});

it("sends the first mate's integration call the captain clicks in the last tenth", async () => {
  const { integrations, row, firstmateAsks, sent } = await lastTenth();
  const why = "To answer the issue.";
  await integrations.call({ kind: "firstmate" }, row, "write", comment("gauge"), why);
  expect(sent).toEqual([]);
  const [ask] = firstmateAsks;
  if (!ask) throw new Error("the first mate's ask was not kept");
  expect(await integrations.sendTaken("", { ask })).toMatchObject({ ok: true });
  expect(sent).toEqual([`POST ${comment("gauge").path}`]);
});

it("sends a task's integration read the captain clicks in the last tenth", async () => {
  const { integrations, row, newestAsk, sent } = await lastTenth();
  const crew = integrations.forTask("task-2");
  await crew.call(row, "read", { path: RUNS }, undefined, "To see the runs.");
  expect(sent).toEqual([]);
  expect(await integrations.sendAsk("task-2", newestAsk("task-2"))).toMatchObject({ ok: true });
  expect(sent).toEqual([`GET ${RUNS}`]);
});

it("sends the first mate's integration read the captain clicks in the last tenth", async () => {
  const { integrations, row, firstmateAsks, sent } = await lastTenth();
  const why = "To see the runs.";
  await integrations.call({ kind: "firstmate" }, row, "read", { path: RUNS }, why);
  expect(sent).toEqual([]);
  const [ask] = firstmateAsks;
  if (!ask) throw new Error("the first mate's ask was not kept");
  expect(await integrations.sendTaken("", { ask })).toMatchObject({ ok: true });
  expect(sent).toEqual([`GET ${RUNS}`]);
});

it("starts and reruns a project's checks for the first mate in the last tenth, with no click", async () => {
  // INF-18690: the first mate has no project of its own, so its start is told by its path alone.
  const { gateway, sent } = await lastTenth();
  const dispatch = "/repos/octo/meter/actions/workflows/verify.yml/dispatches";
  const rerun = "/repos/octo/meter/actions/runs/39631227000/rerun";
  const starts = [
    { method: "POST" as const, path: dispatch, body: '{"ref":"main"}' },
    { method: "POST" as const, path: rerun },
  ];
  // Each twice: the first answer places its path on the low count.
  for (const start of [...starts, ...starts])
    expect(await gateway.writeAsSeat(start, AT)).toContain('"status": 200');
  expect(sent).toEqual([dispatch, rerun, dispatch, rerun].map((path) => `POST ${path}`));
});

it("hears a 304 and GraphQL, and keeps each hour's highest count per limit in the calls log", async () => {
  const search = count(4, 1, 30);
  const counts = { runs: count(10, 50), pulls: count(20, 40), graphql: count(30, 45), search };
  const { read, forges, callsLog } = await home("github", github(counts));
  const labels = "/repos/octo/meter/labels";
  await read("task-1", labels);
  // Other apps on the account use 900 calls, which the next 304 tells the app at no cost.
  counts.runs.used += 900;
  await read("task-1", labels);
  const high = counts.runs.used;
  await read("task-1", PULLS);
  await forges.changes();
  // Search counts by the minute: its busiest minute is the hour's one line.
  const hourEnds = new Date(Math.ceil(search.resetAt / (60 * MINUTE)) * 60 * MINUTE).toISOString();
  await read("task-1", "/search/issues");
  vi.setSystemTime(Date.now() + 61 * MINUTE);
  const ended = [counts.runs, counts.pulls, counts.graphql].map(({ resetAt }) =>
    new Date(resetAt).toISOString(),
  );
  Object.assign(counts.runs, count(0, 60));
  await read("task-1", RUNS);
  expect(high).toBe(911);
  expect(callsLog().trim().split("\n").sort()).toEqual(
    [
      `${ended[0]} github.example.com core: highest ${high} of 5000 in the hour; watches 0, waiting pull requests 0, batch line 0, other app work 0, tasks 1 (task-1 1), outside the app 910, answered free 1`,
      `${ended[1]} github.example.com core: highest 21 of 5000 in the hour; watches 0, waiting pull requests 0, batch line 0, other app work 0, tasks 1 (task-1 1), outside the app 20, answered free 0`,
      `${ended[2]} github.example.com graphql: highest 31 of 5000 in the hour; watches 0, waiting pull requests 0, batch line 0, other app work 1, tasks 0, outside the app 30, answered free 0`,
      `${hourEnds} github.example.com search: highest 5 of 30 in the hour; watches 0, waiting pull requests 0, batch line 0, other app work 0, tasks 1 (task-1 1), answered free 0`,
    ].sort(),
  );
});

it("tells a project's two counts apart on next pages that use its repository id", async () => {
  // INF-18690: GitHub's next page is /repositories/{id}/..., one shape for runs and another for pulls.
  const counts = { runs: count(4600, 50), pulls: count(0, 60), graphql: count(0, 60) };
  const { read } = await home("github", github(counts));
  await read("task-1", "/repositories/7701/pulls");
  await read("task-1", "/repositories/7701/actions");
  expect((await read("task-1", "/repositories/7701/pulls")).went).toBe(true);
  expect((await read("task-1", "/repositories/7701/actions")).text).toContain(
    "the last tenth is kept",
  );
});

it("shares a GitLab server's whole hour, though its limit header is scaled to a minute", async () => {
  // INF-18690: the server's default, 7,200 calls in 3,600 seconds, names a limit of 120.
  const hour = count(6000, 50, 7200);
  const { read } = await home("gitlab", (path) => {
    if (path !== "/user") hour.used += 1;
    return Response.json(path === "/user" ? { username: "octo", id: 1 } : [], {
      headers: {
        "RateLimit-Limit": String(hour.limit / 60),
        "RateLimit-Observed": String(hour.used),
        "RateLimit-Remaining": String(hour.limit - hour.used),
        "RateLimit-Reset": secondsOf(hour.resetAt),
        "RateLimit-Name": "throttle_authenticated_api",
      },
    });
  });
  const first = await read("task-1", "/projects");
  expect(JSON.parse(first.text)).toMatchObject({ rateLimit: { limit: 7200, remaining: 1199 } });
  let answer = first;
  while (answer.went) answer = await read("task-1", "/projects");
  // 90% of 7,200.
  expect(hour.used).toBe(6480);
});

it("shares GitLab's minute, and stops nobody on a server that names no limit", async () => {
  let named = true;
  const minute = count(1700, 1, 2000);
  const { read } = await home("gitlab", (path) => {
    minute.used += 1;
    return Response.json(path === "/user" ? { username: "octo", id: 1 } : [], {
      headers: named
        ? {
            "RateLimit-Limit": String(minute.limit),
            "RateLimit-Observed": String(minute.used),
            "RateLimit-Remaining": String(minute.limit - minute.used),
            "RateLimit-Reset": secondsOf(minute.resetAt),
            "RateLimit-Name": "throttle_authenticated_api",
          }
        : {},
    });
  });
  let answer = await read("task-1", "/projects");
  while (answer.went) answer = await read("task-1", "/projects");
  // 90% of 2,000, and the minute's own end as the time calls return.
  expect(minute.used).toBe(1800);
  expect(answer.text).toContain(`Calls return at ${new Date(minute.resetAt).toISOString()}`);
  vi.setSystemTime(minute.resetAt + 1000);
  named = false;
  for (let call = 0; call < 300; call++)
    expect((await read("task-1", "/projects")).went, `call ${call}`).toBe(true);
});

it("counts Bitbucket's calls itself, since it names the hour's limit alone, and takes its word that under a fifth is left", async () => {
  let used = 0;
  let near = false;
  const { read } = await home("bitbucket", (path) => {
    used += 1;
    return Response.json(path === "/user" ? { type: "user", nickname: "octo" } : { values: [] }, {
      headers: {
        "X-RateLimit-Limit": "1000",
        "X-RateLimit-Resource": "api-repository",
        ...(near ? { "X-RateLimit-NearLimit": "true" } : {}),
      },
    });
  });
  const path = "/repositories/octo/meter/refs/branches";
  const heardAt = Date.now();
  for (let call = 0; call < 5; call++) expect((await read("task-1", path)).went).toBe(true);
  near = true;
  used = 0;
  let answer = await read("task-1", path);
  while (answer.went) answer = await read("task-1", path);
  // At 800 of 1,000 with the first such answer, the task alone takes the 100 up to the last tenth.
  expect(used).toBe(101);
  // No reset is named, so calls return an hour after the first answer.
  expect(answer.text).toContain(`Calls return at ${new Date(heardAt + 60 * MINUTE).toISOString()}`);
});

/**
 * INF-21726, from the ask "what's the bottleneck causing our github rate
 * limits? can we reduce the load to avoid rate limit?" and its approved plan:
 * past 4,000 calls of GitHub's hour, a task that has read more than 100
 * finished runs or logs in it waits for the next one, and nobody else does.
 */

const HEAD = "a".repeat(40);
/** Runs from here on have not finished until a test ends them; a run's one job is numbered 100,000 past it. */
const GOING = 90_000;
type RunState = "going" | "passed" | "failed";
const jobOf = (run: number) => run + 100_000;

type BulkHost = {
  /** What the host counts to, and the count bulk reading waits from. */
  limit: number;
  waitsFrom: number;
  minutesLeft: number;
  answer: (path: string, state: RunState) => unknown;
  headers: (count: Count) => Record<string, string>;
  job: (run: number) => number;
  rawRun: (run: number) => string;
  other: string;
  start: { path: string; body: string };
  /** A comment on another project, which waits for the captain's click. */
  comment: { path: string; body: string };
};

const githubHeaders = (count: Count) => ({
  "x-ratelimit-limit": String(count.limit),
  "x-ratelimit-used": String(count.used),
  "x-ratelimit-remaining": String(count.limit - count.used),
  "x-ratelimit-reset": secondsOf(count.resetAt),
  "x-ratelimit-resource": "core",
});

function githubRunAnswer(path: string, reached: RunState): unknown {
  const state =
    reached === "going"
      ? { status: "in_progress", conclusion: null }
      : { status: "completed", conclusion: reached === "passed" ? "success" : "failure" };
  const id = Number(/(\d+)(?:\/jobs)?$/.exec(path)?.[1]);
  const shared = { head_sha: HEAD, run_attempt: 1, ...state };
  const job = (run: number) => ({ id: jobOf(run), run_id: run, name: "Tests", ...shared });
  if (path.endsWith("/jobs")) return { total_count: 1, jobs: [job(id)] };
  if (path.includes("/jobs/")) return job(id - 100_000);
  return { id, name: "Checks", head_branch: "main", html_url: `https://x.test/${id}`, ...shared };
}

const BULK_HOSTS: Record<keyof typeof HOSTS, BulkHost> = {
  // The app's sign-in may go on to 15,000, while other programs on the account stop at 5,000.
  github: {
    limit: 15_000,
    waitsFrom: 4000,
    minutesLeft: 50,
    answer: githubRunAnswer,
    headers: githubHeaders,
    job: jobOf,
    rawRun: (run) => `${RUNS}/${run}`,
    other: "/repos/octo/meter/issues",
    start: {
      path: "/repos/octo/meter/actions/workflows/verify.yml/dispatches",
      body: '{"ref":"fm/task-1","return_run_details":true}',
    },
    comment: { path: "/repos/octo/gauge/issues/1/comments", body: '{"body":"Done."}' },
  },
  gitlab: {
    limit: 2000,
    waitsFrom: 1600,
    minutesLeft: 1,
    answer: (path, state) => {
      const id = Number(/(\d+)(?:\/jobs)?$/.exec(path)?.[1]);
      const status = { going: "running", passed: "success", failed: "failed" }[state];
      const job = (run: number) => ({
        id: jobOf(run),
        name: "tests",
        status,
        pipeline: { id: run, sha: HEAD },
      });
      if (path.endsWith("/jobs")) return [job(id)];
      if (path.includes("/jobs/")) return job(id - 100_000);
      return path.includes("/pipelines/") ? { id, sha: HEAD, ref: "main", status } : [];
    },
    headers: (count) => ({
      "RateLimit-Limit": String(count.limit),
      "RateLimit-Observed": String(count.used),
      "RateLimit-Remaining": String(count.limit - count.used),
      "RateLimit-Reset": secondsOf(count.resetAt),
      "RateLimit-Name": "throttle_authenticated_api",
    }),
    job: jobOf,
    rawRun: (run) => `/projects/octo%2Fmeter/pipelines/${run}`,
    other: "/projects/octo%2Fmeter/issues",
    start: { path: "/projects/octo%2Fmeter/pipeline", body: '{"ref":"fm/task-1"}' },
    comment: { path: "/projects/octo%2Fgauge/issues/1/notes", body: '{"body":"Done."}' },
  },
  bitbucket: {
    // A paid workspace's limit, which Bitbucket scales up to this.
    limit: 10_000,
    waitsFrom: 8000,
    minutesLeft: 60,
    answer: (path, reached) => {
      const state =
        reached === "going"
          ? { name: "IN_PROGRESS" }
          : {
              name: "COMPLETED",
              result: { name: reached === "passed" ? "SUCCESSFUL" : "FAILED" },
            };
      if (path.endsWith("/steps") || path.endsWith("/steps/"))
        return { values: [{ uuid: "{step-1}", name: "Tests", state }] };
      const id = Number(/\/pipelines\/(\d+)$/.exec(path)?.[1]);
      return id
        ? {
            build_number: id,
            uuid: `{run-${id}}`,
            state,
            completed_on: "2026-12-28T10:00:00Z",
            target: { ref_name: "main", commit: { hash: HEAD } },
          }
        : { values: [] };
    },
    headers: ({ used, limit }) => ({
      "X-RateLimit-Limit": String(limit),
      "X-RateLimit-Resource": "api-repository",
      ...(used >= 8000 ? { "X-RateLimit-NearLimit": "true" } : {}),
    }),
    job: () => 1,
    rawRun: (run) => `/repositories/octo/meter/pipelines/${run}`,
    other: "/repositories/octo/meter/refs/branches",
    start: {
      path: "/repositories/octo/meter/pipelines",
      body: '{"target":{"type":"pipeline_ref_target","ref_type":"branch","ref_name":"fm/task-1"}}',
    },
    comment: {
      path: "/repositories/octo/gauge/issues/1/comments",
      body: '{"content":{"raw":"Done."}}',
    },
  },
};

/**
 * A host whose runs, jobs and logs can be read, each answer tagged where the
 * host tags them; `failed` runs have ended so. GitHub counts a job's own
 * record beside pull requests, on `jobs`, and its log's download with the
 * runs, as read live on December 28.
 */
function runsHost(
  kind: keyof typeof HOSTS,
  runs: Count,
  { failed = new Set<number>(), jobs = count(0, 40, runs.limit) } = {},
) {
  const host = BULK_HOSTS[kind];
  return (path: string, init: RequestInit | undefined): Response => {
    if (path === "/user")
      return Response.json({ login: "octo", username: "octo", nickname: "octo", id: 1 });
    const log = /\/(?:logs|trace|log)$/.test(path);
    const count = kind === "github" && /\/actions\/jobs\/\d+$/.test(path) ? jobs : runs;
    const id = Number(/(?:runs|pipelines)\/(?:%7Brun-)?(\d+)/.exec(path)?.[1]);
    // A job names its run by its own number, 100,000 past it.
    const run = id || Number(/\/jobs\/(\d+)/.exec(path)?.[1]) - 100_000;
    const state = failed.has(run) ? "failed" : run >= GOING ? "going" : "passed";
    const etag = `"${path} ${state}"`;
    const headers = () => ({
      ...host.headers(count),
      ...(kind === "github" && !log ? { etag } : {}),
    });
    if (new Headers(init?.headers).get("if-none-match") === etag)
      return new Response(null, { status: 304, headers: headers() });
    count.used += 1;
    return log
      ? new Response("12 tests passed", { headers: headers() })
      : Response.json(host.answer(path, state) ?? [], { headers: headers() });
  };
}

it.each(["github", "gitlab", "bitbucket"] as const)(
  "holds only new finished runs and logs of a task that read over 100 of them, once four fifths of what %s shares are used",
  async (kind) => {
    const host = BULK_HOSTS[kind];
    const used = count(0, host.minutesLeft, host.limit);
    const jobs = count(0, 40, host.limit);
    const heardAt = Date.now();
    const { ctx, evidence, forges, gateway, read, readRun, sent } = await home(
      kind,
      runsHost(kind, used, { jobs }),
      3,
    );
    used.used = 0;
    const log = await readRun("task-1", 1, host.job(1));
    expect(log.text).toContain("12 tests passed");
    // Ten runs a minute where the host counts an hour, so no burst reads as the hour's pace.
    const readOne = async (task: string, run: number) => {
      if (kind !== "gitlab") vi.setSystemTime(Date.now() + MINUTE / 10);
      expect((await readRun(task, run)).answered, `${task}, run ${run}`).toBe(true);
    };
    // The second task reads 100; the first, with the log above, 101 runs and logs.
    for (let run = 201; run <= 300; run++) await readOne("task-2", run);
    for (let run = 1; run <= 100; run++) await readOne("task-1", run);
    // More than 100, but the count is low, so it goes on.
    expect((await readRun("task-1", 101)).answered).toBe(true);
    evidence.watchStarted("task-1", 150);

    // Other programs on the account take the count to the line, which the next answer tells the app.
    used.used = Math.max(used.used, host.waitsFrom - 1);
    await read("task-3", host.other);
    expect(used.used).toBeGreaterThanOrEqual(host.waitsFrom);

    const back = kind === "bitbucket" ? heardAt + 60 * MINUTE : used.resetAt;
    for (const jobId of [undefined, host.job(102)]) {
      const held = await readRun("task-1", 102, jobId);
      expect(held).toMatchObject({ sent: 0, held: true });
      expect(held.text).toContain(`can be read at ${new Date(back).toISOString()}`);
    }
    sent.length = 0;
    expect(await gateway.read("task-1", { path: host.rawRun(102) })).toContain(
      "finished runs and logs on this count",
    );
    expect(sent).toEqual([]);

    // A new log of a run it already read is refused before it spends a call on either count.
    const spent = [used.used, jobs.used];
    expect((await readRun("task-1", 2, host.job(2))).held).toBe(true);
    expect([used.used, jobs.used]).toEqual(spent);

    // What it already read, a log the app kept, a run it watches and its other reads go on.
    expect((await readRun("task-1", 1)).answered).toBe(true);
    expect((await readRun("task-1", 1, host.job(1))).text).toContain("12 tests passed");
    expect((await read("task-1", host.rawRun(150))).went).toBe(true);
    expect((await readRun("task-1", 150)).answered).toBe(true);
    expect((await read("task-1", host.other)).went).toBe(true);
    // So do the app's own watch, and a task that has read 100, once: then it is past 100 too.
    expect((await evidence.readWatched("task-1", 103)).run.id).toBe(103);
    expect((await readRun("task-2", 301)).answered).toBe(true);
    expect((await readRun("task-2", 302)).held).toBe(true);
    expect((await readRun("task-3", 102)).answered).toBe(true);
    // And the batch line's read, a run's start, and a write the captain clicks.
    const forge = forges.forgeFor(ctx.repos.get("repo-1"));
    const line = await callsByBatchLine(
      () => forge.api?.call("GET", host.rawRun(104)) ?? expect.fail("no gateway"),
    );
    expect(line.status).toBe(200);
    sent.length = 0;
    await gateway.write("task-1", { method: "POST", ...host.start });
    expect(sent).toContain(`POST ${host.start.path}`);
    sent.length = 0;
    await gateway.write("task-1", { method: "POST", ...host.comment });
    expect(sent).toEqual([]);
    const ask = ctx.tasks.get("task-1")?.delivery?.writeAsks?.at(-1)?.id ?? "";
    expect(await gateway.sendAsk("task-1", ask)).toMatchObject({ ok: true });
    expect(sent).toEqual([`POST ${host.comment.path}`]);

    vi.setSystemTime(back + 1000);
    Object.assign(used, count(0, 60, host.limit));
    expect((await readRun("task-1", 102)).answered).toBe(true);
  },
);

it.each(["github", "gitlab", "bitbucket"] as const)(
  "lets a task past the line read the failed logs of the %s runs it watched and of its change's failed checks",
  async (kind) => {
    // The plan's careful note: "A hold set wrong would stop crewmates from reading the checks
    // they are waiting for." A watch ends as its run does, and only then is the log asked for.
    const host = BULK_HOSTS[kind];
    const used = count(0, host.minutesLeft, host.limit);
    const failed = new Set<number>();
    const { ctx, evidence, gateway, read, readRun } = await home(
      kind,
      runsHost(kind, used, { failed }),
      2,
    );
    used.used = 0;
    // These runs are on main, so a short read watches them only when it asks.
    const watched = [GOING, GOING + 1];
    for (const run of watched)
      expect(await evidence.read("task-1", { runId: run, watch: true })).toContain(
        "The app watches this run",
      );
    for (let run = 1; run <= 101; run++) await readRun("task-1", run);
    used.used = Math.max(used.used, host.waitsFrom - 1);
    await read("task-2", host.other);

    for (const run of watched) failed.add(run);
    const watcher = new RunWatcher({
      tasks: ctx.tasks,
      inbox: { woken: () => false },
      read: (taskId, run) => evidence.readWatched(taskId, run),
      steer: async () => {},
    });
    await watcher.poll(Date.now() + MINUTE);
    expect(ctx.tasks.get("task-1")?.delivery?.runWatches).toEqual([]);

    expect((await readRun("task-1", 102)).held).toBe(true);
    for (const run of watched) {
      expect((await readRun("task-1", run)).answered, `run ${run}`).toBe(true);
      expect((await readRun("task-1", run, host.job(run))).text).toContain("12 tests passed");
      expect(await gateway.read("task-1", { path: host.rawRun(run) })).toContain('"status": 200');
    }
    // A run that a failed check of its change ran in is its own too, though never watched.
    failed.add(103);
    ctx.tasks.delivery.recordChangeEvidence("task-1", {
      ownRuns: ownRunsWith(ctx.tasks.get("task-1")?.delivery, [103]),
    });
    expect((await readRun("task-1", 103, host.job(103))).text).toContain("12 tests passed");
    expect((await readRun("task-1", 102)).held).toBe(true);
  },
);

it("counts no run that has not finished as bulk reading", async () => {
  const used = count(0, 50, 15_000);
  const { readRun, read } = await home("github", runsHost("github", used), 2);
  for (let run = GOING; run < GOING + 120; run++) await readRun("task-1", run);
  used.used = 4100;
  await read("task-2", "/repos/octo/meter/issues");
  expect((await readRun("task-1", 7)).answered).toBe(true);
});

it("holds two reviews reading 3,300 runs and 3,000 logs once their hour has used 4,000 calls, with no ordinary read refused", async () => {
  // INF-18531's hour, 5:16 to 6:16 on December 28: it used all 15,000, beside
  // ordinary work of 2,736 calls, as many as the hour before made alone. The
  // reviews ask for theirs in half an hour, eight at a time. The captain chose
  // the 4,000 line alone, knowing that such an hour then ends near 6,000.
  const hour = count(0, 60, 15_000);
  const jobs = count(0, 60, 15_000);
  jobs.resetAt += 5 * MINUTE;
  const { ctx, forges, read, readRun, callsLog } = await home(
    "github",
    runsHost("github", hour, { jobs }),
    12,
  );
  hour.used = 0;
  const forge = forges.forgeFor(ctx.repos.get("repo-1"));
  const call = (path: string) => forge.api?.call("GET", path) ?? expect.fail("no gateway");
  const ordinary = Array.from({ length: 10 }, (_, index) => `task-${index + 3}`);
  const refused: string[] = [];
  let bulk = 0;
  let heldBulk = 0;
  let refusal = "";
  let next = 0;
  // GitHub tags these, and each is a new address, so each counts.
  const fresh = () => {
    next += 1;
    return `/repos/octo/meter/issues/${next}`;
  };
  const start = Date.now();
  for (let minute = 0; minute < 60; minute++) {
    vi.setSystemTime(start + minute * MINUTE);
    for (let watch = 0; watch < 10; watch++) await forRound(() => call(fresh()));
    for (let step = 0; step < 7; step++) await callsByBatchLine(() => call(fresh()));
    hour.used += minute % 5 < 3 ? 7 : 6; // gh, on the same account: 396 in the hour
    for (const task of ordinary)
      for (let ask = 0; ask < 2; ask++) {
        const answer = await read(task, fresh());
        if (!answer.went) refused.push(answer.text);
      }
    // One of them reads a finished run a minute: two calls.
    const own = await readRun("task-3", 50_000 + minute);
    if (!own.answered) refused.push(own.text);
    if (minute < 3 || minute >= 33) continue;
    const asked = ["task-1", "task-2"].flatMap((task, index) =>
      Array.from({ length: 55 }, (_, ask) => 1 + index * 1650 + (minute - 3) * 55 + ask).flatMap(
        (run, ask) => [
          { task, run, job: undefined },
          ...(ask < 50 ? [{ task, run, job: jobOf(run) }] : []),
        ],
      ),
    );
    const reader = async () => {
      for (let read = asked.shift(); read; read = asked.shift()) {
        const answer = await readRun(read.task, read.run, read.job);
        bulk += 1;
        if (answer.answered) continue;
        heldBulk += 1;
        // Past the even share first (INF-18690), and by the plan's line from 4,000 on.
        refusal = answer.text;
      }
    };
    await Promise.all(Array.from({ length: 8 }, reader));
  }
  expect(bulk).toBe(6300);
  expect(refused).toEqual([]);
  // All the reviews' calls came under the line, but for the few already on their way at it.
  expect(hour.used - 2736).toBeLessThan(4000);
  expect(hour.used).toBeLessThan(6500);
  expect(bulk - heldBulk).toBeGreaterThan(1000);
  expect(refusal).toContain(`can be read at ${new Date(hour.resetAt).toISOString()}`);

  const high = hour.used;
  const ended = new Date(hour.resetAt).toISOString();
  vi.setSystemTime(hour.resetAt + 1000);
  Object.assign(hour, count(0, 60, 15_000));
  expect((await readRun("task-1", 1650)).answered).toBe(true);
  // The hour's line accounts for every call of it.
  const line = callsLog().trim();
  expect(line).toContain(`${ended} github.example.com core: highest ${high} of 15000 in the hour`);
  expect(line).toContain(
    "watches 600, waiting pull requests 0, batch line 420, other app work 0, ",
  );
  expect(line).toContain("outside the app 396, ");
  const [, tasks, first, second, third] =
    /tasks (\d+) \(task-(?:1|2) (\d+), task-(?:1|2) (\d+), task-3 (\d+), /.exec(line) ?? [];
  expect(Number(tasks)).toBe(high - 600 - 420 - 396);
  expect(Number(third)).toBe(240);
  // Beside the two reviews, ten tasks' two reads a minute and one's run, which is two calls.
  expect(Number(first) + Number(second)).toBe(Number(tasks) - 10 * 2 * 60 - 2 * 60);
});

it("counts one hour whose resets GitHub names a second apart as one", async () => {
  // Read in the calls log on December 28: one hour logged twice, its ends a second apart.
  const hour = count(0, 50, 15_000);
  const end = hour.resetAt;
  const { read, callsLog } = await home("github", runsHost("github", hour));
  hour.used = 0;
  for (let ask = 1; ask <= 6; ask++) {
    hour.resetAt = end + (ask % 2) * 1000;
    await read("task-1", `/repos/octo/meter/issues/${ask}`);
  }
  vi.setSystemTime(end + 5000);
  Object.assign(hour, count(0, 60, 15_000));
  await read("task-1", "/repos/octo/meter/issues");
  expect(callsLog().trim().split("\n")).toEqual([
    `${new Date(end + 1000).toISOString()} github.example.com core: highest 6 of 15000 in the hour; watches 0, waiting pull requests 0, batch line 0, other app work 0, tasks 6 (task-1 6), outside the app 0, answered free 0`,
  ]);
});
