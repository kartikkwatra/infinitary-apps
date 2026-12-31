/**
 * The first step of GitHub's review of outside pull requests, with no model (docs/outside-intake.md,
 * "Reviewed on GitHub"): it picks what to read, counts it against the day, and writes each pull
 * request's change and words as the one text its readers get. It only reads GitHub and git, and
 * checks out nothing of a pull request.
 *
 *   node scripts/intake/review/list.ts --pulls <file> --basics <file> --out <folder> [--ledger <file>] [--read <file>] [--items 12,34]
 *     `pulls` is what `savePulls` in ./post.mjs saved, `basics` the newest missing-basics artifact.
 *   node scripts/intake/review/list.ts --versions "12@<commit>@first@<moment>" --out <folder> [--ledger <file>]
 *     reads past versions as they stood (./trial.ts), whose run posts and records nothing.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Finding, readFindings } from "../basics-post.mjs";
import { eachOf, Objects } from "../basics.ts";
import { readMethodTemplates } from "../draft-check.mjs";
import { loginOf, mayWrite, WRITES } from "../outside.mjs";
import { type GitHubReader, gitHubReader } from "../shadow/github.mjs";
import { type Ledger, recount, rerunBatches } from "../shadow/list.mjs";
import { isOwnRun } from "../shadow/newest-artifact.mjs";
import { creditable } from "../../../src/shared/creditable.ts";
import type { TurnItem } from "../turn-facts.mjs";
import { readChange, shown } from "./change.ts";
import type { Decision } from "./decide.ts";
import { agreedIssues, type Facts, fits, heldBack, type NamedIssue, namedNumbers, reviewText, withoutRecord } from "./material.ts";
import { AT_ONCE, type Left, leftOut, type Owed, owedReviews, type Read, REVIEWS_PER_DAY, roomFor } from "./queue.ts";
import { type Comment, type InlineComment, type PullReview, readThread, stateOf } from "./thread.mjs";
import { asItStood, type Edits, editsReader, mainAt, openAt, owedThen, readVersions, TRIAL_AT_ONCE } from "./trial.ts";

export const WORKFLOW = "outside-review.yml";
/** The names of the jobs `rerunBatches` counts by, as the workflow ends them. */
export const JOBS = { list: "List reviews", unit: /· Review \d+$/ };
/** Pull requests one run reads at most, those it hands to the crew with no model included. */
const MOST_READ = 15;
const MOST_ISSUES = 10;

/** Everything said on one pull request, with who can write; the posting job reads it again the same way. */
export type Said = { pull: Record<string, unknown> & { user: { login: string }; title: string; body: string | null; head: { sha: string } }; comments: Comment[]; reviews: PullReview[]; inline: InlineComment[]; canWrite: Set<string> };

export async function readSaid(gh: GitHubReader, number: number): Promise<Said> {
  const [pull, comments, reviews, inline] = await Promise.all([
    gh.read(`/{repo}/pulls/${number}`),
    gh.readAll(`/{repo}/issues/${number}/comments?per_page=100`),
    gh.readAll(`/{repo}/pulls/${number}/reviews?per_page=100`),
    gh.readAll(`/{repo}/pulls/${number}/comments?per_page=100`),
  ]);
  const canWrite = new Set<string>();
  const logins = new Set([...comments, ...reviews, ...inline].filter((each) => mayWrite(each)).map((each) => loginOf(each)));
  for (const login of logins) {
    const { permission } = await gh.read(`/{repo}/collaborators/${encodeURIComponent(login)}/permission`);
    if (WRITES.has(permission)) canWrite.add(login);
  }
  return { pull, comments, reviews, inline, canWrite };
}

/** The issues of this project the pull request names in its own words. */
async function issuesNamed(gh: GitHubReader, project: string, number: number, text: string): Promise<NamedIssue[]> {
  const found: NamedIssue[] = [];
  for (const named of namedNumbers(text, project).filter((each) => each !== number).slice(0, MOST_ISSUES)) {
    try {
      const issue = await gh.read(`/{repo}/issues/${named}`);
      if (issue.pull_request) continue;
      found.push({ number: named, title: issue.title, body: issue.body ?? "", open: issue.state === "open", labels: issue.labels.map((label: { name: string }) => label.name) });
    } catch (error) {
      // A number nobody gave an issue is no fault of the reading.
      if (![404, 410].includes((error as { status: number }).status)) throw error;
    }
  }
  return found;
}

/** The commits GitHub links to no account, or whose address credits nobody ("The review"). */
async function unlinkedOf(gh: GitHubReader, shas: readonly string[]): Promise<string[]> {
  const unlinked = new Set<string>();
  await eachOf(shas, async (sha) => {
    const said = await gh.read(`/{repo}/commits/${sha}`);
    if (!said.author?.login || !creditable(said.commit?.author?.email ?? "")) unlinked.add(sha);
  });
  return shas.filter((sha) => unlinked.has(sha));
}

/** A decision made before any model reads. */
const held = (owed: Owed, state: string, why: string[]): Decision => ({
  number: owed.number, head: owed.head, key: owed.key, kind: owed.kind, state, outcome: "crew", why, firstYes: false, words: [], kept: [], dropped: [],
});

/** One pull request's text and facts, the decision that no model reads it, or null when it moved since the list. */
export async function prepare({ gh, objects, main, project, item, owed, pulls }: {
  gh: GitHubReader;
  objects: Objects;
  main: string;
  project: string;
  item: TurnItem;
  owed: Owed;
  pulls: readonly { number: number; title: string }[];
}): Promise<{ facts: Facts; text: string } | { held: Decision } | null> {
  const said = await readSaid(gh, owed.number);
  if (said.pull.head.sha !== owed.head) return null;
  const { crewmateLine } = readMethodTemplates();
  const thread = readThread({ ...said, crewmateLine });
  const state = stateOf({ item, ...said });
  const change = await readChange(objects, { main, head: owed.head, previous: thread.lastRead });
  const why = heldBack({ thread, change }).map((each) => `${each.reason}: ${each.why}`);
  if (why.length > 0) return { held: held(owed, state, why) };
  const description = said.pull.body ?? "";
  const issues = await issuesNamed(gh, project, owed.number, [said.pull.title, description, ...change.commits.map((each) => each.message)].join("\n"));
  const unlinked = await unlinkedOf(gh, change.commits.map((each) => each.sha));
  const { text: words, record } = withoutRecord(description, owed.head);
  const text = reviewText({
    number: owed.number, kind: owed.kind, accepted: owed.accepted, title: said.pull.title, description: words, record, unlinked, thread, change, issues,
    pulls: pulls.filter((each) => each.number !== owed.number),
  });
  if (!fits(text)) return { held: held(owed, state, ["size: its words and change together are more than one reading holds"]) };
  const facts: Facts = {
    number: owed.number, head: owed.head, key: owed.key, state, kind: owed.kind, accepted: owed.accepted, author: thread.author,
    open: thread.open.map(({ id, stood, url }) => ({ id, stood, ...(url ? { url } : {}) })),
    asked: thread.asked,
    agreedIssues: agreedIssues(issues),
    lines: change.lines, fresh: change.fresh, inGitHub: change.inGitHub.map(shown), code: change.code, behind: change.behind, unlinked,
    words: thread.words.map(({ id, where }) => ({ id, where })),
  };
  return { facts, text };
}

/** Whether GitHub's side is reading issues now, which goes first on the plan both share. */
export async function issuesGoFirst(gh: GitHubReader): Promise<boolean> {
  const { workflow_runs: runs } = await gh.read("/{repo}/actions/workflows/intake-shadow.yml/runs?per_page=50");
  return runs.some((run: Parameters<typeof isOwnRun>[0] & { status: string }) => run.status !== "completed" && isOwnRun(run, "intake-shadow.yml"));
}

const json = (file: string | undefined) => (file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

const fetchHead = (objects: Objects, head: string) => objects.read("fetch", "origin", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", head);

/** Writes one reading's material where the readers and the deciding step look for it. */
function keepMaterial(out: string, index: number, found: { facts: Facts; text: string }): void {
  const folder = join(out, "material", String(index));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "text.txt"), found.text);
  writeFileSync(join(folder, "facts.json"), JSON.stringify(found.facts));
}

/** The step's outputs: `picks` is the matrix of the jobs after it, and a trial's pick names main as it was. */
export const outputsOf = (picks: readonly { index: number; number: number; head: string; main?: string }[], decided: readonly Decision[]) =>
  `picks=${JSON.stringify(picks.map(({ index, number, head, main }) => ({ index, number, head, main })))}\nany=${picks.length + decided.length > 0}\n`;

/** Prepares the past versions a run was started with; `room` is how many may start, and `waits` why the rest do not. */
export async function listTrial({ gh, edits, objects, project, versions, room, waits, out }: { gh: GitHubReader; edits: Edits; objects: Objects; project: string; versions: string; room: number; waits: string; out: string }) {
  const picks: { index: number; number: number; head: string; key: string; main: string }[] = [];
  const decided: Decision[] = [];
  const waiting: Left[] = [];
  const pulls = room > 0 ? await gh.readAll("/{repo}/pulls?state=all&per_page=100", { maxPages: 100 }) : [];
  for (const version of readVersions(versions)) {
    const { number, head, at } = version;
    if (picks.length >= room) {
      waiting.push({ number, why: waits });
      continue;
    }
    try {
      await fetchHead(objects, head);
      const main = await mainAt(objects, at);
      const found = await prepare({ gh: asItStood(gh, edits, version), objects, main, project, ...(await owedThen(gh, version)), pulls: openAt(pulls, at) });
      if (found === null) throw new Error("its version is not the one asked for");
      if ("held" in found) decided.push(found.held);
      else {
        const index = picks.length + 1;
        keepMaterial(out, index, found);
        picks.push({ index, number, head, key: found.facts.key, main });
      }
    } catch (error) {
      waiting.push({ number, why: `it could not be read as it stood: ${(error as Error).message}` });
    }
  }
  return { picks, decided, waiting };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { pulls: { type: "string" }, basics: { type: "string" }, out: { type: "string" }, ledger: { type: "string" }, read: { type: "string" }, items: { type: "string", default: "" }, versions: { type: "string", default: "" } },
  });
  const trial = values.versions.trim() !== "";
  if ((!values.pulls && !trial) || !values.out) throw new Error("usage: node scripts/intake/review/list.ts --pulls <file> --basics <file> --out <folder> [--ledger <file>] [--read <file>] [--items 12,34] [--versions 12@commit@first@moment]");
  const now = Date.now();
  const project = process.env.GITHUB_REPOSITORY as string;
  const gh = gitHubReader({ repository: project, token: process.env.GITHUB_TOKEN });
  const objects = new Objects(process.cwd());
  const at = (await objects.read("rev-parse", "HEAD")).trim();
  const [run, attempt] = [Number(process.env.GITHUB_RUN_ID), Number(process.env.GITHUB_RUN_ATTEMPT)];
  const items = trial ? [] : (json(values.pulls) as { items: TurnItem[] }).items;
  const findings: Finding[] = values.basics && existsSync(values.basics) ? readFindings(readFileSync(values.basics, "utf8")) : [];
  const read: Read = json(values.read) ?? {};

  const started = run ? await rerunBatches(gh, { now, run, attempt, workflow: WORKFLOW, list: JOBS.list, unit: JOBS.unit }) : {};
  const ledger: Ledger = recount(json(values.ledger), started, { now, as: `${run}/${attempt}` });
  mkdirSync(values.out, { recursive: true });
  const yields = await issuesGoFirst(gh);
  const room = yields ? 0 : roomFor(ledger.batches, trial ? TRIAL_AT_ONCE : AT_ONCE);
  const waits = yields ? "issues are being read first" : room === 0 ? `the day's ${REVIEWS_PER_DAY} reviews are used` : "this run is full";
  if (trial) {
    const { picks, decided, waiting } = await listTrial({ gh, edits: editsReader(process.env.GITHUB_TOKEN), objects, project, versions: values.versions, room, waits, out: values.out });
    ledger.batches += picks.length;
    writeFileSync(join(values.out, "ledger.json"), JSON.stringify(ledger));
    writeFileSync(join(values.out, "list.json"), JSON.stringify({ trial, picks, held: decided, waiting, left: [], open: [], read: {} }));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputsOf(picks, decided));
    console.log(`A trial, which posts and records nothing: ${picks.length} past versions start, ${decided.length} go to the crew unread, ${waiting.length} do not start; ${ledger.batches} of ${REVIEWS_PER_DAY} today; ${gh.calls} reads.`);
    for (const each of [...picks.map((pick) => ({ ...pick, why: `review ${pick.index}, against main at ${pick.main}` })), ...waiting]) console.log(`#${each.number}: ${each.why}`);
    for (const each of decided) console.log(`#${each.number}: ${each.why.join("; ")}`);
    return;
  }
  const named = new Set(values.items.split(/[\s,#]+/).filter(Boolean).map(Number));
  // Named by hand, a pull request is read again whatever the record says; every other condition and both caps stay.
  const wanted = named.size > 0 ? items.filter((item) => named.has(item.number)) : items;
  const record = named.size > 0 ? {} : read;
  const owed = owedReviews({ items: wanted, findings, read: record, now });

  /** Why an owed one this run came to did not start. */
  const later = new Map<number, string>();
  const picks: { index: number; number: number; head: string; key: string }[] = [];
  const decided: Decision[] = [];
  const byNumber = new Map(items.map((item) => [item.number, item]));
  const open = room > 0 && owed.length > 0 ? (await gh.readAll("/{repo}/pulls?state=open&per_page=100")).map(({ number, title }) => ({ number, title })) : [];
  for (const each of owed.slice(0, room > 0 ? MOST_READ : 0)) {
    if (picks.length === room) break;
    try {
      await fetchHead(objects, each.head);
      const found = await prepare({ gh, objects, main: at, project, item: byNumber.get(each.number) as TurnItem, owed: each, pulls: open });
      if (found === null) {
        later.set(each.number, "it moved since the list");
        continue;
      }
      if ("held" in found) {
        decided.push(found.held);
        continue;
      }
      const index = picks.length + 1;
      keepMaterial(values.out, index, found);
      picks.push({ index, number: each.number, head: each.head, key: each.key });
    } catch (error) {
      later.set(each.number, "it could not be read; the run's log says why");
      console.log(`#${each.number}: ${(error as Error).message}`);
    }
  }
  ledger.batches += picks.length;
  const taken = new Set([...picks, ...decided].map((each) => each.number));
  const waiting: Left[] = owed.filter((each) => !taken.has(each.number)).map(({ number }) => ({ number, why: later.get(number) ?? waits }));
  const known = new Set(items.map((item) => item.number));
  const left: Left[] = [
    ...leftOut({ items: wanted, findings, read: record, now }),
    ...[...named].filter((number) => !known.has(number)).map((number) => ({ number, why: "it is no open pull request from outside" })),
  ];
  const openNumbers = items.map((item) => item.number);
  writeFileSync(join(values.out, "ledger.json"), JSON.stringify(ledger));
  writeFileSync(join(values.out, "list.json"), JSON.stringify({ picks, held: decided, waiting, left, open: openNumbers, read }));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputsOf(picks, decided));
  console.log(
    `${owed.length} pull requests owed a review; ${picks.length} start, ${decided.length} go to the crew unread, ${waiting.length} wait, ${left.length} are left; ${ledger.batches} of ${REVIEWS_PER_DAY} today; ${gh.calls} reads.`,
  );
  for (const pick of picks) console.log(`Review ${pick.index}: #${pick.number}`);
  for (const each of decided) console.log(`#${each.number}: ${each.why.join("; ")}`);
  for (const each of waiting) console.log(`#${each.number} waits: ${each.why}`);
  for (const each of left) console.log(`#${each.number} is left: ${each.why}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
