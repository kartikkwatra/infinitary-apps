/**
 * Looks at the Android build that is on its way to everyone, every hour (docs/android/soak-check.md): reads Google
 * Play's tracks, Google's crash and freeze lists and Diagnostics' phone counts, judges them (scripts/android-soak.ts),
 * halts a public build that must stop, and leaves a record the crew's rule hears.
 *
 *   node scripts/android-soak-check.ts look     one look, as android-soak.yml runs it
 *   node scripts/android-soak-check.ts print <build> <folder> <Diagnostics website id>
 *                                               writes the numbers behind a build's verdict to <folder>, since a run that
 *                                               holds secrets returns no output; changes and records nothing
 *
 * The repository is public, so its logs and records name what is short or wrong and never how many phones there are;
 * only `print`, run by hand, shows counts. Plain Node type stripping, no install.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ANDROID_PACKAGE, playCaller, playToken } from "./android-release.ts";
import { APPROVED, githubRecords, listedStates, onTheWay, type PlayView, publishedOn, REJECTED, readPlay, stageOn } from "./android-release-steps.ts";
import { advance, type Fault, HOUR, judge, type Look, type PlayStage, type Readings, readsNow, type Wake, WAKES, type Watch } from "./android-soak.ts";

type Environment = Record<string, string | undefined>;
type World = { request?: typeof fetch; now?: number; log?: (line: string) => void };

const REPORTING = `https://playdeveloperreporting.googleapis.com/v1beta1/apps/${ANDROID_PACKAGE}`;
const DIAGNOSTICS = "https://diagnostics.getinfinitary.com/api";

/** Where the records live: GitHub deployments of an environment that deploys nothing. */
const RECORDS = "android-soak";
/** The records' names. The crew's two rules each listen to one (docs/android/soak-check.md, "The rules"). */
export const TASKS = { wake: "android-soak-wake", quiet: "android-soak-look", start: "android-build-start", skip: "android-build-skip" } as const;

async function answer<T>(request: typeof fetch, what: string, url: string, init: RequestInit): Promise<T> {
  const response = await request(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${what} answered HTTP ${response.status}.`);
  return (text ? JSON.parse(text) : null) as T;
}

const json = (token: string, body?: unknown): RequestInit => ({
  method: body === undefined ? "GET" : "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

// ---- Google's reporting service ----

type GoogleTime = { year?: number; month?: number; day?: number; hours?: number; timeZone?: { id?: string }; utcOffset?: string };
type Freshness = { freshnessInfo?: { freshnesses?: { aggregationPeriod?: string; latestEndTime?: GoogleTime }[] } };

/** Google's time as a moment. Its days are Pacific, read here as UTC-8: summer's hour matters to no limit. */
const moment = ({ year = 0, month = 1, day = 1, hours = 0, timeZone }: GoogleTime) =>
  Date.UTC(year, month - 1, day, hours) + (timeZone?.id === "America/Los_Angeles" ? 8 * HOUR : 0);

const freshest = ({ freshnessInfo }: Freshness, period?: string) =>
  (freshnessInfo?.freshnesses ?? [])
    .filter(({ aggregationPeriod, latestEndTime }) => latestEndTime && (!period || aggregationPeriod === period))
    .sort((a, b) => moment(b.latestEndTime!) - moment(a.latestEndTime!))[0]?.latestEndTime;

type Asked = { build: string; since: number; now: number };

/** How far back a crash of the public build counts as one it already had. */
const HISTORY_HOURS = 60 * 24;

/** Crashes and freezes Google lists for one build that the public build it goes out over did not have. */
export async function readFaults(token: string, { build, since, now, over }: Asked & { over: string | null }, request: typeof fetch = fetch): Promise<Readings["play"]> {
  const read = <T>(path: string) => answer<T>(request, "Google's reporting service", `${REPORTING}${path}`, json(token));
  const end = freshest(await read<Freshness>("/errorCountMetricSet"));
  if (!end) throw new Error("Google does not say how recent its crash list is.");
  const kinds: Record<string, Fault["kind"]> = { CRASH: "crash", APPLICATION_NOT_RESPONDING: "freeze", ANR: "freeze" };
  const faultsOf = async (code: string, from: number): Promise<Fault[]> => {
    const query = new URLSearchParams({ filter: `versionCode = ${code}`, pageSize: "100" });
    // Google takes whole hours only.
    for (const [name, time] of [["startTime", Math.floor(from / HOUR) * HOUR], ["endTime", Math.ceil(now / HOUR) * HOUR]] as const) {
      const at = new Date(time);
      for (const [part, value] of [["year", at.getUTCFullYear()], ["month", at.getUTCMonth() + 1], ["day", at.getUTCDate()], ["hours", at.getUTCHours()]] as const) {
        query.set(`interval.${name}.${part}`, String(value));
      }
    }
    const faults: Fault[] = [];
    let page = "";
    do {
      const listed = await read<{ errorIssues?: { name?: string; type?: string; distinctUsers?: string }[]; nextPageToken?: string } | null>(`/errorIssues:search?${query}${page && `&pageToken=${encodeURIComponent(page)}`}`);
      for (const { name = "", type = "", distinctUsers } of listed?.errorIssues ?? []) {
        const kind = kinds[type];
        // Google's estimate can say 0 for an issue it lists.
        if (kind) faults.push({ id: name.split("/").at(-1)!, kind, people: Math.max(1, Number(distinctUsers ?? 1)) });
      }
      page = listed?.nextPageToken ?? "";
    } while (page);
    return faults;
  };
  // An issue's own firstAppVersion counts only the reports a search matched, so a search for one build always names
  // that build. What the public build already had takes a search of its own.
  const [mine, before] = await Promise.all([faultsOf(build, since), over === null ? [] : faultsOf(over, now - HISTORY_HOURS * HOUR)]);
  const had = new Set(before.map(({ id }) => id));
  return { at: Math.min(now, moment(end)), value: mine.filter(({ id }) => !had.has(id)) };
}

/** The newest daily share of the build's people with a crash and with a freeze, null while Google shows none. */
export async function readRates(token: string, { build, since, now }: Asked, request: typeof fetch = fetch): Promise<Readings["rates"]> {
  type Row = { startTime?: GoogleTime; dimensions?: { dimension?: string; stringValue?: string; int64Value?: string }[]; metrics?: { decimalValue?: { value?: string } }[] };
  const one = async (set: string, metric: string) => {
    const what = "Google's reporting service";
    const end = freshest(await answer<Freshness>(request, what, `${REPORTING}/${set}`, json(token)), "DAILY");
    if (!end) throw new Error("Google does not say how recent its rates are.");
    const at = moment(end);
    if (at <= since) return { at, value: null };
    const zone = { timeZone: { id: "America/Los_Angeles" } };
    const day = ({ year, month, day }: GoogleTime) => ({ year, month, day, ...zone });
    const first = new Date(since - 8 * HOUR);
    const { rows = [] } = await answer<{ rows?: Row[] }>(request, what, `${REPORTING}/${set}:query`, json(token, {
      timelineSpec: { aggregationPeriod: "DAILY", startTime: day({ year: first.getUTCFullYear(), month: first.getUTCMonth() + 1, day: first.getUTCDate() }), endTime: day(end) },
      dimensions: ["versionCode"],
      metrics: [metric],
      filter: `versionCode = ${build}`,
      pageSize: 100,
    }));
    const newest = rows
      .filter(({ dimensions }) => dimensions?.some(({ stringValue, int64Value }) => (stringValue ?? int64Value) === build))
      .sort((a, b) => moment(b.startTime ?? {}) - moment(a.startTime ?? {}))[0];
    const value = newest?.metrics?.[0]?.decimalValue?.value;
    return { at, value: value === undefined ? null : Number(value) };
  };
  const [crash, freeze] = await Promise.all([one("crashRateMetricSet", "userPerceivedCrashRate"), one("anrRateMetricSet", "userPerceivedAnrRate")]);
  return { at: Math.min(now, crash.at, freeze.at), value: { crash: crash.value, freeze: freeze.value } };
}

// ---- Diagnostics ----

/** An event a phone sends only once someone has joined a computer, sent a message or answered a card. */
const USED = ["ios_ftue_joined", "ios_ftue_first_message", "ios_message_sent", "ios_card_answered"];

/** How many phones used the version, by API level, and how many started after a crash or a freeze of it. */
export async function readPhones({ user, password, website }: { user: string; password: string; website: string }, { version, since, now }: { version: string; since: number; now: number }, request: typeof fetch = fetch): Promise<Readings["phones"]> {
  const what = "Diagnostics";
  const { token } = await answer<{ token: string }>(request, what, `${DIAGNOSTICS}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ username: user, password }),
  });
  type Match = { property: string; operator: "eq" | "c"; value: string };
  // A funnel is Diagnostics' one report that counts people by several facts of one event. It needs two steps, so the
  // second is one nobody takes, and the first step's people are the answer.
  const phones = async (events: readonly string[], ...matches: Match[]) => {
    const steps = await answer<{ visitors?: number }[]>(request, what, `${DIAGNOSTICS}/reports/funnel`, json(token, {
      websiteId: website,
      type: "funnel",
      filters: { hostname: "ios", event: events.join(",") },
      parameters: {
        startDate: new Date(since).toISOString(),
        endDate: new Date(now).toISOString(),
        window: 60,
        steps: [
          { type: "event", value: "ios_*", filters: [{ property: "version", operator: "eq", value: version }, { property: "device", operator: "c", value: "android_" }, ...matches] },
          { type: "path", value: "/no-such-page" },
        ],
      },
    }));
    const count = steps?.[0]?.visitors;
    if (typeof count !== "number") throw new Error("Diagnostics gave no count.");
    return count;
  };
  const on = (api: string): Match => ({ property: "android_api", operator: "eq", value: api });
  const ended = (value: string): Match => ({ property: "last_run", operator: "c", value });
  const [used, sixteen, seventeen, crashed, frozen] = await Promise.all([
    phones(USED),
    phones(USED, on("36")),
    phones(USED, on("37")),
    phones(["ios_launch"], ended("crash")),
    phones(["ios_launch"], ended("not_responding")),
  ]);
  return { at: now, value: { used, byApi: { "36": sixteen, "37": seventeen }, crashed, frozen } };
}

/** Every reading but the crew's own. One that fails is missing and says why; the others still count. */
async function readAll(env: Environment, asked: Asked & { version: string; over: string | null; everyone: boolean }, request: typeof fetch, log: (line: string) => void): Promise<Omit<Readings, "reports">> {
  const tried = async <T>(what: string, read: () => Promise<T | null>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      log(`${what} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
  const token = await tried("Google's reporting service", () => playToken(env.ANDROID_PUBLISHER_CREDENTIALS ?? "", request, Date.now, "playdeveloperreporting"));
  const [play, rates, phones] = await Promise.all([
    token ? tried("Google's crash list", () => readFaults(token, asked, request)) : null,
    token && asked.everyone ? tried("Google's rates", () => readRates(token, asked, request)) : null,
    tried("Diagnostics", () => {
      const { DIAGNOSTICS_USER: user, DIAGNOSTICS_PASSWORD: password, DIAGNOSTICS_WEBSITE: website } = env;
      if (!user || !password || !website) throw new Error("DIAGNOSTICS_USER, DIAGNOSTICS_PASSWORD or DIAGNOSTICS_WEBSITE is not set.");
      return readPhones({ user, password, website }, asked, request);
    }),
  ]);
  return { play, rates, phones };
}

// ---- The records on GitHub ----

type Deployment = { task: string; payload: unknown; creator?: { login?: string } | null };
type Submission = { submission: number };

function github(env: Environment, request: typeof fetch) {
  const repository = env.GITHUB_REPOSITORY || "infinitary-labs/infinitary-apps";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error("GITHUB_REPOSITORY is not owner/name.");
  const base = `${env.GITHUB_API_URL || "https://api.github.com"}/repos/${repository}`;
  const headers = { accept: "application/vnd.github+json", ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) };
  const read = <T>(path: string) => answer<T>(request, "GitHub", `${base}${path}`, { headers });
  const send = (path: string, body: unknown) => answer<unknown>(request, "GitHub", `${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return {
    read,
    send,
    /** Newest first. Only this workflow's own token writes one that counts, so nobody else can talk a build past its bars. */
    async records(): Promise<{ watches: Watch[]; submission: number | null }> {
      const listed = (await read<Deployment[]>(`/deployments?environment=${RECORDS}&per_page=100`)).filter(({ creator }) => creator?.login === "github-actions[bot]");
      const payloads = listed.map(({ task, payload }) => ({ task, payload: (typeof payload === "string" ? JSON.parse(payload) : payload) as Watch & Submission }));
      const ofTask = (...tasks: string[]) => payloads.filter(({ task }) => tasks.includes(task)).map(({ payload }) => payload);
      const watches = new Map<string, Watch>();
      for (const watch of ofTask(TASKS.wake, TASKS.quiet)) if (!watches.has(watch.build)) watches.set(watch.build, watch);
      return { watches: [...watches.values()], submission: ofTask(TASKS.start, TASKS.skip)[0]?.submission ?? null };
    },
    record: (task: string, description: string, payload: Watch | Submission) =>
      send("/deployments", {
        ref: "main",
        task,
        environment: RECORDS,
        // GitHub takes 140 characters.
        description: description.slice(0, 140),
        payload,
        auto_merge: false,
        required_contexts: [],
        production_environment: false,
      }),
  };
}

/** The newest iPhone version sent to App Store review, from the journal app-store.yml keeps in its own issues. */
export async function newestSubmission(read: <T>(path: string) => Promise<T>, now: number): Promise<number> {
  const since = new Date(now - 3 * 24 * HOUR).toISOString();
  const mine = (author?: { login?: string } | null) => author?.login === "github-actions[bot]";
  let newest = 0;
  const issues = await read<{ number: number; body?: string | null; user?: { login?: string } }[]>(`/issues?state=all&creator=${encodeURIComponent("github-actions[bot]")}&since=${since}&per_page=100`);
  for (const { number, body, user } of issues) {
    if (!mine(user) || !/^<!-- infinitary-app-store-submission:v1:[0-9a-f]{64}:record -->$/m.test(body ?? "")) continue;
    const comments = await read<{ id: number; body?: string; user?: { login?: string } }[]>(`/issues/${number}/comments?since=${since}&per_page=100`);
    for (const comment of comments) {
      const event = /^<!-- infinitary-app-store-submission:v1:[0-9a-f]{64}:event -->\s+```json\n([\s\S]*?)\n```/.exec(comment.body ?? "")?.[1];
      if (mine(comment.user) && event && (JSON.parse(event) as { kind?: string }).kind === "submission_completed") newest = Math.max(newest, comment.id);
    }
  }
  return newest;
}

// ---- One look ----

function stageOf(view: PlayView["closed"], build: string): PlayStage {
  const stage = stageOn(view, build);
  if (stage !== "pending") return stage;
  const states = listedStates(view, build);
  return states.includes(APPROVED) ? "approved" : states.includes(REJECTED) ? "rejected" : "pending";
}

/** The version Play shows for a build: its release's name, which our workflow writes as `0.3.0` and Play Console as `25 (0.3.0)`. */
const versionOf = (play: PlayView, build: string) => {
  const names = [play.closed, play.production].flatMap(({ listed, releases }) => [
    ...listed.filter(({ activeArtifacts }) => activeArtifacts?.some(({ versionCode }) => String(versionCode) === build)).map(({ releaseName }) => releaseName),
    ...releases.filter(({ versionCodes }) => versionCodes?.includes(build)).map(({ name }) => name),
  ]);
  const version = names
    .map((name) => (name?.startsWith(`${build} (`) && name.endsWith(")") ? name.slice(build.length + 2, -1) : name))
    .find((name) => /^\d+\.\d+\.\d+$/.test(name ?? ""));
  if (!version) throw new Error(`Play names no version for build ${build}.`);
  return version;
};

/** The words of a record: what the crew does now, or where the build stands. */
const wordsFor = (watch: Watch, wakes: readonly Wake[]) =>
  `Android ${watch.version}, build ${watch.build}: ${wakes.length > 0 ? wakes.map((wake) => WAKES[wake]).join("; ") : `${watch.verdict}, ${watch.phase}`}`;

export async function look(env: Environment, { request = fetch, now = Date.now(), log = console.log }: World = {}): Promise<void> {
  if (env.REPORTS && !["none", "blocking"].includes(env.REPORTS)) throw new Error("REPORTS is none or blocking.");
  const hub = github(env, request);
  const { watches, submission } = await hub.records();
  const call = playCaller(await playToken(env.ANDROID_PUBLISHER_CREDENTIALS ?? "", request), request);
  const { id } = (await call("POST", "/edits", {})) as { id: string };
  const play = await readPlay(call, id).finally(() => call("DELETE", `/edits/${id}`).catch(() => undefined));
  const problems: unknown[] = [];

  const way = onTheWay(play);
  const last = publishedOn(play.production)[0];
  // A public build stays watched while the next one is with testers.
  const builds = [way[0], last].filter((build): build is string => build !== undefined);
  if (env.REPORTS && way[0] !== env.BUILD) throw new Error(`Testers' reports are read for the build on its way, ${way[0] ?? "and none is"}.`);
  const records = githubRecords(env, request);
  for (const build of builds) {
    const mine = watches.find((watch) => watch.build === build) ?? null;
    // An older public build came before the check, or its watch ended.
    if (mine?.phase === "over" || (!mine && build === last && watches.some((watch) => Number(watch.build) > Number(build)))) continue;
    try {
      const version = mine?.version ?? versionOf(play, build);
      const testers = stageOf(play.closed, build);
      const everyone = stageOf(play.production, build);
      const replaced = watches.find((watch) => watch.phase === "stopped" && Number(watch.build) < Number(build) && Number(watch.build) >= Number(last ?? 0));
      const replaces = mine ? mine.replaces : (replaced?.build ?? null);
      const over = mine ? mine.over : replaced ? replaced.over : (publishedOn(play.production).find((code) => Number(code) < Number(build)) ?? null);
      const confirmedAt = testers === "none" ? null : await records.confirmedAt(build);
      const stopped = testers === "halted" || everyone === "halted" || (await records.stopped(build));
      const live = everyone === "live" || everyone === "halted";
      const since = live ? (mine?.publicSince ?? now) : (confirmedAt ?? now);
      const phase = live ? "everyone" : testers === "live" || testers === "halted" ? "testers" : "google";
      const first = watches.length === 0;
      const reads = !(live && first) && (Boolean(env.REPORTS) || env.GITHUB_EVENT_NAME === "workflow_dispatch" || readsNow(phase, live ? since : null, now));
      const seen: Look = {
        now, build, version, first, testers, everyone, stopped, confirmedAt, replaces, over,
        fixAlone: replaces !== null && (await records.fixAlone(build, replaces)).alone,
        // Google counts whole hours, and people had a public build before the look that first saw it.
        readings: reads && phase !== "google" ? await readAll(env, { build, version, since: since - HOUR, now, over, everyone: live }, request, log) : null,
        reports: build === env.BUILD ? ((env.REPORTS || null) as Look["reports"]) : null,
      };
      const { watch, wakes, halt } = advance(mine, seen);
      const words = wordsFor(watch, wakes);
      log(`${words}${watch.causes.length > 0 ? `\nStops for: ${watch.causes.join(", ")}` : ""}${watch.missing.length > 0 ? `\nMissing: ${watch.missing.join("; ")}` : ""}`);
      const keep = async (task: string, said: string, kept: Watch) => {
        try {
          await hub.record(task, said, kept);
        } catch (error) {
          problems.push(error);
        }
      };
      // The record comes first, so a halt GitHub refuses is asked again at the next look, from the causes it kept.
      if (JSON.stringify(watch) !== JSON.stringify(mine)) await keep(wakes.length > 0 ? TASKS.wake : TASKS.quiet, words, watch);
      if (halt) {
        try {
          await hub.send("/actions/workflows/android-release.yml/dispatches", { ref: "main", inputs: { version, move: "halted", build } });
          log(`Asked android-release.yml to halt build ${build}.`);
        } catch (error) {
          problems.push(error);
          const told = "press-halt";
          if (!watch.told.includes(told)) await keep(TASKS.wake, wordsFor(watch, [told]), { ...watch, told: [...watch.told, told] });
        }
      }
    } catch (error) {
      problems.push(error);
    }
  }

  try {
    const newest = await newestSubmission(hub.read, now);
    if (submission === null) await hub.record(TASKS.skip, "Listens for the next iPhone version sent to App Store review", { submission: newest });
    else if (newest > submission) {
      if (way[0]) await hub.record(TASKS.skip, `An iPhone version went to App Store review; build ${way[0]} is still on its way`, { submission: newest });
      else await hub.record(TASKS.start, "An iPhone version went to App Store review and no Android build is on its way", { submission: newest });
    }
  } catch (error) {
    problems.push(error);
  }
  if (problems.length > 0) throw new AggregateError(problems, problems.map((problem) => (problem instanceof Error ? problem.message : String(problem))).join("\n"));
}

/** The numbers behind one build's verdict, for the crew's card. Reads GitHub without a sign-in, since its records are public. */
export async function print(env: Environment, { request = fetch, now = Date.now(), log = console.log }: World = {}): Promise<string> {
  const { watches } = await github(env, request).records();
  const watch = watches.find(({ build }) => build === env.BUILD);
  if (!watch) throw new Error(`The check has no record of build ${env.BUILD || "(name one)"}.`);
  const everyone = watch.publicSince !== null;
  const since = watch.publicSince ?? watch.testersSince;
  const readings = { ...(await readAll(env, { build: watch.build, version: watch.version, since: (since ?? now) - HOUR, now, over: watch.over, everyone }, request, log)), reports: watch.reports };
  const { verdict, missing, causes } = judge({ audience: everyone ? "everyone" : "testers", since, hours: watch.hours, readings, known: watch.known, now });
  const phones = readings.phones?.value;
  const people = (kind: Fault["kind"]) => readings.play?.value.filter((fault) => fault.kind === kind).map(({ id, people: count }) => `${id} (${count})`).join(", ") || "none";
  return [
    `Android ${watch.version}, build ${watch.build}: ${verdict}`,
    `Hours with ${everyone ? "everyone" : "testers"}: ${since === null ? "not started" : ((now - since) / HOUR).toFixed(1)}`,
    phones ? `Phones that used it: ${phones.used}; Android 16: ${phones.byApi["36"]}; Android 17: ${phones.byApi["37"]}` : "Phones that used it: not read",
    phones ? `Phones that started after a crash: ${phones.crashed}; after a freeze: ${phones.frozen}` : "Phones that crashed: not read",
    readings.play ? `New crashes on Google Play (people): ${people("crash")}; new freezes: ${people("freeze")}; as of ${new Date(readings.play.at).toISOString()}` : "New crashes on Google Play: not read",
    ...(everyone ? [`Google's rates: ${JSON.stringify(readings.rates?.value ?? "not read")}`] : []),
    `Testers' reports: ${watch.reports?.value ?? "not read"}`,
    ...(causes.length > 0 ? [`Stops for: ${causes.join(", ")}`] : []),
    ...(missing.length > 0 ? [`Missing: ${missing.join("; ")}`] : []),
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const log = (line: string) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  const [command, build = "", folder = "", website = ""] = process.argv.slice(2);
  const printed = async () => {
    if (!build || !folder || !website) throw new Error("Use print <build> <folder> <Diagnostics website id>.");
    const why: string[] = [];
    const said = await print({ ...process.env, BUILD: build, DIAGNOSTICS_WEBSITE: website }, { log: (line) => why.push(line) });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `android-build-${build}.txt`), `${[said, ...why].join("\n")}\n`);
  };
  const run = command === "look" ? look(process.env, { log }) : command === "print" ? printed() : Promise.reject(new Error("Use look or print."));
  run.catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
