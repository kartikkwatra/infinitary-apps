/**
 * The steps that take an Android build from testers to everyone (docs/android/release-steps.md). Each is one `move` of
 * android-release.yml, which `node scripts/android-release.ts move` runs through here:
 *
 *   closed       the build goes to testers, with three things to try; `REPLACES` names the stopped build it replaces
 *   soaking      reads that testers have the build, which starts its clock
 *   production   the build goes to Google's public review, which Managed publishing holds
 *   publishable  says whether Publish may be pressed in Play Console, where Managed publishing keeps that control:
 *                for testers, or for everyone on the captain's choice
 *   halted       nobody new gets the build
 *   resumed      a halted build goes out again
 *
 * A step is judged by Play's own tracks, so one done in Play Console counts. Play's API gives no times and keeps no
 * record of a stop whose halt it refused, so those two facts come from this workflow's own runs on GitHub.
 *
 *   node scripts/android-release.ts dry-run     prints every request a step sends to Play, and opens no connection
 */
import { ANDROID_PACKAGE, commitEdit, IN_REVIEW_BEHAVIOR, type Mode, moveBuild, type PlayCall, type Release } from "./android-release.ts";
import { splitLevel } from "./ci-job-names.mjs";
import { PLAY_PUBLISHED, phoneRuns, type PlayRelease, readGitHub, type Run } from "./phone-order.ts";

type Environment = Record<string, string | undefined>;
export type Step = Exclude<Mode, "upload" | "hand">;

const HOUR = 3_600_000;
/** How long testers hold a build before everyone may get it: a full day, or less for a fix alone. */
export const SOAK_HOURS = { build: 24, fixAlone: 6 } as const;

/** Play's limit for one language's What's new text. */
const WHATS_NEW_LIMIT = 500;

/** The job whose success dates testers having a build, by its purpose (docs/testing.md, "CI job names"). */
export const STEP_JOB = "Read or change the build on Play's tracks";

export type StepRequest = {
  step: Step;
  build: string;
  version: string;
  /** The stopped build this one replaces, or "" for none. */
  replaces: string;
  /** What's new for testers, on `closed` alone. */
  whatsNew: string;
  /** The captain's Publish choice, on `publishable` alone; `early` also accepts the testers' time falling short. */
  choice: "none" | "publish" | "early";
};

/** What's new for testers, from the three things to try, which a request separates with "|". */
export function whatsNewText(things: string): string {
  const three = things.split("|").map((thing) => thing.trim()).filter(Boolean);
  if (three.length !== 3) throw new Error('Name three things for testers to try, separated by "|".');
  const text = [
    "Please try three things:",
    ...three.map((thing, index) => `${index + 1}. ${thing}`),
    "If Infinitary closes, freezes or looks wrong, post in infinitary-feedback on Discord.",
  ].join("\n");
  const length = [...text].length;
  if (length > WHATS_NEW_LIMIT) throw new Error(`What's new has ${length} characters; Play takes ${WHATS_NEW_LIMIT}.`);
  return text;
}

const CHOICES = { none: "none", publish: "publish", "publish-before-testers-time": "early" } as const;

/** A step's own inputs, checked without reading anything. */
export function stepRequest(env: Environment, resolved: { mode: Mode; version: string; version_code: string }): StepRequest {
  const step = resolved.mode;
  if (step === "upload" || step === "hand") throw new Error("An upload is no step of a build Play already holds.");
  const replaces = env.REPLACES ?? "";
  const things = env.THINGS_TO_TRY ?? "";
  const choice = CHOICES[(env.CAPTAIN_CHOICE || "none") as keyof typeof CHOICES];
  if (!choice) throw new Error(`The captain's choice is one of ${Object.keys(CHOICES).join(", ")}.`);
  if (replaces) {
    if (step !== "closed" && step !== "publishable") throw new Error("Only closed and publishable name the stopped build this one replaces.");
    if (!/^[1-9]\d*$/.test(replaces) || Number(replaces) >= Number(resolved.version_code)) {
      throw new Error("Name the stopped build by its version code, which is lower than its replacement's.");
    }
  }
  if (things && step !== "closed") throw new Error("Only closed carries things for testers to try.");
  if (choice !== "none" && step !== "publishable") throw new Error("Only publishable takes the captain's Publish choice.");
  return { step, build: resolved.version_code, version: resolved.version, replaces, choice, whatsNew: step === "closed" ? whatsNewText(things) : "" };
}

/** A track as Play tells it twice: what the edit holds, and each release's place in review and rollout. */
type TrackView = { releases: Release[]; listed: PlayRelease[] };
export type PlayView = { closed: TrackView; production: TrackView };

/**
 * Where a build stands on a track. `pending` is any release Play holds that people do not get yet. A halt shows only in
 * the edit's view: Play lists a halted release as published, since it can be resumed.
 */
type Stage = "none" | "pending" | "live" | "halted";

const DRAFT = "RELEASE_LIFECYCLE_STATE_DRAFT";
const APPROVED = "RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED";
const UNSENT = "RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW";
const REJECTED = "RELEASE_LIFECYCLE_STATE_NOT_APPROVED";

const listedStates = (view: TrackView, build: string) =>
  view.listed.filter((release) => release.activeArtifacts?.some(({ versionCode }) => String(versionCode) === build)).map((release) => release.releaseLifecycleState);
const inEdit = (view: TrackView, build: string) => view.releases.find((release) => release.versionCodes?.includes(build));

export function stageOn(view: TrackView, build: string): Stage {
  const held = inEdit(view, build);
  if (held?.status === "halted") return "halted";
  const states = listedStates(view, build);
  if (states.includes(PLAY_PUBLISHED)) return "live";
  if (states.some((state) => state !== DRAFT)) return "pending";
  // A release the list does not name yet still counts, so a new one is never taken for absent.
  return held && held.status !== "draft" && states.length === 0 ? "pending" : "none";
}

const buildsOn = (view: TrackView) =>
  [...new Set([
    ...view.releases.flatMap((release) => release.versionCodes ?? []),
    ...view.listed.flatMap((release) => (release.activeArtifacts ?? []).map(({ versionCode }) => String(versionCode))),
  ])].sort((a, b) => Number(b) - Number(a));

const publishedOn = (view: TrackView) => buildsOn(view).filter((build) => listedStates(view, build).includes(PLAY_PUBLISHED));

/** The builds between testers and everyone: newer than any the public was given, and on a track. */
export function onTheWay(play: PlayView): string[] {
  const newestPublic = Number(publishedOn(play.production)[0] ?? 0);
  return [...new Set([...buildsOn(play.closed), ...buildsOn(play.production)])]
    .filter((build) => Number(build) > newestPublic)
    .filter((build) => stageOn(play.closed, build) !== "none" || stageOn(play.production, build) !== "none");
}

/** What this workflow's own runs say, which Play's API cannot. */
export type Records = {
  /** A halt was asked, by any halted request, and no later resumed request passed. */
  stopped(build: string): Promise<boolean>;
  /** When a soaking request first confirmed that testers have the build. */
  confirmedAt(build: string): Promise<number | null>;
  /** Whether the build is the stopped one plus one commit, in words that say why not. */
  fixAlone(build: string, stopped: string): Promise<{ alone: boolean; why: string }>;
  /** Refuses a resume when a halt was asked after this request. */
  noLaterHalt(build: string): Promise<void>;
};

type StepRun = Run & { created_at: string; run_started_at?: string };
type StepJob = { name: string; conclusion: string | null; completed_at: string | null };

/**
 * The records from GitHub's API. Each is read only when a step asks for it, so a halt of a build people already get
 * commits without waiting for one; a halt that takes the build out of a review asks which earlier build was stopped.
 */
export function githubRecords(env: Environment, request: typeof fetch = fetch): Records {
  const api = env.GITHUB_API_URL || "https://api.github.com";
  const read = async <T>(path: string): Promise<T> => {
    const repository = env.GITHUB_REPOSITORY ?? "";
    const token = env.GITHUB_TOKEN ?? "";
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !token) throw new Error("Missing GITHUB_REPOSITORY or GITHUB_TOKEN.");
    return readGitHub<T>(`/repos/${repository}${path}`, token, {
      patience: { pauseMs: 15_000, patienceMs: 5 * 60_000 },
      request: ((url: string, init?: RequestInit) => request(url.replace("https://api.github.com", api), { ...init, signal: AbortSignal.timeout(30_000) })) as typeof fetch,
    });
  };
  let listed: Promise<StepRun[]> | undefined;
  const runs = () =>
    (listed ??= phoneRuns((page) =>
      read(`/actions/workflows/android-release.yml/runs?branch=main&event=workflow_dispatch&per_page=100&page=${page}`),
    ) as Promise<StepRun[]>);
  const moves = async (build: string, step: Step) =>
    (await runs()).filter((run) => {
      const title = / — move build (\d+) to (\w+)$/.exec(run.display_title);
      return title?.[1] === build && title[2] === step;
    });
  /** The newest halt asked for; a rerun asks again. */
  const lastHalt = async (build: string) => Math.max(0, ...(await moves(build, "halted")).map((run) => Date.parse(run.run_started_at ?? run.created_at)));
  return {
    async stopped(build) {
      const resumed = (await moves(build, "resumed")).filter((run) => run.conclusion === "success").map((run) => Date.parse(run.created_at));
      const halted = await lastHalt(build);
      return halted > 0 && halted >= Math.max(0, ...resumed);
    },
    async noLaterHalt(build) {
      const own = await read<StepRun>(`/actions/runs/${env.GITHUB_RUN_ID ?? ""}`);
      if ((await lastHalt(build)) >= Date.parse(own.created_at)) {
        throw new Error(`Build ${build} was halted again after this request was made. Ask for its resume in a new request.`);
      }
    },
    async confirmedAt(build) {
      const times: number[] = [];
      for (const run of await moves(build, "soaking")) {
        const { jobs } = await read<{ jobs: StepJob[] }>(`/actions/runs/${run.id}/jobs?filter=all&per_page=100`);
        for (const job of jobs) {
          if (job.conclusion === "success" && job.completed_at && splitLevel(job.name)?.purpose === STEP_JOB) times.push(Date.parse(job.completed_at));
        }
      }
      return times.length > 0 ? Math.min(...times) : null;
    },
    async fixAlone(build, stopped) {
      const all = await runs();
      // A replacement's upload also names its source (android-release.yml's run-name).
      const uploadTitle = /^Infinitary for Android (\d+\.\d+\.\d+) — internal track(?: from [a-f0-9]{40})?$/;
      const versions = [stopped, build].map((code) => {
        const upload = all.find((run) => String(run.run_number) === code);
        const version = uploadTitle.exec(upload?.display_title ?? "")?.[1];
        // The tag job comes last, so only an upload that passed tagged its source. A version that passed twice keeps the
        // first build's tag, which then names another build's source.
        const tagged = all.filter((run) => run.conclusion === "success" && uploadTitle.exec(run.display_title)?.[1] === version);
        return tagged.length === 1 && tagged[0] === upload ? version : undefined;
      });
      if (versions.includes(undefined)) return { alone: false, why: "no android-v tag names each build's source alone" };
      let compared: { status?: string; ahead_by?: number };
      try {
        compared = await read(`/compare/android-v${versions[0]}...android-v${versions[1]}?per_page=1`);
      } catch (error) {
        return { alone: false, why: `the two sources could not be compared (${error instanceof Error ? error.message : String(error)})` };
      }
      const alone = compared.status === "ahead" && compared.ahead_by === 1;
      return { alone, why: `GitHub compares its source with build ${stopped}'s as ${compared.status ?? "unknown"}, ${compared.ahead_by ?? "an unknown number of"} commits ahead` };
    },
  };
}

type Change = { track: "alpha" | "production"; releases: Release[] };
type Outcome = { changes: Change[]; said: string };

/**
 * A stop asked here lasts until a resumed request, even when Play serves the build: Play may have refused the halt, or
 * serve the build again in a later halted one's place, and neither can be told from a resume in Play Console.
 */
const isStopped = async (play: PlayView, records: Records, build: string) =>
  stageOn(play.closed, build) === "halted" || stageOn(play.production, build) === "halted" || (await records.stopped(build));

/**
 * A track's releases without one that people do not have yet: what they have now goes back in its place. A build that
 * was halted under it stays halted. Play's list calls a halted release published and its edit shows only the pending
 * one, so with two published builds only a recorded stop tells them apart.
 */
async function withdrawn(view: TrackView, track: Change["track"], records: Records): Promise<Change> {
  const console = `Take it out in Play Console, Publishing overview, then send this request again.`;
  const [top, next] = publishedOn(view);
  if (!top) throw new Error(`The ${track} track has no published build to go back to. ${console}`);
  const back = (build: string, status: string): Release => {
    const name = view.listed.find((release) => release.activeArtifacts?.some(({ versionCode }) => String(versionCode) === build))?.releaseName;
    return { ...(name ? { name } : {}), versionCodes: [build], status };
  };
  if (await records.stopped(top)) {
    if (!next) throw new Error(`Build ${top} on the ${track} track is halted and Play lists no build under it. ${console}`);
    return { track, releases: [back(top, "halted"), back(next, "completed")] };
  }
  if (next) throw new Error(`Play lists builds ${top} and ${next} as published on the ${track} track, and nothing says which is halted. ${console}`);
  return { track, releases: [back(top, "completed")] };
}

/**
 * Why a stopped build cannot be named as the one a build replaces, or null when it can. A stop outlives its replacement
 * in the records, and must not let a later ordinary build cancel a review or take the shorter time.
 */
async function notReplaceable(play: PlayView, records: Records, replaces: string): Promise<string | null> {
  if (!(await isStopped(play, records, replaces))) return `Build ${replaces} was not halted, so nothing replaces it. Request halted for it first.`;
  const newer = publishedOn(play.production)[0];
  return newer && Number(newer) > Number(replaces) ? `Build ${newer} already replaced build ${replaces} for everyone.` : null;
}

/** What a build that is on a track, and that people do not have yet, waits for there. */
function waitsFor(view: TrackView, build: string): string {
  const states = listedStates(view, build);
  return states.includes(APPROVED) ? "Google approved it, and Publish waits for a publishable request in Play Console"
    : states.includes(REJECTED) ? "Google did not approve it"
    : states.includes(UNSENT) ? "it was never sent to Google's review: press Send for review in Play Console, Publishing overview"
    : "Google has not finished reviewing it";
}

const REVIEW = "Google reviews it before testers get it. Once it is approved, request publishable, press Publish in Play Console, then request soaking.";

async function closed(play: PlayView, records: Records, { build, replaces }: StepRequest): Promise<Outcome & { send: boolean }> {
  if (await isStopped(play, records, build)) throw new Error(`Build ${build} is halted. Send a new build that replaces it, or resume it when the captain asks.`);
  const newestPublic = publishedOn(play.production)[0];
  if (newestPublic && Number(newestPublic) >= Number(build)) throw new Error(`Everyone already has build ${newestPublic}, so phones would never take build ${build}.`);
  const refused = replaces ? await notReplaceable(play, records, replaces) : null;
  if (refused) throw new Error(refused);
  for (const other of onTheWay(play)) {
    if (other === build || other === replaces) continue;
    throw new Error(`Build ${other} is between testers and everyone, and only one build is at a time. Finish it, or request halted for it and name it as the build this one replaces.`);
  }
  const stage = stageOn(play.closed, build);
  if (stage === "live") return { send: false, changes: [], said: `Testers already have build ${build}. Request soaking next.` };
  if (stage === "pending" && !listedStates(play.closed, build).includes(REJECTED)) {
    return { send: false, changes: [], said: `Play already holds build ${build} for testers, and ${waitsFor(play.closed, build)}. ${REVIEW}` };
  }
  // Publish in Play Console sends every approved change at once, so a stopped build left there would go public with it.
  const left = replaces && stageOn(play.production, replaces) === "pending";
  return { send: true, changes: left ? [await withdrawn(play.production, "production", records)] : [], said: REVIEW };
}

function testersHave(play: PlayView, build: string): void {
  const stage = stageOn(play.closed, build);
  if (stage === "live") return;
  throw new Error(`Testers do not have build ${build}: ${stage === "none" ? "the closed test does not hold it" : waitsFor(play.closed, build)}.`);
}

async function notStopped(play: PlayView, records: Records, build: string): Promise<void> {
  if (await isStopped(play, records, build)) throw new Error(`Build ${build} is halted. It goes on only after a resumed request, which the captain asks for and which also records a resume made in Play Console.`);
}

async function production(play: PlayView, records: Records, { build }: StepRequest): Promise<Outcome & { send: boolean }> {
  await notStopped(play, records, build);
  const stage = stageOn(play.production, build);
  if (stage === "live") return { send: false, changes: [], said: `Everyone already has build ${build}.` };
  if (stage === "pending" && !listedStates(play.production, build).includes(REJECTED)) {
    return { send: false, changes: [], said: `Play already holds build ${build} for everyone, and ${waitsFor(play.production, build)}.` };
  }
  testersHave(play, build);
  const other = onTheWay(play).find((code) => code !== build);
  if (other) throw new Error(`Build ${other} is between testers and everyone too, and only one build is at a time.`);
  return { send: true, changes: [], said: "Managed publishing holds it after Google's review. Request publishable with the captain's choice before pressing Publish." };
}

const span = (ms: number) => `${Math.floor(ms / HOUR)} h ${Math.floor((ms % HOUR) / 60_000)} min`;

async function publishable(play: PlayView, records: Records, { build, replaces, choice }: StepRequest, now: number): Promise<{ said: string }> {
  if (stageOn(play.production, build) === "live") return { said: `Everyone already has build ${build}, so there is nothing to publish.` };
  if (choice === "none" && stageOn(play.production, build) === "none" && listedStates(play.closed, build).includes(APPROVED)) {
    await notStopped(play, records, build);
    const waiting = buildsOn(play.production).find((code) => stageOn(play.production, code) === "pending");
    if (waiting) throw new Error(`Do not press Publish for build ${build}: it would send build ${waiting}, which waits on production, to everyone too. Take that one out first, by a halted request or in Play Console.`);
    return { said: `Publish may be pressed now to give testers build ${build}. First read Publishing overview in Play Console: take out the store listing this build came with, which its production request sends again, and anything else but this build. Request soaking right after.` };
  }
  const missing: string[] = [];
  const need = async (check: () => Promise<void> | void) => {
    try {
      await check();
    } catch (error) {
      missing.push((error as Error).message);
    }
  };
  await need(() => notStopped(play, records, build));
  await need(() => testersHave(play, build));
  if (!listedStates(play.production, build).includes(APPROVED)) {
    missing.push(`Google has not approved build ${build} for everyone: ${stageOn(play.production, build) === "none" ? "production does not hold it" : waitsFor(play.production, build)}.`);
  }
  const other = onTheWay(play).find((code) => code !== build);
  if (other) missing.push(`Build ${other} is between testers and everyone too, and Publish would send both.`);
  let hours: number = SOAK_HOURS.build;
  let kind = "";
  if (replaces) {
    const refused = await notReplaceable(play, records, replaces);
    const fix = refused ? { alone: false, why: refused } : await records.fixAlone(build, replaces);
    if (fix.alone) hours = SOAK_HOURS.fixAlone;
    kind = fix.alone ? ` as a fix alone on build ${replaces}` : `, not the ${SOAK_HOURS.fixAlone} h of a fix alone: ${fix.why}`;
  }
  const since = await records.confirmedAt(build);
  const had = since === null ? 0 : now - since;
  const short = had < hours * HOUR;
  const time = since === null
    ? `No soaking request confirmed that testers have build ${build}; it needs ${hours} h with them${kind}.`
    : `Testers have had build ${build} for ${span(had)} of ${hours} h${kind}; that time ends ${new Date(since + hours * HOUR).toISOString()}.`;
  if (short && choice !== "early") missing.push(`${time} The captain's choice publish-before-testers-time accepts this.`);
  if (choice === "none") missing.push("The captain has not chosen Publish for it.");
  if (missing.length > 0) throw new Error(`Do not press Publish for build ${build}.\n${missing.join("\n")}`);
  return {
    said: `Publish may be pressed now for build ${build}, on the captain's choice${short ? `, which accepts that the testers' time is short. ${time}` : `. ${time}`} First check that Publishing overview in Play Console lists only this build and the store listing sent with it.`,
  };
}

async function halted(play: PlayView, records: Records, { build }: StepRequest): Promise<Outcome> {
  const changes: Change[] = [];
  const displaced = new Set<string>();
  const stages = [["alpha", play.closed], ["production", play.production]] as const;
  for (const [track, view] of stages) {
    const stage = stageOn(view, build);
    if (stage === "live") {
      for (const code of buildsOn(view)) if (code !== build && stageOn(view, code) === "pending") displaced.add(code);
      const releases = inEdit(view, build) ? view.releases : [{ versionCodes: [build] }];
      changes.push({ track, releases: releases.map((release) => (release.versionCodes?.includes(build) ? { ...release, status: "halted" } : release)) });
    }
    if (stage === "pending") changes.push(await withdrawn(view, track, records));
  }
  const reached = stages.some(([, view]) => stageOn(view, build) !== "none");
  if (changes.length === 0) {
    return { changes, said: reached ? `Play already halted build ${build}.` : `Build ${build} is on neither the closed test nor production, so nobody new gets it.` };
  }
  return {
    changes,
    said: `Phones that have build ${build} keep it, and others get the build before. Read in Play Console whether the halt waits behind Managed publishing; if it does, press Publish with only the halt listed, or Halt on the release itself.${[...displaced].map((code) => ` This took build ${code} out of the same track's review: request its step again.`).join("")}`,
  };
}

async function resumed(play: PlayView, records: Records, { build }: StepRequest): Promise<Outcome> {
  await records.noLaterHalt(build);
  const changes: Change[] = [];
  let served = false;
  let newer: string | undefined;
  for (const [track, view] of [["alpha", play.closed], ["production", play.production]] as const) {
    const held = inEdit(view, build);
    const over = buildsOn(view).find((code) => Number(code) > Number(build) && ["live", "pending"].includes(stageOn(view, code)));
    if (held?.status === "halted") changes.push({ track, releases: [{ ...held, status: held.userFraction === undefined ? "completed" : "inProgress" }] });
    else if (over) newer = over;
    else if (stageOn(view, build) === "live") served = true;
  }
  if (changes.length === 0 && !served && newer) throw new Error(`Build ${newer} took build ${build}'s place, so there is nothing of it to resume.`);
  for (const other of onTheWay(play)) {
    if (other !== build && !(await isStopped(play, records, other))) {
      throw new Error(`Build ${other} is between testers and everyone, and only one build is at a time. Finish it or halt it before build ${build} resumes.`);
    }
  }
  return { changes, said: `Build ${build} is no longer stopped. If it had not reached everyone, request production for it again.` };
}

async function readPlay(call: PlayCall, editId: string): Promise<PlayView> {
  const view = async (track: string): Promise<TrackView> => ({
    releases: ((await call("GET", `/edits/${editId}/tracks/${track}`)) as { releases?: Release[] }).releases ?? [],
    // Play answers a track with no release without a body.
    listed: ((await call("GET", `/tracks/${track}/releases`)) as { releases?: PlayRelease[] } | null)?.releases ?? [],
  });
  return { closed: await view("alpha"), production: await view("production") };
}

/**
 * Runs one step. `editId` is the edit that already holds the listing, which `closed` and `production` commit with the
 * build; the others open one of their own. Whatever refuses a step deletes the edit, so Play keeps nothing of it.
 */
export async function runStep(call: PlayCall, records: Records, request: StepRequest, { editId, now = Date.now() }: { editId?: string; now?: number } = {}): Promise<string> {
  const { step, build, version } = request;
  const id = editId ?? ((await call("POST", "/edits", {})) as { id: string }).id;
  let kept = true;
  try {
    const play = await readPlay(call, id);
    if (step === "closed" || step === "production") {
      const { send, changes, said } = await (step === "closed" ? closed : production)(play, records, request);
      if (!send) return said;
      for (const { track, releases } of changes) await call("PUT", `/edits/${id}/tracks/${track}`, { track, releases });
      kept = false;
      const moved = await moveBuild(call, id, step, build, version, {
        ...(request.whatsNew ? { releaseNotes: [{ language: "en-US", text: request.whatsNew }] } : {}),
        // Only a replacement may cancel a review: the stopped build's own is the one in its way.
        behavior: request.replaces ? "CANCEL_IN_REVIEW_AND_SUBMIT" : IN_REVIEW_BEHAVIOR,
      });
      return `${moved} ${said}`;
    }
    if (step === "soaking") {
      await notStopped(play, records, build);
      testersHave(play, build);
      return `Testers have build ${build}. Its time with them counts from this job's end, or from the first one that said so.`;
    }
    if (step === "publishable") return (await publishable(play, records, request, now)).said;
    const { changes, said } = await (step === "halted" ? halted : resumed)(play, records, request);
    if (changes.length === 0) return said;
    for (const { track, releases } of changes) await call("PUT", `/edits/${id}/tracks/${track}`, { track, releases });
    kept = false;
    await commitEdit(call, id, `build ${build}'s ${step} request`);
    const line = `Play committed build ${build} as ${step} on ${changes.map(({ track }) => track).join(" and ")}. ${said}`;
    return step === "halted" ? `${line}${await fallbackWarning(call, records, build)}` : line;
  } catch (error) {
    if (step !== "halted") throw error;
    throw new Error(
      `${(error as Error).message}\nPlay still gives build ${build} to new phones: press Halt on the release in Play Console now. The stop itself counts already, so build ${build} goes no further without a resumed request.`,
    );
  } finally {
    if (kept) await call("DELETE", `/edits/${id}`).catch(() => undefined);
  }
}

/** Google picks the build served in a halted one's place, and could pick one whose own halt it had refused. */
async function fallbackWarning(call: PlayCall, records: Records, build: string): Promise<string> {
  try {
    const { id } = (await call("POST", "/edits", {})) as { id: string };
    const play = await readPlay(call, id).finally(() => call("DELETE", `/edits/${id}`).catch(() => undefined));
    for (const [name, view] of [["testers", play.closed], ["everyone", play.production]] as const) {
      const served = view.releases.find((release) => release.status === "completed")?.versionCodes?.[0];
      if (served && served !== build && (await records.stopped(served))) {
        return ` Play now gives ${name} build ${served}, which was stopped too: pause that track in Play Console until the replacement is out.`;
      }
    }
    return "";
  } catch (error) {
    return ` What Play serves in its place could not be read (${error instanceof Error ? error.message : String(error)}); read it in Play Console.`;
  }
}

/** The state a dry run assumes: the build is where its step starts from, over build `before`, which everyone has. */
function assumedPlay({ step, build, version, replaces }: StepRequest) {
  const before = String(Number(replaces || build) - 1);
  const release = (code: string, name: string): Release => ({ name, versionCodes: [code], status: "completed" });
  const listed = (code: string, name: string, releaseLifecycleState = PLAY_PUBLISHED): PlayRelease => ({ releaseName: name, activeArtifacts: [{ versionCode: Number(code) }], releaseLifecycleState });
  const base: TrackView = { releases: [release(before, "before")], listed: [listed(before, "before")] };
  const mine: TrackView = { releases: [release(build, version)], listed: [listed(build, version)] };
  const stopped: TrackView = { releases: [{ ...release(build, version), status: "halted" }, release(before, "before")], listed: [listed(build, version), listed(before, "before")] };
  const sent = (code: string, name: string, state: string): TrackView => ({ releases: [release(code, name)], listed: [listed(code, name, state), ...base.listed] });
  const play: Record<Step, [PlayView, string]> = {
    closed: replaces
      ? [{ closed: { releases: [release(replaces, "stopped")], listed: [listed(replaces, "stopped")] }, production: sent(replaces, "stopped", "RELEASE_LIFECYCLE_STATE_IN_REVIEW") }, `testers have build ${replaces}, which was stopped during its public review`]
      : [{ closed: base, production: base }, "no other build is on its way"],
    soaking: [{ closed: mine, production: base }, "testers have the build"],
    production: [{ closed: mine, production: base }, "testers have the build"],
    publishable: [{ closed: mine, production: sent(build, version, APPROVED) }, "testers had the build for its set time and Google approved it for everyone"],
    halted: [{ closed: mine, production: mine }, "everyone has the build"],
    resumed: [{ closed: stopped, production: stopped }, "the build was public when it was halted"],
  };
  return play[step];
}

/** Every request a step sends to Play, from the step's own code answered in memory; it opens no connection. */
export async function dryRun(request: StepRequest): Promise<string> {
  const lines: string[] = [];
  const [play, assumed] = assumedPlay(request);
  const call: PlayCall = async (method, path, body) => {
    lines.push(`${method} https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${ANDROID_PACKAGE}${path}${body === undefined ? "" : `\n  ${JSON.stringify(body)}`}`);
    if (method === "POST" && path === "/edits") return { id: "EDIT" };
    if (method !== "GET") return null;
    if (path.endsWith("/tracks/internal")) return { releases: [{ name: request.version, versionCodes: [request.build], status: "completed" }] };
    const view = path.includes("/tracks/alpha") ? play.closed : play.production;
    return { releases: path.startsWith("/edits/") ? view.releases : view.listed };
  };
  const records: Records = {
    stopped: async (build) => build === request.replaces,
    confirmedAt: async () => 0,
    fixAlone: async () => ({ alone: true, why: "" }),
    noLaterHalt: async () => undefined,
  };
  const listing = request.step === "closed" || request.step === "production";
  await runStep(call, records, { ...request, ...(request.step === "publishable" ? { choice: "publish" as const } : {}) }, listing ? { editId: "EDIT" } : {});
  return [
    `Dry run: nothing was sent. These are ${request.step}'s requests to Google Play for build ${request.build} (${request.version}) when ${assumed}. EDIT stands for the id Play gives.`,
    ...(listing ? ["Gradle Play Publisher opens EDIT and puts the store listing in it first."] : []),
    ...lines,
  ].join("\n");
}
