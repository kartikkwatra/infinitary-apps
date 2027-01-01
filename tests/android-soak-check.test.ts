import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { standInPlay } from "../scripts/android-play-handover.ts";
import { STEP_JOB } from "../scripts/android-release-steps.ts";
import { look } from "../scripts/android-soak-check.ts";

// INF-23272's approved plan, parts soak-check and build start (docs/android/soak-check.md): the hourly look follows a
// build from testers to everyone, halts a public one that must stop, wakes the crew once for each thing, and starts an
// Android build "whenever we submit an ios app review" unless one is on its way.
const HOUR = 3_600_000;
const START = Date.parse("2026-12-30T18:00:00Z");
const PLAY = "/androidpublisher/v3/applications/com.getinfinitary.app";
const REPO = "/repos/infinitary-labs/infinitary-apps";
const JOURNAL = `infinitary-app-store-submission:v1:${"3b".repeat(32)}`;
const BOT = { login: "github-actions[bot]" };

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ENV = {
  GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
  GITHUB_TOKEN: "t",
  GITHUB_EVENT_NAME: "schedule",
  ANDROID_PUBLISHER_CREDENTIALS: JSON.stringify({
    client_email: "release@example.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  }),
  DIAGNOSTICS_USER: "reader",
  DIAGNOSTICS_PASSWORD: "p",
  DIAGNOSTICS_WEBSITE: "w",
};

type Sent = { task: string; description: string; payload: unknown; creator: { login: string } };

/** Google Play, its reporting service, Diagnostics and GitHub, with build 18 public and build 19 uploaded. */
function setUp() {
  const release = (code: string, name: string) => ({
    name,
    versionCodes: [code],
    status: "completed",
  });
  const play = standInPlay({
    internal: [release("19", "0.3.0")],
    alpha: [release("18", "18 (0.2.3)")],
    production: [release("18", "18 (0.2.3)")],
  });
  const world = {
    now: START,
    /** Google's crash list: a build that had the crash and its people there, one entry for each build. */
    issues: [] as { build: string; id: string; people: number }[],
    phones: { used: 31, sixteen: 9, seventeen: 2, crashed: 0, frozen: 0 },
    diagnosticsUp: true,
    records: [] as Sent[],
    halts: [] as unknown[],
    submissions: [] as number[],
    runs: [] as { step: string; at: number }[],
  };
  const google = (path: string, query: URLSearchParams) => {
    const day = new Date(world.now - 14 * HOUR);
    const latestEndTime = {
      year: day.getUTCFullYear(),
      month: day.getUTCMonth() + 1,
      day: day.getUTCDate(),
      timeZone: { id: "America/Los_Angeles" },
    };
    if (path.endsWith("/errorIssues:search")) {
      const build = /versionCode = (\d+)/.exec(query.get("filter") ?? "")?.[1];
      return {
        errorIssues: world.issues
          .filter((issue) => issue.build === build)
          .map(({ id, people }) => ({
            name: `apps/com.getinfinitary.app/errorIssues/${id}`,
            type: "CRASH",
            errorReportCount: String(people),
            distinctUsers: String(people),
            // Google names the first version among the reports the filter matched.
            firstAppVersion: { versionCode: build },
          })),
      };
    }
    if (path.endsWith(":query")) return {};
    return { freshnessInfo: { freshnesses: [{ aggregationPeriod: "DAILY", latestEndTime }] } };
  };
  const diagnostics = (path: string, body: string) => {
    if (path === "/api/auth/login") return { token: "d" };
    const { used, sixteen, seventeen, crashed, frozen } = world.phones;
    const asked: [string, number][] = [
      ["not_responding", frozen],
      ["last_run", crashed],
      ['"36"', sixteen],
      ['"37"', seventeen],
    ];
    const visitors = asked.find(([word]) => body.includes(word))?.[1] ?? used;
    return [{ visitors }, { visitors: 0 }];
  };
  const github = (method: string, path: string, query: URLSearchParams, body: string) => {
    if (path === "/deployments" && method === "POST") {
      world.records.unshift({ ...JSON.parse(body), creator: BOT });
      return { id: world.records.length };
    }
    if (path === "/deployments") return world.records;
    if (path.endsWith("/dispatches")) {
      world.halts.push(JSON.parse(body));
      return null;
    }
    if (path === "/issues") {
      return [{ number: 5, user: BOT, body: `<!-- ${JOURNAL}:record -->\nInfinitary 0.3.0` }];
    }
    if (path === "/issues/5/comments") {
      const event = { schemaVersion: 1, kind: "submission_completed", version: "0.3.0" };
      return world.submissions.map((id) => ({
        id,
        user: BOT,
        body: `<!-- ${JOURNAL}:event -->\n\n\`\`\`json\n${JSON.stringify(event)}\n\`\`\``,
      }));
    }
    const jobs = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path);
    if (jobs) {
      const run = world.runs[Number(jobs[1])]!;
      const completed_at = new Date(run.at).toISOString();
      const name = `Requested Play move · ${STEP_JOB}`;
      return { jobs: [{ name, conclusion: "success", completed_at }] };
    }
    if (path === "/actions/workflows/android-release.yml/runs") {
      const workflow_runs = world.runs.map(({ step, at }, id) => ({
        id,
        run_number: 100 + id,
        display_title: `Infinitary for Android 0.3.0 — move build 19 to ${step}`,
        conclusion: "success",
        created_at: new Date(at).toISOString(),
      }));
      return { total_count: workflow_runs.length, workflow_runs };
    }
    throw new Error(`GitHub was asked ${method} ${path}?${query}`);
  };
  const request = (async (url: string | URL, init?: RequestInit) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const method = init?.method ?? "GET";
    const body = String(init?.body ?? "");
    if (hostname === "oauth2.googleapis.com") return Response.json({ access_token: "g" });
    if (hostname === "playdeveloperreporting.googleapis.com") {
      return Response.json(google(pathname, searchParams));
    }
    if (hostname === "diagnostics.getinfinitary.com") {
      return world.diagnosticsUp
        ? Response.json(diagnostics(pathname, body))
        : Response.json({}, { status: 503 });
    }
    if (hostname === "api.github.com") {
      const said = github(method, pathname.replace(REPO, ""), searchParams, body);
      return said === null ? new Response(null, { status: 204 }) : Response.json(said);
    }
    const { status, json } = play.answer({ method, path: pathname, query: searchParams }, body)!;
    return new Response(status === 204 ? null : JSON.stringify(json), { status });
  }) as typeof fetch;

  /** Puts build 19 on a track, as android-release.yml's step and Publish do. */
  const give = (track: "alpha" | "production", status = "completed") => {
    const send = (method: string, path: string, body = "{}", query = "") =>
      play.answer({ method, path: `${PLAY}${path}`, query: new URLSearchParams(query) }, body);
    send("POST", "/edits");
    const edit = `/edits/${play.openEdit()}`;
    // Play answered both names for build 25: Play Console's on the testers' track, our workflow's on the public one.
    const name = track === "alpha" ? "19 (0.3.0)" : "0.3.0";
    const releases = [{ name, versionCodes: ["19"], status }];
    send("PUT", `${edit}/tracks/${track}`, JSON.stringify({ releases }));
    send("POST", `${edit}:commit`);
    if (status !== "completed") return;
    play.decide();
    play.publish();
  };
  const said: string[] = [];
  /** One look, `hours` after the last; what it woke the crew for. */
  const lookIn = async (hours: number, env: Record<string, string> = {}) => {
    world.now += hours * HOUR;
    const before = world.records.length;
    await look({ ...ENV, ...env }, { request, now: world.now, log: (line) => said.push(line) });
    return world.records
      .slice(0, world.records.length - before)
      .filter(({ task }) => task === "android-soak-wake" || task === "android-build-start")
      .map(({ description }) => description);
  };
  const testersGetIt = () => {
    give("alpha");
    world.runs.push({ step: "soaking", at: world.now });
  };
  return { world, give, lookIn, testersGetIt, said };
}

describe("the hourly look", () => {
  it("takes a good build through the testers' day, its reports and its days in public", async () => {
    const { world, give, lookIn, testersGetIt, said } = setUp();
    expect(await lookIn(0)).toEqual([]);
    testersGetIt();
    // A crash build 18 already had is not new.
    world.issues.push({ build: "18", id: "a1", people: 3 }, { build: "19", id: "a1", people: 3 });
    expect(await lookIn(1)).toEqual([]);
    expect(await lookIn(22)).toEqual([]);
    const card =
      "Android 0.3.0, build 19: the testers' time ended: read their reports and bring the Publish card";
    expect(await lookIn(1)).toEqual([card]);
    expect(await lookIn(1)).toEqual([]);
    expect(await lookIn(0, { BUILD: "19", REPORTS: "none" })).toEqual([]);
    expect(world.records[0]).toMatchObject({ payload: { verdict: "pass", missing: [] } });
    give("production");
    for (let hour = 0; hour < 96; hour++) expect(await lookIn(1)).toEqual([]);
    const later: string[] = [];
    for (let hour = 0; hour < 30; hour++) later.push(...(await lookIn(1)));
    expect(later).toEqual(["Android 0.3.0, build 19: its days in public ended"]);
    expect(world.halts).toEqual([]);
    // Logs and records are public, so neither may say how many phones there are.
    const open = [...said, JSON.stringify(world.records)].join("\n");
    expect(open).not.toMatch(/\b31\b|"used"|crashed/);
  });

  it("halts a public build once for a new crash on two people, and tells the crew", async () => {
    const { world, give, lookIn, testersGetIt } = setUp();
    await lookIn(0);
    testersGetIt();
    await lookIn(1);
    give("production");
    await lookIn(1);
    world.issues.push({ build: "19", id: "b7", people: 2 });
    expect(await lookIn(1)).toEqual([
      "Android 0.3.0, build 19: stop: it was halted for everyone, tell the captain and fix it",
    ]);
    expect(world.halts).toEqual([
      { ref: "main", inputs: { version: "0.3.0", move: "halted", build: "19" } },
    ]);
    // android-release.yml ran the request and Play took it.
    world.runs.push({ step: "halted", at: world.now });
    for (const track of ["alpha", "production"] as const) give(track, "halted");
    expect(await lookIn(1)).toEqual([]);
    expect(world.halts).toHaveLength(1);
  });

  it("never passes while Diagnostics does not answer, and wakes the crew after three hours of it", async () => {
    const { world, lookIn, testersGetIt } = setUp();
    await lookIn(0);
    testersGetIt();
    world.diagnosticsUp = false;
    for (const hours of [1, 1, 1]) expect(await lookIn(hours)).toEqual([]);
    expect(await lookIn(1)).toEqual([
      "Android 0.3.0, build 19: a reading has been missing for hours: find out why",
    ]);
    await lookIn(21, { BUILD: "19", REPORTS: "none" });
    expect(world.records[0]).toMatchObject({
      payload: { verdict: "wait", missing: ["no recent phone counts from Diagnostics"] },
    });
  });

  it("starts an Android build when an iPhone version goes to review, unless one is on its way", async () => {
    const { world, lookIn, testersGetIt } = setUp();
    world.submissions.push(700);
    expect(await lookIn(0)).toEqual([]);
    world.submissions.push(810);
    expect(await lookIn(1)).toEqual([
      "An iPhone version went to App Store review and no Android build is on its way",
    ]);
    expect(await lookIn(1)).toEqual([]);
    testersGetIt();
    world.submissions.push(905);
    expect(await lookIn(1)).toEqual([]);
    expect(world.records.map(({ task }) => task)).toContain("android-build-skip");
  });
});
