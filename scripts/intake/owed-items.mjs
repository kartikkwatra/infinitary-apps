/**
 * Which outside items an intake round owes a look, in batches (docs/outside-intake.md, "The list").
 * It reads only metadata the list step saved with `infinitary-forge-axi read --fields ... > file`:
 * numbers, times, logins, author associations, labels and comment counts, never an item's words;
 * and the items already in flight from the task record answers it saved (in-flight.mjs). It names
 * each GitHub read still to save as a whole command, since the list step never prints a saved file
 * and so cannot learn a time such as the oldest open item's filing to write a read's path itself.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { decode } from "@toon-format/toon";
import { weekLine } from "./reproduce/week.mjs";
import { HANDOFF_LABELS, isRegistryItem, PR_WELCOME, REGISTRY_BRANCH } from "../intake-labels.mjs";
import { readMethodTemplates } from "./draft-check.mjs";
import { inFlightFrom, readTaskAnswers } from "./in-flight.mjs";
import { isAutomation, isBotCrewReply, loginOf, WORKFLOW_BOT, WRITES } from "./outside.mjs";
import { GITHUB_HANDS_OVER, onGitHubsList, windowOf } from "./sending.mjs";
import { newestFirst } from "./shadow/newest-artifact.mjs";

export const BATCH_SIZE = 20;
/** GitHub's largest page; a saved page holding fewer items is a list's last. */
export const PAGE_SIZE = 100;

const ITEM_FIELDS = [
  "number",
  "created_at",
  "updated_at",
  "comments",
  "user.login",
  "user.type",
  "author_association",
  "labels.name",
  "pull_request.url",
];
const COMMENT_FIELDS = ["issue_url", "created_at", "user.login", "user.type", "author_association", "id"];
const PULL_FIELDS = ["number", "head.sha", "base.ref"];
const PUSH_FIELDS = ["workflow_runs.head_sha", "workflow_runs.created_at"];
const HOUR = 3_600_000;

/**
 * GitHub's author associations that may hold write access; any other cannot write. A workflow's own
 * token cannot see a private organization membership, so there a member who has committed reads as
 * CONTRIBUTOR; the collaborator permission then decides, as for the others.
 */
const MAY_WRITE = new Set(["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"]);

const NEVER_LABEL = "waiting on author";
const FEEDBACK_LABEL = "from-app";
const ACCEPTED_LABEL = "accepted";

/** "None today" still hears of a step that finished after the evening round or over a day with no round. */
const NEWS_LOOKBACK = 48 * HOUR;

const labelsOf = (item) => (item.labels ?? []).map((label) => (typeof label === "string" ? label : label.name));
const at = (iso) => Date.parse(iso);

/** The logins whose write access decides something and that have no saved permission yet. */
export function loginsToRead({ open = [], closed = [], comments = [], permissions = {} }) {
  const logins = new Set();
  for (const thing of [...open, ...closed, ...comments]) {
    if (isAutomation(thing)) continue;
    const login = loginOf(thing);
    if (login && MAY_WRITE.has(thing.author_association) && !(login in permissions)) logins.add(login);
  }
  return [...logins].sort();
}

const issueOf = (comment) => Number(String(comment.issue_url ?? comment.issue ?? "").match(/(\d+)$/)?.[1]);

const writerIn = (permissions) => (thing) =>
  !isAutomation(thing) && MAY_WRITE.has(thing.author_association) && WRITES.has(permissions[loginOf(thing)]);

/** Why the list leaves an item out whatever its comments say, by its name in `skipped`; null when they decide. */
function neverListed(item, canWrite) {
  const labels = labelsOf(item);
  if (isRegistryItem(labels)) return "registry";
  if (labels.includes(NEVER_LABEL)) return "waitingOnAuthor";
  if (isAutomation(item)) return "automation";
  return canWrite(item) && !labels.includes(FEEDBACK_LABEL) ? "canWrite" : null;
}

/**
 * Labels under which every comment of the workflow account counts as the crew's, unread. On an open
 * issue that account writes only replies and the timer's reminder, which comes only after a crew
 * reply, so this never hides that a first reply is owed. `pr-welcome` stays on for as long as the
 * issue is open, so reading its reply would add a read for each such issue to every full sweep.
 */
const REPLIED_LABELS = [...HANDOFF_LABELS, PR_WELCOME];
const repliedByLabel = (item) => labelsOf(item).some((name) => REPLIED_LABELS.includes(name));

/**
 * The owed items in batches. `since` is when the previous round started, or null for the day's
 * first round, which reads every open item's comments. Returns the batches in order: items with
 * no crew reply first, oldest filed first, then the rest, accepted pull requests first and then
 * the item waiting longest since an outside account last acted.
 *
 * A comment marked `crewReply` is a reply GitHub's side posted, and counts as the crew's. `local`
 * is given by a local round alone, which shares the open issues with GitHub's side: `now`; `sends`,
 * whether GitHub's side hands over; `news`, items a finished step has something to say on, with when;
 * and `waiting`, items a live waiting task carries. Then an issue GitHub handed over is listed
 * until a waiting task carries it and again on news, on `unanswered` news whatever the crew replied
 * since, and, while GitHub hands over, an unlabeled one only once it left GitHub's list
 * (`onGitHubsList`); one labeled `pr-welcome`, which GitHub never takes, at once.
 */
export function owedItems({
  since = null,
  open = [],
  closed = [],
  comments = [],
  permissions = {},
  pulls = [],
  pushes = [],
  inFlight = [],
  local = null,
  batchSize = BATCH_SIZE,
}) {
  const missing = loginsToRead({ open, closed, comments, permissions });
  if (missing.length) throw new Error(`No saved permission for ${missing.join(", ")}: read each first`);
  const sinceMs = since === null ? null : at(since);
  const canWrite = writerIn(permissions);

  const byItem = new Map();
  for (const comment of comments) {
    const number = issueOf(comment);
    if (!Number.isInteger(number)) continue;
    if (!byItem.has(number)) byItem.set(number, []);
    byItem.get(number).push(comment);
  }
  const headOf = new Map(pulls.map((pull) => [pull.number, pull.head?.sha ?? pull.head_sha]));
  const pushTimes = new Map();
  for (const push of pushes) {
    const first = pushTimes.get(push.head_sha);
    if (first === undefined || at(push.created_at) < first) pushTimes.set(push.head_sha, at(push.created_at));
  }
  const flying = new Set(inFlight.map(Number));
  // The label follows a listing pull request's opening by some minutes; its base says so at once.
  const listingPulls = new Set(pulls.filter((pull) => (pull.base?.ref ?? pull.base_ref) === REGISTRY_BRANCH).map((pull) => pull.number));
  const news = new Map();
  for (const { number, at: time } of local?.news ?? []) news.set(number, Math.max(news.get(number) ?? -Infinity, at(time)));
  const unanswered = new Set((local?.news ?? []).filter((item) => item.unanswered).map((item) => item.number));
  const waiting = new Set(local?.waiting ?? []);
  const skipped = { registry: 0, waitingOnAuthor: 0, canWrite: 0, automation: 0, inFlight: 0, unchanged: 0, ...(local ? { onGitHub: 0 } : {}) };

  const fresh = [];
  const follow = [];
  /** Since when each open item has been owed an answer, by number. */
  const owedSince = {};
  const consider = (item, isClosed) => {
    const labels = labelsOf(item);
    const never = listingPulls.has(item.number) ? "registry" : neverListed(item, canWrite);
    if (never) return skipped[never]++;
    if (flying.has(item.number)) return skipped.inFlight++;
    const seen = byItem.get(item.number) ?? [];
    const handedOver = HANDOFF_LABELS.some((name) => labels.includes(name));
    const replied = repliedByLabel(item);
    const fromGitHub = (c) => c.crewReply || (replied && loginOf(c) === WORKFLOW_BOT);
    // A bot's comment and the crew's own comments never move the item's clock.
    const crew = seen.filter((c) => fromGitHub(c) || (!isAutomation(c) && canWrite(c))).map((c) => at(c.created_at));
    const outside = seen.filter((c) => !isAutomation(c) && !canWrite(c)).map((c) => at(c.created_at));
    const head = headOf.get(item.number);
    if (item.pull_request && !isClosed && head && pushTimes.has(head)) outside.push(pushTimes.get(head));
    const newestCrew = crew.length ? Math.max(...crew) : null;
    const newestOutside = outside.length ? Math.max(...outside) : null;
    const created = at(item.created_at);
    if (isClosed) {
      const after = Math.max(newestCrew ?? -Infinity, at(item.closed_at));
      if (newestOutside !== null && newestOutside > after) follow.push({ number: item.number, key: newestOutside, act: newestOutside });
      else skipped.unchanged++;
      return;
    }
    // Every comment since `since` is seen, so an item filed since then, or any item on a full
    // sweep, with no crew comment seen has no crew reply at all.
    const wholeHistory = sinceMs === null || created >= sinceMs || Number(item.comments ?? 0) === 0;
    const newAct = newestOutside !== null && (newestCrew === null || newestOutside > newestCrew);
    const owedFrom =
      newestCrew === null && wholeHistory
        ? created
        : newAct
          ? Math.min(...outside.filter((time) => newestCrew === null || time > newestCrew))
          : null;
    if (owedFrom !== null) owedSince[item.number] = new Date(owedFrom).toISOString();
    if (local && !item.pull_request) {
      const entry = { number: item.number, key: newestOutside ?? created, act: Math.max(created, newestOutside ?? -Infinity) };
      const hasNews = news.has(item.number) && (newestCrew === null || news.get(item.number) > newestCrew);
      if (handedOver) {
        if (waiting.has(item.number) && !newAct && !hasNews && !unanswered.has(item.number)) return skipped.unchanged++;
        return newestCrew === null && wholeHistory ? fresh.push({ ...entry, key: created }) : follow.push(entry);
      }
      if (hasNews) return follow.push(entry);
      if (local.sends && !labels.includes(PR_WELCOME) && owedFrom !== null && onGitHubsList(owedSince[item.number], local.now)) return skipped.onGitHub++;
    }
    if (newestCrew === null && wholeHistory) {
      fresh.push({ number: item.number, key: created, act: Math.max(created, newestOutside ?? -Infinity) });
    } else if (newAct) {
      follow.push({ number: item.number, key: newestOutside, act: newestOutside });
    } else if (item.pull_request && labels.includes(ACCEPTED_LABEL)) {
      // Its runs waiting or finishing move no time the list reads, so the read looks each round.
      follow.push({ number: item.number, key: -Infinity, act: null });
    } else {
      skipped.unchanged++;
    }
  };
  for (const item of open) consider(item, false);
  const openNumbers = new Set(open.map((item) => item.number));
  for (const item of closed) if (!openNumbers.has(item.number)) consider(item, true);

  const order = (a, b) => a.key - b.key || a.number - b.number;
  const entries = [...fresh.sort(order), ...follow.sort(order)];
  const listed = entries.map((entry) => entry.number);
  const batches = [];
  for (let i = 0; i < listed.length; i += batchSize) batches.push(listed.slice(i, i + batchSize));
  // `acts`: each listed item's newest outside act as an ISO time, or null where no act moves it.
  const acts = Object.fromEntries(entries.map((e) => [e.number, e.act === null ? null : new Date(e.act).toISOString()]));
  return { since, listed: listed.length, noReply: fresh.length, fresh: fresh.map((entry) => entry.number), batches, skipped, acts, owedSince };
}

/**
 * The listing with the items whose digest GitHub's side already wrote taken out of the read
 * batches, and one digest batch for each of the artifact's files: the same digest a read would
 * return, so its proposer starts at once. A digest older than the item's newest outside act is
 * stale, and that item is read again. `handoff` is null when no artifact could be read.
 */
export function splitDigests(listing, handoff, batchSize = BATCH_SIZE) {
  const known = new Map((handoff?.items ?? []).map((item) => [item.number, item]));
  const read = [];
  const byFile = new Map();
  for (const number of listing.batches.flat()) {
    const item = known.get(number);
    const fresh = item?.file && item.actAt && listing.acts[number] && at(item.actAt) >= at(listing.acts[number]);
    if (!fresh) read.push(number);
    else byFile.set(item.file, [...(byFile.get(item.file) ?? []), number]);
  }
  const batches = [];
  for (let i = 0; i < read.length; i += batchSize) batches.push(read.slice(i, i + batchSize));
  const digests = [...byFile].map(([file, items]) => ({ run: handoff.run, artifact: handoff.artifact, file, items }));
  return { ...listing, batches, digests };
}

/**
 * The comments of the workflow account whose first line can change what the round lists. Each costs
 * a GitHub read of its own from the task's fixed allowance, so one that cannot is never asked for:
 * on a pull request, on an issue the list leaves out anyway, under a label that already says the
 * issue was answered, or no newer than the newest reply of an account that can write, since only
 * the newest crew reply sets the clock. Right only once every permission `loginsToRead` names is saved.
 */
export function botCommentsToRead({ open = [], comments = [], permissions = {} }) {
  const canWrite = writerIn(permissions);
  const newestCrew = new Map();
  for (const item of open) if (!item.pull_request && !neverListed(item, canWrite) && !repliedByLabel(item)) newestCrew.set(item.number, -Infinity);
  for (const c of comments) {
    const number = issueOf(c);
    if (newestCrew.has(number) && canWrite(c)) newestCrew.set(number, Math.max(newestCrew.get(number), at(c.created_at)));
  }
  return comments.filter((c) => loginOf(c) === WORKFLOW_BOT && c.id && at(c.created_at) > (newestCrew.get(issueOf(c)) ?? Infinity)).map((c) => c.id);
}

/** One saved answer, as `infinitary-forge-axi read` prints it (TOON) or as JSON. */
export function parseSaved(text, file = "answer") {
  const trimmed = text.trim();
  let value;
  try {
    value = /^[[{]/.test(trimmed) ? JSON.parse(trimmed) : decode(trimmed);
  } catch (error) {
    throw new Error(`${file} is neither JSON nor a saved read: ${error.message}`);
  }
  if (value && !Array.isArray(value) && (value.ok === false || (value.status && value.status >= 300))) {
    throw new Error(`${file} holds a refused read (status ${value.status ?? "unknown"}): read it again`);
  }
  return value;
}

/** A comment's words in a saved read of its `body` field alone; a read that holds none throws, since it decides nothing. */
function savedWords(value) {
  const words = value?.body?.body ?? value?.body;
  if (typeof words !== "string") throw new Error("the saved read holds no comment body: read it again with the field body");
  return words;
}

/** How `infinitary-forge-axi read` prints an empty list in place of `[]`: `0 items`, `0 workflow_runs`. */
const NO_ITEMS = /^0 \w+$/;
const asList = (inner) => (Array.isArray(inner) ? inner : typeof inner === "string" && NO_ITEMS.test(inner) ? [] : undefined);

/** The list a saved read holds: a plain list, or a workflow runs answer's `workflow_runs`. */
function listOf(value, file) {
  if (Array.isArray(value)) return value;
  for (const key of ["items", "workflow_runs", "body"]) {
    const inner = value?.[key];
    const list = asList(inner) ?? (inner && typeof inner === "object" ? asList(inner.workflow_runs) : undefined);
    if (list) return list;
  }
  // Fields that matched nothing leave no list, as a runs read picked by head_sha does.
  const note = typeof value?.note === "string" ? ` (${value.note})` : "";
  throw new Error(`${file} holds no list${note}: read it again with the fields "The list" names`);
}

/**
 * Reads every saved answer in `dir`, sorted into what `owedItems` takes, by file name, with how
 * many items each saved page holds (`pages`). Given `refused`, a file that holds a refused read
 * or no list is named there and left unread instead of stopping the reading.
 */
export function readSaved(dir, refused) {
  const saved = { open: [], closed: [], comments: [], permissions: {}, pulls: [], pushes: [], pages: {}, handoff: {} };
  const crewReplies = new Set();
  for (const name of readdirSync(dir).sort()) {
    const kind = name.match(/^(open|closed|comments|pulls|pushes|permission|botcomment|handoff)-(.+?)(?:\.\w+)?$/);
    if (!kind) continue;
    const file = `${kind[1]}-${kind[2]}`;
    if (kind[1] === "handoff") {
      saved.pages[file] = 1;
      // A hand-off that cannot be read costs a read of each item it lists, never the round.
      saved.handoff[kind[2]] = readHandoff(kind[2], join(dir, name));
      continue;
    }
    try {
      const value = parseSaved(readFileSync(join(dir, name), "utf8"), name);
      if (kind[1] === "permission") {
        saved.permissions[kind[2]] = value.permission ?? value.body?.permission ?? "none";
        saved.pages[file] = 1;
      } else if (kind[1] === "botcomment") {
        // Only whether it is the crew's reply is kept of its words.
        if (isBotCrewReply({ author: WORKFLOW_BOT, body: savedWords(value) }, readMethodTemplates().crewmateLine)) crewReplies.add(kind[2]);
        saved.pages[file] = 1;
      } else {
        const list = listOf(value, name);
        saved[kind[1]].push(...list);
        saved.pages[file] = list.length;
      }
    } catch (error) {
      if (!refused) throw error;
      refused.push({ file, reason: error.message });
    }
  }
  saved.handoff = newestHandoff(saved.handoff);
  saved.comments = saved.comments.map((c) => (crewReplies.has(String(c.id)) ? { ...c, crewReply: true } : c));
  return saved;
}

/**
 * A reproduction on GitHub is news on its issue as a finished local step is. A first reply drafted
 * before the lab finished can go out after it and says nothing of it, so the news is `unanswered`
 * by any crew reply while the hand-off label, which only a marked reply takes off, is still on.
 */
export const labNews = (index) => (index ?? []).filter((item) => item.reproducedAt).map((item) => ({ number: item.number, at: item.reproducedAt, unanswered: true }));

const LAB_OFF = {
  paused: "Reproduction on GitHub is paused.",
  idle: "Reproduction on GitHub is off: GitHub turned its timer off after 60 days with no commit in the lab.",
};

/** What the list step's report says of the reproduce lab: that it is off every time, the week's count on Mondays. */
export function labLines(lab, { now, firstToday }) {
  if (!lab) return [];
  const monday = new Date(now).toLocaleDateString("en-US", { weekday: "long", timeZone: "America/Los_Angeles" }) === "Monday";
  return [...(LAB_OFF[lab.off] ? [LAB_OFF[lab.off]] : []), ...(monday && firstToday && lab.week ? [weekLine(lab.week)] : [])];
}

/** The newest hand-off kept that a listed run of its workflow made: its run, its artifact and the saved index. */
function newestHandoff({ run: runs, artifact: artifacts, index }) {
  const newest = newestFirst(artifacts ?? []).find((row) => (runs ?? []).includes(row.workflow_run.id));
  return { run: newest?.workflow_run.id ?? null, artifact: newest?.id ?? null, index: index?.items ?? null, lab: index?.lab };
}

/** One saved answer on the way to GitHub's hand-off: its workflow's run ids, the artifacts by its name, or its unpacked index; null when it holds none. */
function readHandoff(step, path) {
  try {
    const value = parseSaved(readFileSync(path, "utf8"), step);
    const listed = (key) => (value[key] ?? value.body?.[key] ?? []).filter?.((row) => Number.isInteger(row.id) && !row.expired) ?? [];
    if (step === "run") return listed("workflow_runs").map((row) => row.id);
    if (step === "artifact") return listed("artifacts");
    if (step !== "index" || typeof value.path !== "string" || !existsSync(value.path)) return null;
    const { items, lab } = JSON.parse(readFileSync(value.path, "utf8"));
    return { items: items.filter((item) => Number.isInteger(item.number) && (item.file === null || /^digests-\d+\.json$/.test(item.file))), lab };
  } catch {
    return null;
  }
}

/** A time as GitHub's query takes it, in UTC to the second, so no `+` offset reads as a space. */
const utc = (time) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * The GitHub reads "The list" saves that `dir` does not hold yet, in order, each with its file,
 * path and fields. `since` is when the previous round started, or null on the day's first round,
 * when comments are read from the oldest open item's filing, so that round sees every open item's
 * comments, and pushes from the hour a day before `now`. A list's next page is owed while its last
 * saved page is full; comments wait for the first open page on the day's first round, and the
 * permission reads wait for every item and comment page, since those name the logins, and the
 * reads of the workflow account's comments wait for every permission. With `handoff`, the hand-off
 * workflow's runs on `main` and the artifacts by its name are read too, then the index of the newest
 * artifact one of those runs made, since any run may upload an artifact by the same name.
 */
export function readsToSave(saved, { repo, since = null, now = Date.now(), pageSize = PAGE_SIZE, handoff = false }) {
  const pages = saved.pages ?? {};
  const base = `/repos/${repo}`;
  const reads = [];
  const want = (file, path, fields) => {
    if (!(file in pages)) reads.push({ file, path, fields });
  };
  /** Whether every page of a list is saved; the first page still to save is wanted. */
  const paged = (kind, pathOf, fields) => {
    for (let page = 1; ; page++) {
      const file = `${kind}-${page}`;
      if (!(file in pages)) {
        want(file, pathOf(page), fields);
        return false;
      }
      if (pages[file] < pageSize) return true;
    }
  };
  const openDone = paged(
    "open",
    (page) => `${base}/issues?state=open&sort=created&direction=asc&per_page=${pageSize}&page=${page}`,
    ITEM_FIELDS,
  );
  want("closed-1", `${base}/issues?state=closed&sort=updated&direction=desc&per_page=${pageSize}`, [
    ...ITEM_FIELDS,
    "closed_at",
  ]);
  const dayBefore = utc(Math.floor((now - 24 * HOUR) / HOUR) * HOUR);
  let commentsFrom = since === null ? undefined : utc(since);
  if (commentsFrom === undefined && "open-1" in pages) {
    const filed = (saved.open ?? []).map((item) => at(item.created_at)).filter((time) => !Number.isNaN(time));
    commentsFrom = filed.length ? utc(Math.min(...filed)) : dayBefore;
  }
  const commentsDone =
    commentsFrom !== undefined &&
    paged(
      "comments",
      (page) =>
        `${base}/issues/comments?since=${commentsFrom}&sort=created&direction=asc&per_page=${pageSize}&page=${page}`,
      COMMENT_FIELDS,
    );
  paged("pulls", (page) => `${base}/pulls?state=open&per_page=${pageSize}&page=${page}`, PULL_FIELDS);
  const pushesFrom = since === null ? dayBefore : utc(since);
  paged(
    "pushes",
    (page) =>
      `${base}/actions/workflows/check-file-flag.yml/runs?created=%3E%3D${pushesFrom}&per_page=${pageSize}&page=${page}`,
    PUSH_FIELDS,
  );
  if (openDone && "closed-1" in pages && commentsDone) {
    const logins = loginsToRead(saved);
    for (const login of logins) want(`permission-${login}`, `${base}/collaborators/${login}/permission`, ["permission"]);
    if (!logins.length) for (const id of botCommentsToRead(saved)) want(`botcomment-${id}`, `${base}/issues/comments/${id}`, ["body"]);
  }
  if (handoff) {
    const { run, artifact } = saved.handoff ?? {};
    want("handoff-run", `${base}/actions/workflows/intake-handoff.yml/runs?branch=main&event=workflow_dispatch&status=success&per_page=100`, ["workflow_runs.id"]);
    want("handoff-artifact", `${base}/actions/artifacts?name=intake-handoff&per_page=100`, ["artifacts.id", "artifacts.expired", "artifacts.created_at", "artifacts.workflow_run.id"]);
    if (run && artifact && !("handoff-index" in pages))
      reads.push({ file: "handoff-index", command: `infinitary-forge-axi artifact --run-id ${run} --artifact-id ${artifact} --file index.json` });
  }
  return reads;
}

/** A path as one shell word, quoted only when it holds more than path characters. */
const shellWord = (text) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

const USAGE = [
  "Usage: owed-items.mjs reads --dir DIR --repo OWNER/REPO --since <ISO time|none today>",
  "       owed-items.mjs in-flight --dir DIR --since <ISO time|none today>",
  "       owed-items.mjs batches --dir DIR --since <ISO time|none today> [--json]",
  "       owed-items.mjs logins --dir DIR",
].join("\n");

/**
 * An ISO day and clock, then its zone, or no zone before a parenthesis or the end. `UTC+8` names
 * another zone, so it is no match for `UTC`.
 */
const ISO_TIME =
  /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(?: ?(Z|UTC|GMT|[+-]\d\d:?\d\d)(?![\w+-])|(?=\s*(?:\(|$)))/i;
/**
 * A date that opens the value and names its year. `Date.parse` alone skips words it does not know
 * and supplies a missing year, so it reads a task key such as INF-12 as December 2001.
 */
const DATED =
  /^(?=.*\d{4})(?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|sun|mon|tue|wed|thu|fri|sat)[a-z]*\b)/i;

/**
 * The value of a list brief's "Previous round started:" line: null for "none today", else the time
 * in UTC, or undefined when it holds neither. Words after "none today" or after an ISO time are a
 * note, such as the earlier list's key, and an ISO time with no zone is in UTC, as the rule asks
 * for it. The intake replay scorer reads the line with this too, so a replay passes exactly the
 * values the list step can use.
 */
export function previousRound(value) {
  const text = value.trim();
  if (/^none today\b/i.test(text)) return null;
  const [, day, clock, zone = "Z"] = text.match(ISO_TIME) ?? [];
  const time = day ? at(`${day} ${clock} ${zone}`) : DATED.test(text) ? at(text) : Number.NaN;
  return Number.isNaN(time) ? undefined : utc(time);
}

function sinceOf(value) {
  if (!value) throw new Error("--since takes the brief's Previous round started time, or none today");
  const since = previousRound(value);
  if (since === undefined) {
    throw new Error(`--since ${value.trim()} is not a time with its date, such as 2026-12-24T09:56Z, or none today`);
  }
  return since;
}

/** What the task record is asked for: news since the previous round, and waiting tasks once an open issue was handed over. */
const recordScope = (since, saved, now) => ({
  newsSince: since === null ? utc(Math.floor((now - NEWS_LOOKBACK) / HOUR) * HOUR) : utc(since),
  waitingTasks: saved.open.some((item) => labelsOf(item).some((name) => HANDOFF_LABELS.includes(name))),
});

const readCommand = (read, dir) =>
  `${read.command ?? `infinitary-forge-axi read --path ${shellWord(read.path)} ${read.fields.map((field) => `--fields ${field}`).join(" ")}`} > ${shellWord(join(dir, read.file))}`;

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        repo: { type: "string" },
        since: { type: "string" },
        "batch-size": { type: "string", default: String(BATCH_SIZE) },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exit(2);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const command = positionals[0] ?? "batches";
  if (!values.dir || !["batches", "reads", "logins", "in-flight"].includes(command)) {
    console.error(USAGE);
    process.exit(2);
  }
  const now = Date.now();
  try {
    if (command === "in-flight") {
      const flight = inFlightFrom(readTaskAnswers(values.dir), recordScope(sinceOf(values.since), readSaved(values.dir, []), now));
      if (flight.reads.length) {
        for (const read of flight.reads) console.log(`${read.command} > ${shellWord(join(values.dir, read.file))}`);
        return;
      }
      console.log(`In flight: ${flight.items.length} items from ${flight.tasks.length} live tasks; news on ${new Set(flight.news.map((entry) => entry.number)).size}.`);
      if (flight.unnamed.length) console.log(`Waiting tasks whose title names no item, so an issue one carries may be listed: ${flight.unnamed.join(", ")}`);
      return;
    }
    if (command === "reads") {
      if (!/^[\w.-]+\/[\w.-]+$/.test(values.repo ?? "")) {
        throw new Error("--repo takes OWNER/REPO, the GitHub repository the project lives in");
      }
      const since = sinceOf(values.since);
      // The commands it prints save into DIR, and a shell's `> FILE` makes no folder.
      mkdirSync(values.dir, { recursive: true });
      const refused = [];
      const saved = readSaved(values.dir, refused);
      const reads = readsToSave(saved, { repo: values.repo, since: windowOf(since), now, handoff: GITHUB_HANDS_OVER });
      for (const { reason } of refused) console.log(`${reason.replace(/: read it again.*$/, "")}, so it counts as not saved.`);
      if (reads.length) {
        for (const read of reads) console.log(readCommand(read, values.dir));
        return;
      }
      console.log(`All ${Object.keys(saved.pages).length} GitHub reads are saved.`);
      return;
    }
    const saved = readSaved(values.dir);
    if (command === "logins") {
      const logins = loginsToRead(saved);
      console.log(logins.length ? logins.join("\n") : "No permission left to read.");
      return;
    }
    const since = sinceOf(values.since);
    const flight = inFlightFrom(readTaskAnswers(values.dir), recordScope(since, saved, now));
    const unsaved = readsToSave(saved, { repo: "OWNER/REPO", since: windowOf(since), now, handoff: GITHUB_HANDS_OVER });
    const missing = [];
    if (flight.reads.length) {
      missing.push(
        `${flight.reads.length} task record reads are not saved, such as ${flight.reads[0].file}: run owed-items.mjs in-flight --dir DIR --since "${values.since.trim()}" and save each read it prints`,
      );
    }
    if (unsaved.length) {
      missing.push(
        `${unsaved.length} GitHub ${unsaved.length === 1 ? "read is" : "reads are"} not saved, such as ${unsaved[0].file}: run owed-items.mjs reads --dir DIR --repo OWNER/REPO --since "${values.since.trim()}" and save each read it prints`,
      );
    }
    if (missing.length) throw new Error(missing.join("\n"));
    const batchSize = Number(values["batch-size"]);
    const { run, artifact, index, lab } = saved.handoff;
    const local = { now, sends: GITHUB_HANDS_OVER, news: [...flight.news, ...labNews(index)], waiting: flight.waiting };
    const result = splitDigests(owedItems({ ...saved, since: windowOf(since), inFlight: flight.items, local, batchSize }), index ? { run, artifact, items: index } : null, batchSize);
    if (values.json) {
      console.log(JSON.stringify(result));
      return;
    }
    const s = result.skipped;
    console.log(
      `Listed ${result.listed} (${result.noReply} with no crew reply) in ${result.batches.length + result.digests.length} batches; not listed: ${s.waitingOnAuthor} waiting on author, ${s.canWrite} by accounts that can write, ${s.automation} by automation, ${s.inFlight} in flight, ${s.onGitHub} still with GitHub, ${s.unchanged} unchanged.`,
    );
    for (const digest of result.digests) console.log(`Digest batch, run ${digest.run}, artifact ${digest.artifact}, file ${digest.file}: ${digest.items.join(", ")}`);
    for (const line of labLines(lab, { now, firstToday: since === null })) console.log(line);
    result.batches.forEach((batch, i) => console.log(`Batch ${i + 1}: ${batch.join(", ")}`));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
