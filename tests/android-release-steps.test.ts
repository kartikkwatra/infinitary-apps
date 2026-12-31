import { describe, expect, it } from "vitest";
import { standInPlay } from "../scripts/android-play-handover.ts";
import { type PlayCall, playCaller, resolveRequest } from "../scripts/android-release.ts";
import {
  dryRun,
  githubRecords,
  runStep,
  STEP_JOB,
  type Step,
  type StepRequest,
  stepRequest,
} from "../scripts/android-release-steps.ts";
import { runJobNames } from "./helpers/ciJobNames";

// The approved plan for how an Android build reaches everyone (docs/android/release-steps.md): testers have it for one
// day, or six hours for a fix alone, then everyone gets it on the captain's Publish; a halted build reaches nobody new
// until its resume is asked; the commands put one build at a time between testers and everyone; and only a replacement
// after a stop cancels a review Google is running.
const API = "/androidpublisher/v3/applications/com.getinfinitary.app";
const HOUR = 3_600_000;
const START = Date.parse("2026-12-30T00:00:00Z");
const THINGS = "Join a computer|Read one long card to its end|Swipe through Home";
const VERSIONS: Record<string, string> = {
  "18": "0.2.3",
  "19": "0.3.0",
  "20": "0.3.1",
  "21": "0.4.0",
};

type GitHubRun = {
  id: number;
  run_number: number;
  display_title: string;
  conclusion: string;
  created_at: string;
};

/** Play and GitHub as the release commands meet them: build 18 is public, 19 to 21 are on the internal track. */
function release({ haltWaits = false } = {}) {
  const completed = (code: string) => ({
    name: VERSIONS[code],
    versionCodes: [code],
    status: "completed",
  });
  const play = standInPlay(
    {
      internal: ["19", "20", "21"].map(completed),
      alpha: [completed("18")],
      production: [completed("18")],
    },
    { haltWaits },
  );
  const uploads: GitHubRun[] = Object.entries(VERSIONS).map(([code, version]) => ({
    id: Number(code),
    run_number: Number(code),
    // Build 20 is build 19's replacement, whose upload is titled with its source.
    display_title: `Infinitary for Android ${version} — internal track${code === "20" ? " from 337aa8c4197769eafec54dc2a119a949bd1fb5bc" : ""}`,
    conclusion: "success",
    created_at: new Date(START).toISOString(),
  }));
  // A version's earlier uploads can fail or be cancelled, and still leave one that passed.
  for (const [id, conclusion] of [
    [11, "cancelled"],
    [12, "failure"],
  ] as const) {
    uploads.unshift({
      ...uploads[0]!,
      id,
      run_number: id,
      conclusion,
      display_title: "Infinitary for Android 0.3.0 — internal track",
    });
  }
  const world = { now: START, runs: uploads };
  const requests: { method: string; path: string; body?: unknown }[] = [];
  const call: PlayCall = playCaller("token", (async (url: string, init?: RequestInit) => {
    const { pathname: path, search, searchParams: query } = new URL(url);
    const method = init?.method ?? "GET";
    const body = String(init?.body ?? "");
    requests.push({
      method,
      path: path.replace(API, "") + search,
      ...(body ? { body: JSON.parse(body) } : {}),
    });
    const { status, json } = play.answer({ method, path, query }, body) ?? {
      status: 404,
      json: {},
    };
    return new Response(status === 204 ? null : JSON.stringify(json), { status });
  }) as typeof fetch);
  const github = (async (url: string) => {
    const { pathname } = new URL(url);
    const path = pathname.replace("/repos/infinitary-labs/infinitary-apps", "");
    const run = /^\/actions\/runs\/(\d+)(\/jobs)?$/.exec(path);
    const found = world.runs.find(({ id }) => String(id) === run?.[1]);
    if (path === "/actions/workflows/android-release.yml/runs") {
      return Response.json({ total_count: world.runs.length, workflow_runs: world.runs });
    }
    if (found && run?.[2]) {
      const name = `Requested Play move · ${STEP_JOB}`;
      return Response.json({
        jobs: [{ name, conclusion: found.conclusion, completed_at: found.created_at }],
      });
    }
    if (found) return Response.json(found);
    // Build 20 is build 19 plus one commit; build 21 is a later main.
    if (path === "/compare/android-v0.3.0...android-v0.3.1")
      return Response.json({ status: "ahead", ahead_by: 1 });
    if (path.startsWith("/compare/")) return Response.json({ status: "ahead", ahead_by: 212 });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;

  /** One request of android-release.yml, its run listed on GitHub before the command reads anything. */
  async function ask(step: Step, build: string, extra: Partial<StepRequest> = {}): Promise<string> {
    const id = 100 + world.runs.length;
    const run: GitHubRun = {
      id,
      run_number: id,
      display_title: `Infinitary for Android ${VERSIONS[build]} — move build ${build} to ${step}`,
      conclusion: "",
      created_at: new Date(world.now++).toISOString(),
    };
    world.runs = [...world.runs, run];
    const records = githubRecords(
      {
        GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
        GITHUB_TOKEN: "t",
        GITHUB_RUN_ID: String(id),
      },
      github,
    );
    const request: StepRequest = {
      step,
      build,
      version: VERSIONS[build]!,
      replaces: "",
      choice: "none",
      whatsNew: step === "closed" ? "Please try three things" : "",
      ...extra,
    };
    let editId: string | undefined;
    if (step === "closed" || step === "production") {
      play.answer({ method: "POST", path: `${API}/edits`, query: new URLSearchParams() }, "{}");
      editId = play.openEdit();
    }
    try {
      const said = await runStep(call, records, request, {
        ...(editId ? { editId } : {}),
        now: world.now,
      });
      world.runs = world.runs.map((held) =>
        held === run ? { ...run, conclusion: "success" } : held,
      );
      return said;
    } catch (error) {
      world.runs = world.runs.map((held) =>
        held === run ? { ...run, conclusion: "failure" } : held,
      );
      throw error;
    }
  }
  const approve = () => play.decide();
  /** Takes a build to where Google approved it for everyone, `hours` after testers got it. */
  async function toApproved(build: string, hours: number, replaces = "") {
    await ask("closed", build, { replaces });
    approve();
    play.publish();
    await ask("soaking", build);
    await ask("production", build);
    approve();
    world.now += hours * HOUR;
  }
  /** Someone releases a build to testers in Play Console, which leaves this workflow no run. */
  function sendInConsole(build: string) {
    const send = (method: string, path: string, body = "{}") =>
      play.answer({ method, path: `${API}${path}`, query: new URLSearchParams() }, body);
    send("POST", "/edits");
    const edit = `/edits/${play.openEdit()}`;
    send("PUT", `${edit}/tracks/alpha`, JSON.stringify({ releases: [completed(build)] }));
    send("POST", `${edit}:commit`);
  }
  return { play, world, requests, ask, approve, toApproved, sendInConsole, haltWaits };
}

describe("the steps from testers to everyone", () => {
  it("refuses Publish until testers had the build one day, naming the hours, unless the captain accepts it", async () => {
    const { ask, toApproved, world } = release();
    await toApproved("19", 23);
    await expect(ask("publishable", "19", { choice: "publish" })).rejects.toThrow(
      "23 h 0 min of 24 h",
    );
    await expect(ask("publishable", "19", { choice: "early" })).resolves.toContain(
      "accepts that the testers' time is short",
    );
    world.now += HOUR;
    await expect(ask("publishable", "19", { choice: "publish" })).resolves.toContain(
      "Publish may be pressed now",
    );
    await expect(ask("publishable", "19")).rejects.toThrow("The captain has not chosen Publish");
  });

  it("asks six hours of a fix alone, and the full day of a replacement that holds more", async () => {
    for (const [fix, passes] of [
      ["20", true],
      ["21", false],
    ] as const) {
      const { ask, toApproved } = release();
      await toApproved("19", 1);
      await ask("halted", "19");
      await toApproved(fix, 6, "19");
      const asked = ask("publishable", fix, { choice: "publish", replaces: "19" });
      if (passes)
        await expect(asked).resolves.toContain("6 h 0 min of 6 h as a fix alone on build 19");
      else
        await expect(asked).rejects.toThrow(
          "not the 6 h of a fix alone: GitHub compares its source with build 19's as ahead, 212 commits ahead",
        );
    }
  });

  it("names every step a build still lacks", async () => {
    const { ask, approve, play } = release();
    await expect(ask("soaking", "19")).rejects.toThrow("the closed test does not hold it");
    await ask("closed", "19");
    await expect(ask("soaking", "19")).rejects.toThrow("Google has not finished reviewing it");
    await expect(ask("production", "19")).rejects.toThrow("Testers do not have build 19");
    approve();
    await expect(ask("soaking", "19")).rejects.toThrow("Publish waits for a publishable request");
    await expect(ask("publishable", "19")).resolves.toContain("to give testers build 19");
    play.publish();
    await expect(ask("publishable", "19", { choice: "publish" })).rejects.toThrow(
      /Google has not approved build 19 for everyone: production does not hold it\.\nNo soaking request/,
    );
    await expect(ask("closed", "20")).rejects.toThrow("Build 19 is between testers and everyone");
  });

  // The review of the release steps: a testers' Publish must not send a waiting public build without the captain.
  it("refuses the testers' Publish while another build waits to go public", async () => {
    const { ask, toApproved, play, sendInConsole } = release();
    await toApproved("19", 1);
    sendInConsole("20");
    play.decide();
    await expect(ask("publishable", "20")).rejects.toThrow(
      "it would send build 19, which waits on production, to everyone too",
    );
  });

  // The review of the release steps: Google reviews nothing before Send for review is pressed.
  it("says a build was never sent for review, on every step that waits for one", async () => {
    const { ask, approve, play } = release();
    const unsent = "never sent to Google's review: press Send for review";
    await ask("closed", "19");
    play.holdForSend();
    await expect(ask("closed", "19")).resolves.toContain(unsent);
    await expect(ask("soaking", "19")).rejects.toThrow(unsent);
    play.startReview("the testers' build");
    approve();
    play.publish();
    await ask("production", "19");
    play.holdForSend();
    await expect(ask("production", "19")).resolves.toContain(unsent);
    await expect(ask("publishable", "19", { choice: "publish" })).rejects.toThrow(unsent);
  });

  // The review of the release steps: a stop its replacement already ended lets no later build cancel a review or wait less.
  it("takes no replacement of a stopped build that a newer public one replaced", async () => {
    const { ask, approve, play, toApproved } = release();
    await toApproved("19", 1);
    await ask("halted", "19");
    await toApproved("20", 6, "19");
    play.publish();
    play.canceled.length = 0;
    play.startReview("a store listing");
    await expect(ask("closed", "21", { replaces: "19" })).rejects.toThrow(
      "Build 20 already replaced build 19 for everyone",
    );
    expect(play.canceled).toEqual([]);
    approve();
    await toApproved("21", 6);
    await expect(ask("publishable", "21", { choice: "publish", replaces: "19" })).rejects.toThrow(
      "not the 6 h of a fix alone: Build 20 already replaced build 19",
    );
  });

  it("counts what was done in Play Console", async () => {
    const { ask, toApproved, play, world } = release();
    await toApproved("19", 24);
    play.publish();
    await expect(ask("publishable", "19")).resolves.toContain("Everyone already has build 19");
    play.console("production", "19", "halted");
    await expect(ask("production", "19")).rejects.toThrow("Build 19 is halted");
    play.console("production", "19", "completed");
    await expect(ask("production", "19")).resolves.toContain("Everyone already has build 19");
    expect(world.runs.some((run) => / to (halted|resumed)$/.test(run.display_title))).toBe(false);
  });

  it("halts a build everywhere, keeps the rest of its release, and gives it back on a resume", async () => {
    const { ask, toApproved, play, approve } = release();
    await toApproved("19", 24);
    play.publish();
    await ask("halted", "19");
    expect([play.current("alpha"), play.current("production")]).toEqual(["18", "18"]);
    expect(play.committed().tracks.alpha?.[0]).toEqual({
      name: "0.3.0",
      versionCodes: ["19"],
      status: "halted",
      releaseNotes: [{ language: "en-US", text: "Please try three things" }],
    });
    approve();
    await ask("resumed", "19");
    expect([play.current("alpha"), play.current("production")]).toEqual(["19", "19"]);
  });

  it("replaces a stopped build during its review, taking it out of the public one", async () => {
    const { ask, approve, play } = release();
    await ask("closed", "19");
    approve();
    play.publish();
    await ask("production", "19");
    const review = play.inReview();
    await expect(ask("halted", "19")).rejects.toThrow(
      /start a new request once it decides\.\nPlay still gives build 19 to new phones: press Halt/,
    );
    await expect(ask("closed", "20")).rejects.toThrow("name it as the build this one replaces");
    expect(play.canceled).toEqual([]);
    await ask("closed", "20", { replaces: "19" });
    expect(play.canceled).toEqual([review]);
    approve();
    play.publish();
    expect([play.current("alpha"), play.current("production")]).toEqual(["20", "18"]);
  });

  it("keeps an earlier public build halted when it takes a later one out of review", async () => {
    const { ask, approve, play, toApproved } = release();
    await toApproved("19", 24);
    play.publish();
    await ask("halted", "19");
    await toApproved("20", 1, "19");
    await ask("halted", "20");
    approve();
    play.publish();
    expect([play.current("alpha"), play.current("production")]).toEqual(["18", "18"]);
  });

  it("says so when Play serves another stopped build in a halted one's place", async () => {
    const { ask, approve, play } = release();
    await ask("closed", "19");
    approve();
    play.publish();
    play.startReview("a store listing");
    await expect(ask("halted", "19")).rejects.toThrow("press Halt");
    await ask("closed", "20", { replaces: "19" });
    approve();
    play.publish();
    await expect(ask("halted", "20")).resolves.toContain(
      "Play now gives testers build 19, which was stopped too",
    );
    approve();
    await ask("resumed", "19");
    approve();
    await expect(ask("resumed", "20")).rejects.toThrow("Build 19 is between testers and everyone");
  });
});

// The testers' time counts from the soaking job by its name, so the workflow's job and the script must agree on it, and a
// halt must not wait for the listing's pictures.
describe("android-release.yml's step jobs", () => {
  const LISTING_JOB = "Requested Play move · Publish the listing and move the build";
  it.each([
    ["closed", LISTING_JOB],
    ["production", LISTING_JOB],
    ...["soaking", "publishable", "halted", "resumed"].map(
      (step) => [step, `Requested Play move · ${STEP_JOB}`] as const,
    ),
  ] as const)("runs %s in one job, %s", (mode, job) => {
    const names = runJobNames("android-release.yml", {
      github: { event_name: "workflow_dispatch", ref: "refs/heads/main" },
      inputs: { version: "0.3.0", move: mode, build: "19", hand_upload: false },
      needs: {
        resolve: {
          result: "success",
          outputs: {
            mode,
            version: "0.3.0",
            version_code: "19",
            source_commit: "45334c2816cc738a8a7f21f3d2c9d85ddeae04af",
          },
        },
        "play-pictures": { result: job === LISTING_JOB ? "success" : "skipped" },
      },
    });
    expect(names.filter((name) => name === LISTING_JOB || name.endsWith(STEP_JOB))).toEqual([job]);
    expect(names.some((name) => name.includes("Play listing pictures"))).toBe(job === LISTING_JOB);
  });
});

describe("a step's request", () => {
  const env = (move: string, extra: Record<string, string> = {}) => ({
    ANDROID_VERSION: "0.3.0",
    MOVE: move,
    BUILD: "19",
    ...extra,
  });
  const parse = (move: string, extra: Record<string, string> = {}) =>
    stepRequest(env(move, extra), {
      ...resolveRequest({
        ...env(move, extra),
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/heads/main",
        GITHUB_SHA: "45334c2816cc738a8a7f21f3d2c9d85ddeae04af",
      }),
    });

  it("carries three things to try to testers, within Play's 500 characters", () => {
    expect(parse("closed", { THINGS_TO_TRY: THINGS }).whatsNew).toBe(
      "Please try three things:\n1. Join a computer\n2. Read one long card to its end\n3. Swipe through Home\nIf Infinitary closes, freezes or looks wrong, post in infinitary-feedback on Discord.",
    );
    expect(() => parse("closed")).toThrow("Name three things");
    expect(() => parse("closed", { THINGS_TO_TRY: "one|two" })).toThrow("Name three things");
    expect(() => parse("closed", { THINGS_TO_TRY: `one|two|${"x".repeat(400)}` })).toThrow(
      "Play takes 500",
    );
  });

  it("takes each input only on the step that reads it", () => {
    expect(
      parse("publishable", { CAPTAIN_CHOICE: "publish-before-testers-time", REPLACES: "18" }),
    ).toMatchObject({ choice: "early", replaces: "18" });
    expect(() => parse("production", { CAPTAIN_CHOICE: "publish" })).toThrow(
      "Only publishable takes",
    );
    expect(() => parse("production", { REPLACES: "18" })).toThrow("Only closed and publishable");
    expect(() => parse("closed", { REPLACES: "19", THINGS_TO_TRY: THINGS })).toThrow(
      "lower than its replacement's",
    );
    expect(() => parse("halted", { THINGS_TO_TRY: THINGS })).toThrow("Only closed carries");
    expect(() => parse("publishable", { CAPTAIN_CHOICE: "yes" })).toThrow("one of none, publish");
  });
});

describe("a dry run", () => {
  /** What a dry run printed, as the requests a real step sends. */
  const printed = (text: string) =>
    [
      ...text.matchAll(/^(\w+) https:\/\/androidpublisher\.googleapis\.com(\S+)(?:\n {2}(.*))?$/gm),
    ].map(([, method, path, body]) => ({
      method,
      path: path!.replace(API, ""),
      ...(body ? { body: JSON.parse(body) as unknown } : {}),
    }));

  it.each(["closed", "soaking", "production", "publishable", "halted", "resumed"] as const)(
    "prints the requests %s sends, and sends none",
    async (step) => {
      const { ask, toApproved, play, requests, approve } = release();
      if (step !== "closed") await toApproved("19", 24);
      if (step === "production") {
        const fresh = release();
        await fresh.ask("closed", "19");
        fresh.approve();
        fresh.play.publish();
        fresh.requests.length = 0;
        await fresh.ask("production", "19");
        requests.splice(0, requests.length, ...fresh.requests);
      } else {
        if (step === "halted" || step === "resumed") play.publish();
        if (step === "resumed") await ask("halted", "19");
        approve();
        requests.length = 0;
        await ask(step, "19", step === "publishable" ? { choice: "publish" } : {});
      }
      const real = globalThis.fetch;
      globalThis.fetch = () => {
        throw new Error("A dry run opened a connection.");
      };
      try {
        const text = await dryRun({
          step,
          build: "19",
          version: "0.3.0",
          replaces: "",
          choice: "none",
          whatsNew: step === "closed" ? "Please try three things" : "",
        });
        // Play names its own edits, and the dry run's stopped build keeps no notes of an earlier step.
        const plain = (sent: object[]) =>
          JSON.parse(
            JSON.stringify(sent)
              .replace(/handover-\d+/g, "EDIT")
              .replace(step === "closed" ? /$^/ : /,"releaseNotes":\[[^\]]*\]/g, ""),
          ) as object[];
        expect(plain(printed(text))).toEqual(plain(requests));
      } finally {
        globalThis.fetch = real;
      }
    },
  );
});

// Formal verification, a bounded check on the release's own step code: every order of the events below that reaches a
// new state, for an ordinary build 19 and its fix 20 over a public 18, against the stand-in for Play. The rules, from
// the approved plan: no build is public before the captain's Publish, nor before testers had it for its set time unless
// that click accepts it; a halted build reaches nobody new until its resume is asked; the commands put one build at a
// time between testers and everyone; only a replacement after a stop cancels a review. One exception to the second: after
// a halt Google serves the build before, which can be one stopped earlier, and the halted request then names it. The check
// also assumes that whoever presses Publish read Publishing overview first and saw no waiting resume there.
describe("the release rules, over every order of steps, reviews, Console presses and hours", () => {
  type World = ReturnType<typeof release>;
  type Ghost = {
    stopped: Record<string, boolean>;
    asked: Record<string, boolean>;
    since: Record<string, number>;
    wasPublic: string[];
    /** Builds released to testers in Play Console, past the commands' one build at a time. */
    byConsole: string[];
  };
  type Said = { published?: "publish" | "early"; googlePicked?: boolean } | void;
  type Event = { name: string; run: (world: World, ghost: Ghost) => Promise<Said> };

  const tracks = ["alpha", "production"] as const;
  /** What waits for Publish, as Play Console's Publishing overview lists it. */
  const rows = (play: World["play"]) => {
    const { committed, served } = play.save();
    return tracks.flatMap((track) =>
      (committed.tracks[track] as { versionCodes: string[]; status: string }[]).flatMap(
        ({ versionCodes: [build], status }) => {
          const now = served[track]!.find(({ code }) => code === build);
          const to = !now
            ? "released"
            : now.halted === (status === "halted")
              ? undefined
              : now.halted
                ? "resumed"
                : "halted";
          return to ? [{ build: build!, to }] : [];
        },
      ),
    );
  };
  const quietly = async (asked: Promise<string>) =>
    asked.then(
      () => true,
      () => false,
    );
  const REPLACING = "closed 20 replacing 19";
  const events: Event[] = [
    { name: "Google decides", run: async ({ play }) => play.decide() },
    {
      name: "a listing review starts",
      run: async ({ play }) => {
        if (!play.inReview()) play.startReview("a store listing");
      },
    },
    ...[6, 24].map((hours) => ({
      name: `${hours} h pass`,
      run: async ({ world }: World) => {
        world.now += hours * HOUR;
      },
    })),
    // docs/android/release-steps.md, "Publish in Play Console": Publish sends a waiting halt or resume when nothing else
    // waits and no halt was asked after the resume.
    {
      name: "Publish for a halt or resume",
      run: async ({ play }, ghost) => {
        const waiting = rows(play);
        if (
          !waiting.every(
            ({ build, to }) => to === "halted" || (to === "resumed" && !ghost.stopped[build]),
          )
        )
          return;
        play.publish();
        return { googlePicked: waiting.some(({ to }) => to === "halted") };
      },
    },
    ...["19", "20"].flatMap((build): Event[] => [
      { name: `closed ${build}`, run: async (w) => void (await quietly(w.ask("closed", build))) },
      { name: `soaking ${build}`, run: async (w) => void (await quietly(w.ask("soaking", build))) },
      {
        name: `production ${build}`,
        run: async (w) => void (await quietly(w.ask("production", build))),
      },
      {
        name: `halted ${build}`,
        run: async (w, ghost) => {
          const done = await quietly(w.ask("halted", build));
          ghost.stopped[build] = ghost.asked[build] = true;
          if (done && !w.haltWaits)
            expect([w.play.current("alpha"), w.play.current("production")]).not.toContain(build);
          return { googlePicked: true };
        },
      },
      {
        name: `resumed ${build}`,
        run: async (w, ghost) => {
          if (await quietly(w.ask("resumed", build)))
            ghost.stopped[build] = ghost.asked[build] = false;
        },
      },
      ...(["none", "publish", "early"] as const).map(
        (choice): Event => ({
          name: `publishable ${build} ${choice}, then Publish`,
          run: async (w) => {
            const answer = await w
              .ask("publishable", build, { choice, replaces: build === "20" ? "19" : "" })
              .catch(() => "");
            // The command cannot tell a waiting resume from a build people get; Play Console's Publishing overview can.
            if (
              !answer.startsWith("Publish may be pressed now") ||
              rows(w.play).some(({ to }) => to === "resumed")
            )
              return;
            w.play.publish();
            return choice === "none" ? undefined : { published: choice };
          },
        }),
      ),
      ...(["halted", "completed"] as const).map(
        (status): Event => ({
          name: `Console ${status === "halted" ? "halts" : "resumes"} public ${build}`,
          run: async ({ play }, ghost) => {
            const release = (
              play.committed().tracks.production as { versionCodes: string[]; status: string }[]
            )[0]!;
            const live = play.current("production") === build;
            if (
              release.versionCodes[0] !== build ||
              (status === "halted" ? !live : release.status !== "halted")
            )
              return;
            play.console("production", build, status);
            ghost.stopped[build] = status === "halted";
            return { googlePicked: status === "halted" };
          },
        }),
      ),
    ]),
    {
      name: "Console sends 20 to testers",
      run: async ({ play, sendInConsole }, ghost) => {
        const held = JSON.stringify(play.committed().tracks.alpha).includes('"20"');
        if (held || play.inReview() || ghost.stopped["20"]) return;
        sendInConsole("20");
        ghost.byConsole = ["20"];
      },
    },
    {
      name: REPLACING,
      run: async (w) => void (await quietly(w.ask("closed", "20", { replaces: "19" }))),
    },
  ];
  /** Holds the rules after one event, from what new phones got before and after it. */
  function hold(
    { play, world }: World,
    ghost: Ghost,
    before: (string | undefined)[],
    said: Said,
    path: string,
  ) {
    if (play.canceled.length > 0) {
      expect(
        path.endsWith(REPLACING) && (ghost.stopped["19"] || ghost.asked["19"]),
        `${path}: only a replacement of a stopped build cancels a review`,
      ).toBe(true);
      play.canceled.length = 0;
    }
    const after = tracks.map((track) => play.current(track));
    for (const [index, build] of after.entries()) {
      if (!build || build === "18" || build === before[index]) continue;
      // A halt makes Google serve the build before, which the halt cannot choose; the command names a stopped one.
      if (!said?.googlePicked)
        expect(
          ghost.stopped[build],
          `${path}: halted build ${build} reached new phones`,
        ).toBeFalsy();
      if (index === 0) ghost.since[build] ??= world.now;
      if (index === 1 && !ghost.wasPublic.includes(build)) {
        expect(
          said?.published,
          `${path}: build ${build} went public without the captain's Publish`,
        ).toBeDefined();
        const hours = build === "20" && (ghost.stopped["19"] || ghost.asked["19"]) ? 6 : 24;
        const had = (world.now - (ghost.since[build] ?? world.now)) / HOUR;
        if (said?.published !== "early")
          expect(had, `${path}: hours testers had build ${build}`).toBeGreaterThanOrEqual(hours);
        ghost.wasPublic.push(build);
      }
    }
    const committed = tracks.flatMap((track) =>
      (play.committed().tracks[track] as { versionCodes: string[]; status: string }[])
        .filter(({ status }) => status === "completed")
        .flatMap(({ versionCodes }) => versionCodes),
    );
    const newestPublic = Math.max(18, ...ghost.wasPublic.map(Number));
    const onTheWay = new Set(
      [...committed, after[0]!].filter(
        (build) =>
          Number(build) > newestPublic && !ghost.stopped[build] && !ghost.byConsole.includes(build),
      ),
    );
    expect(
      [...onTheWay].length,
      `${path}: builds between testers and everyone`,
    ).toBeLessThanOrEqual(1);
  }

  /** Tries every event after every new state up to `steps` events past the `first` ones. */
  async function explore(haltWaits: boolean, first: string[], steps: number) {
    const w = release({ haltWaits });
    const keyOf = async (ghost: Ghost) => {
      const { committed, inReview, served } = w.play.save();
      const names = w.world.runs.filter(({ id }) => id > 100);
      const facts = ["19", "20"].map((build) => {
        const last = (step: string, passed: boolean) =>
          names.findLast(
            (run) =>
              run.display_title.endsWith(` ${build} to ${step}`) &&
              (!passed || run.conclusion === "success"),
          );
        const soaking = names.find(
          (run) =>
            run.display_title.endsWith(` ${build} to soaking`) && run.conclusion === "success",
        );
        const age = (since: number | undefined) =>
          since === undefined ? -1 : Math.min(24, Math.floor((w.world.now - since) / HOUR));
        return [
          (last("halted", false)?.id ?? 0) > (last("resumed", true)?.id ?? 0),
          age(soaking && Date.parse(soaking.created_at)),
          age(ghost.since[build]),
          !!ghost.stopped[build],
        ];
      });
      return JSON.stringify([
        committed.tracks,
        inReview !== undefined,
        served,
        facts,
        ghost.wasPublic,
        ghost.byConsole,
      ]);
    };
    const start: Ghost = { stopped: {}, asked: {}, since: {}, wasPublic: [], byConsole: [] };
    type State = {
      play: ReturnType<typeof w.play.save>;
      now: number;
      runs: GitHubRun[];
      ghost: Ghost;
      path: string;
    };
    for (const name of first) {
      const before = tracks.map((track) => w.play.current(track));
      hold(
        w,
        start,
        before,
        await events.find((event) => event.name === name)!.run(w, start),
        name,
      );
    }
    let edge: State[] = [
      {
        play: w.play.save(),
        now: w.world.now,
        runs: w.world.runs,
        ghost: start,
        path: first.join(" > "),
      },
    ];
    const seen = new Set([await keyOf(start)]);
    let reached = start.wasPublic;
    for (let step = 0; step < steps; step++) {
      const next: State[] = [];
      for (const state of edge) {
        for (const event of events) {
          w.play.restore(state.play);
          Object.assign(w.world, { now: state.now, runs: state.runs });
          w.requests.length = 0;
          const ghost = structuredClone(state.ghost);
          const before = tracks.map((track) => w.play.current(track));
          const path = `${state.path} > ${event.name}`;
          const said = await event.run(w, ghost);
          hold(w, ghost, before, said, path);
          const key = await keyOf(ghost);
          if (seen.has(key)) continue;
          seen.add(key);
          if (ghost.wasPublic.length > reached.length) reached = ghost.wasPublic;
          next.push({ play: w.play.save(), now: w.world.now, runs: w.world.runs, ghost, path });
        }
      }
      edge = next;
    }
    return reached;
  }

  const toPublic = [
    "closed 19",
    "Google decides",
    "publishable 19 none, then Publish",
    "soaking 19",
    "24 h pass",
    "production 19",
    "Google decides",
    "publishable 19 publish, then Publish",
  ];

  // Each start's last step makes a build public, so the exploration cannot pass by reaching too little.
  it.each([
    ["from a new build, when a halt takes effect at once", false, [], ["19"]],
    ["from a new build, when a halt waits behind Managed publishing", true, [], ["19"]],
    ["from a public build, when a halt takes effect at once", false, toPublic, ["19", "20"]],
    [
      "from a public build, when a halt waits behind Managed publishing",
      true,
      toPublic,
      ["19", "20"],
    ],
  ] as const)(
    "holds %s",
    async (_, haltWaits, first, reached) => {
      expect(await explore(haltWaits, [...first], 9)).toEqual(reached);
    },
    60_000,
  );
});
