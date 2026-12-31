/**
 * The list step of `intake-closing.yml`, with no model (docs/outside-intake.md, "Closed on GitHub"):
 * which welcomed issues the closers read next, and which open issues still lack a digest. Its state,
 * kept in a run artifact, holds the release each issue was last read at with the files that answer
 * rests on, the day's counts and failed digests, and until when the plan's allowance runs short.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PR_WELCOME } from "../../intake-labels.mjs";
import { GITHUB_CLOSES } from "../sending.mjs";
import { dayOf, FULL_BATCH } from "./day.mjs";
import { newestDigests, readDigestFiles, readOpenIssues } from "./digest-store.mjs";
import { newestOutsideAct, owesReply, readMetas } from "./gate.mjs";
import { gitHubReader } from "./github.mjs";
import { readReleases } from "./releases.mjs";

/** Reading one issue took about 350,000 tokens where these were tried, nearly all of them cached input. */
export const ISSUES_PER_RUN = 20;
export const ISSUES_PER_DAY = 100;
/** A start by hand is outside the day's count; its job can still finish this many. */
export const ISSUES_BY_HAND = 100;
/** Digests the reader makes in one run, in batches of at most 20. */
export const DIGEST_BATCHES = 5;
/** The day's digests beside those a start by hand asks for: every open issue has one within three days. */
export const DIGESTS_PER_DAY = 600;
/** How long the hourly run rests when the plan ran short and nothing said until when: the plan's shortest window. */
const REST_MS = 5 * 60 * 60_000;
/** Issues whose facts one run reads from GitHub to find `ISSUES_PER_RUN` that could close. */
const LOOKS_PER_RUN = 60;
/** The workflows whose work on the same plan comes before this one's. */
export const GOES_FIRST = ["intake-shadow.yml"];

/** Whether a run that goes first on the plan is waiting or under way. */
export async function othersRun(gh) {
  for (const workflow of GOES_FIRST)
    for (const status of ["queued", "in_progress"]) {
      const { total_count: count } = await gh.read(`/{repo}/actions/workflows/${workflow}/runs?status=${status}&per_page=1`);
      if (count > 0) return true;
    }
  return false;
}

/** The newest stable release, or null; an alpha never starts a reading. */
export const newestStable = (releases) =>
  releases.filter((release) => !release.prerelease).reduce((newest, each) => (!newest || Date.parse(each.publishedAt) > Date.parse(newest.publishedAt) ? each : newest), null);

/**
 * The welcomed issues to read since `release`, oldest first: those opened before it that no closer
 * read at it, and of those one read at an earlier release, only the ones whose answer rests on a
 * file that changed since. `changed(from, to)` is the set of files that differ between two tags.
 */
export function owedReadings({ open, read, release, changed }) {
  if (!release) return [];
  return open
    .filter((issue) => issue.labels.includes(PR_WELCOME) && Date.parse(issue.createdAt) < Date.parse(release.publishedAt))
    .filter(({ number }) => {
      const before = read[number];
      if (!before) return true;
      if (before.at === release.tag) return false;
      return !before.files?.length || before.files.some((file) => changed(before.at, release.tag).has(file));
    })
    .sort((a, b) => a.number - b.number)
    .map((issue) => issue.number);
}

/**
 * The batches the reader digests in one run, each a list of numbers, and `counted`, how many of them
 * the day's limit counts. `named` are the ones a start by hand needs, and `lacking` every other issue
 * whose digest is missing or out of date. One that failed today is read once more by itself, since
 * the issue that spoiled its batch may be another, and after a second failure waits for the next day.
 */
export function digestBatches({ named, lacking, state }) {
  const inFull = (numbers) => Array.from({ length: Math.ceil(numbers.length / FULL_BATCH) }, (_, i) => numbers.slice(i * FULL_BATCH, (i + 1) * FULL_BATCH));
  const others = lacking.filter((number) => !named.includes(number));
  const left = Math.max(0, DIGESTS_PER_DAY - state.digested);
  const fresh = others.filter((number) => !state.failed[number]).slice(0, left);
  const again = others.filter((number) => state.failed[number] === 1).slice(0, left - fresh.length);
  const batches = [...inFull(named), ...inFull(fresh), ...again.map((number) => [number])].slice(0, DIGEST_BATCHES);
  return { batches, counted: batches.flat().filter((number) => !named.includes(number)).length };
}

/**
 * The state after a run: `finds` are the closers' settled finds, `stopped` why they ended early and
 * `passedOver` the issues GitHub's own facts keep open. Neither those nor a find rests on a file
 * alone, so the next stable release reads them again whatever it changed. `digesting` are the issues
 * the reader was given, `made` those it digested, and `limited` those a plan limit kept it from,
 * which is no failure of theirs.
 */
export function nextState({ state, open, finds, stopped, passedOver, release, digesting = [], made = [], limited = [], now }) {
  const still = new Set(open.map((issue) => String(issue.number)));
  const read = Object.fromEntries(Object.entries(state.read).filter(([number]) => still.has(number)));
  if (release) {
    for (const number of passedOver) read[number] = { at: release.tag, files: [] };
    for (const find of finds) if (find.read) read[find.number] = { at: release.tag, files: find.found ? [] : find.files };
  }
  const failed = { ...state.failed };
  for (const number of digesting) {
    if (made.includes(number)) delete failed[number];
    else if (!limited.includes(number)) failed[number] = (failed[number] ?? 0) + 1;
  }
  const short = stopped || limited.length > 0;
  // A run that asked no agent heard nothing new of the plan.
  const heard = finds.length > 0 || made.length > 0;
  return { ...state, read, failed, restsUntil: short ? (stopped?.until ?? new Date(now + REST_MS).toISOString()) : heard ? null : state.restsUntil };
}

const emptyState = { day: null, used: 0, digested: 0, failed: {}, read: {}, restsUntil: null };

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" }, state: { type: "string" }, issues: { type: "string", default: "" }, digests: { type: "string", multiple: true, default: [] }, cwd: { type: "string", default: process.cwd() }, keep: { type: "string" }, listed: { type: "string" }, usage: { type: "string", multiple: true, default: [] } } });
  const readJson = (file) => (file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
  const gh = gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  if (values.keep && values.listed && values.out) {
    const listed = readJson(values.listed);
    const { finds, stopped } = readJson(values.keep) ?? { finds: [], stopped: null };
    // As the store takes them: a digest it leaves out would be asked for again every hour.
    const made = [...newestDigests(readDigestFiles(values.digests)).keys()];
    const limited = values.usage.flatMap((file) => readJson(file) ?? []).flatMap((usage) => (usage.limited ? usage.batch : []));
    writeFileSync(values.out, `${JSON.stringify(nextState({ ...listed, open: await readOpenIssues(gh), finds, stopped, made, limited, now: Date.now() }))}\n`);
    return;
  }
  if (!values.out) {
    console.error("Usage: closing-list.mjs --out DIR [--state FILE] [--digests FILE ...] [--issues 12,34]\n       closing-list.mjs --keep FINDS --listed DIR/listed.json [--digests MADE ...] [--usage FILE ...] --out STATE");
    process.exit(2);
  }
  const now = Date.now();
  const state = { ...emptyState, ...readJson(values.state) };
  if (state.day !== dayOf(now)) Object.assign(state, { day: dayOf(now), used: 0, digested: 0, failed: {} });
  const byHand = [...new Set(values.issues.split(/[\s,#]+/).filter(Boolean).map(Number))];
  if (byHand.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error(`Not issue numbers: ${values.issues}`);
  if (byHand.length > ISSUES_BY_HAND) throw new Error(`One start takes at most ${ISSUES_BY_HAND} issues`);

  const open = await readOpenIssues(gh);
  const digests = newestDigests(readDigestFiles(values.digests));
  const release = newestStable(await readReleases(gh, { maxPages: 10 }));
  const rests = state.restsUntil && Date.parse(state.restsUntil) > now ? `the plan runs short until ${state.restsUntil}` : (await othersRun(gh)) ? "a run that answers new issues comes first" : null;
  // No digest yet, or one older than the newest outside comment; `named` are a start by hand's own.
  const lacking = [];
  let named = [];
  const passedOver = [];
  let issues = [];
  if (rests && !byHand.length) console.log(`::notice::Nothing started: ${rests}.`);
  else {
    if (!rests) lacking.push(...open.filter((issue) => !digests.has(issue.number)).map((issue) => issue.number));
    const stale = (number, meta) => digests.has(number) && Date.parse(digests.get(number).actAt) !== Date.parse(newestOutsideAct(meta));
    if (byHand.length) {
      // The reader goes first in the same run, so an issue named by hand needs no digest yet.
      issues = byHand.filter((number) => open.some((issue) => issue.number === number));
      const metas = await readMetas(gh, issues);
      named = issues.filter((number) => !digests.has(number) || (metas[number] && stale(number, metas[number])));
    } else if (GITHUB_CLOSES) {
      const diffs = new Map();
      const changed = (from, to) => {
        if (!diffs.has(from)) diffs.set(from, new Set(execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", `refs/tags/${from}`, `refs/tags/${to}`, "--"], { cwd: values.cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0")));
        return diffs.get(from);
      };
      const owed = owedReadings({ open, read: state.read, release, changed }).filter((number) => digests.has(number));
      const most = Math.min(ISSUES_PER_RUN, ISSUES_PER_DAY - state.used);
      for (const number of owed.slice(0, LOOKS_PER_RUN)) {
        if (issues.length >= most) break;
        const meta = (await readMetas(gh, [number], { pulls: true }))[number];
        if (!meta) continue;
        if (owesReply(meta) || meta.openPulls.length) passedOver.push(number);
        else if (stale(number, meta)) lacking.unshift(number);
        else issues.push(number);
      }
      state.used += issues.length;
    }
  }
  const { batches, counted } = digestBatches({ named, lacking, state });
  state.digested += counted;
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, "listed.json"), `${JSON.stringify({ state, passedOver, release, issues, digesting: batches.flat(), open: open.length })}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `batches=${JSON.stringify(batches.map((items, i) => ({ index: i + 1, items: items.join(",") })))}\nissues=${issues.join(",")}\n`);
  console.log(`${open.length} open issues, ${batches.flat().length} to digest (${state.digested} of ${DIGESTS_PER_DAY} today); the closers read ${issues.length} (${state.used} of ${ISSUES_PER_DAY} today)${release ? ` at ${release.tag}` : ""}: ${issues.join(", ")}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
