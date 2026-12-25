/**
 * The list step of GitHub's intake shadow, with no model (docs/outside-intake.md, "On GitHub, in
 * shadow"): it reads the same metadata "The list" names, decides the owed items with
 * owed-items.mjs, and caps how many batches one run and one day start.
 */

import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loginsToRead, owedItems } from "../owed-items.mjs";
import { gitHubReader } from "./github.mjs";

/** At most 25 batches read at once, the plan's bound; one run starts no more than it can run at once. */
export const BATCHES_PER_RUN = 25;
/** 60 batches of 20 is 1,200 item reads a day, about eight times an ordinary day's 150 looks. */
export const BATCHES_PER_DAY = 60;
/** The day the cap counts in, and the day "none today" means, as the six local rounds count it. */
export const DAY_ZONE = "America/Los_Angeles";

export const dayOf = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: DAY_ZONE }).format(new Date(ms));

/**
 * How many of `batches` this run starts: no more than one run's cap, and no more than the day's
 * cap leaves after `ledger` (the batches earlier runs started on its day). Returns the batches to
 * start, how many wait for a later run, and the ledger to keep.
 */
export function capBatches(batches, { ledger, now }) {
  const day = dayOf(now);
  const usedToday = ledger?.day === day ? Number(ledger.batches) || 0 : 0;
  const room = Math.max(0, Math.min(BATCHES_PER_RUN, BATCHES_PER_DAY - usedToday));
  const start = batches.slice(0, room);
  return {
    start,
    waiting: batches.length - start.length,
    usedToday,
    ledger: { day, batches: usedToday + start.length },
  };
}

/**
 * `since` for owed-items, from `cursor`, the cursor the newest successful run kept: its window
 * start on the same Pacific day, or null on the day's first run, which reads every open item's
 * comments as the local day's first round does.
 */
export function sinceFrom(cursor, now) {
  return cursor?.day === dayOf(now) ? (cursor.since ?? null) : null;
}

/**
 * The listing without the items an earlier successful run of the same Pacific day already read at
 * the same outside act: the shadow posts nothing, so an unanswered item would otherwise be read
 * again every half hour until the local round replies. An item with no act time is kept.
 */
export function dropAlreadyRead(listing, cursor, { now, batchSize = 20 }) {
  const read = cursor?.day === dayOf(now) ? (cursor.read ?? {}) : {};
  const keep = listing.batches.flat().filter((n) => !listing.acts?.[n] || read[n] !== listing.acts[n]);
  const batches = [];
  for (let i = 0; i < keep.length; i += batchSize) batches.push(keep.slice(i, i + batchSize));
  return { ...listing, batches, alreadyRead: listing.batches.flat().length - keep.length };
}

/**
 * The cursor this run keeps if every job of it succeeds; the workflow's last job saves it only
 * then. Its window moves to this run's start only when the list read the metadata and left no
 * batch waiting, so a manual start or a capped run leaves the next run the same window. `read`
 * adds the act times of the items this run starts.
 */
export function nextCursor(cursor, { now, listedMetadata, waiting, started, acts }) {
  const day = dayOf(now);
  const same = cursor?.day === day ? cursor : null;
  const read = { ...(same?.read ?? {}) };
  for (const n of started) if (acts?.[n]) read[n] = acts[n];
  return { day, since: listedMetadata && waiting === 0 ? new Date(now).toISOString() : (same?.since ?? null), read };
}

/** Reads "The list"'s metadata through `gh`, a `gitHubReader`, into what `owedItems` takes. */
export async function readListMetadata(gh, { since, now }) {
  const open = await gh.readAll("/{repo}/issues?state=open&sort=created&direction=asc&per_page=100", { maxPages: 50 });
  const closed = await gh.read("/{repo}/issues?state=closed&sort=updated&direction=desc&per_page=100");
  const oldest = open.reduce((min, item) => (min && min < item.created_at ? min : item.created_at), null);
  const commentsSince = since ?? oldest ?? new Date(now).toISOString();
  const comments = await gh.readAll(
    `/{repo}/issues/comments?since=${encodeURIComponent(commentsSince)}&sort=created&direction=asc&per_page=100`,
    { maxPages: 100 },
  );
  const pulls = await gh.readAll("/{repo}/pulls?state=open&per_page=100");
  const pushSince = since ?? new Date(now - 86_400_000).toISOString();
  const pushes = await gh.readAll(
    `/{repo}/actions/workflows/check-file-flag.yml/runs?created=${encodeURIComponent(`>=${pushSince}`)}&per_page=100`,
    { key: "workflow_runs" },
  );
  const saved = { open, closed, comments, pulls, pushes, permissions: {} };
  for (const login of loginsToRead(saved)) {
    const answer = await gh.read(`/{repo}/collaborators/${encodeURIComponent(login)}/permission`);
    saved.permissions[login] = answer.permission ?? "none";
  }
  return saved;
}

/** Item numbers a manual start names, in their order, at most one batch each 20. */
export function manualBatches(items, batchSize) {
  const numbers = [...new Set(String(items).split(/[\s,#]+/).filter(Boolean).map(Number))];
  if (numbers.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error(`Not item numbers: ${items}`);
  const batches = [];
  for (let i = 0; i < numbers.length; i += batchSize) batches.push(numbers.slice(i, i + batchSize));
  return batches;
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      ledger: { type: "string" },
      cursor: { type: "string" },
      items: { type: "string", default: "" },
    },
  });
  if (!values.out) {
    console.error("Usage: list.mjs --out DIR [--ledger FILE] [--cursor FILE] [--items 12,34]");
    process.exit(2);
  }
  const now = Date.now();
  const gh = gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const readJson = (file) => (file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
  const cursor = readJson(values.cursor);
  const manual = Boolean(values.items.trim());
  let listing;
  if (manual) {
    const batches = manualBatches(values.items, 20);
    listing = { since: "manual", listed: batches.flat().length, noReply: null, batches, skipped: null, acts: {}, alreadyRead: 0 };
  } else {
    const since = sinceFrom(cursor, now);
    listing = dropAlreadyRead(owedItems({ ...(await readListMetadata(gh, { since, now })), since }), cursor, { now });
  }
  const capped = capBatches(listing.batches, { ledger: readJson(values.ledger), now });
  mkdirSync(values.out, { recursive: true });
  const result = { ...listing, batches: capped.start, waiting: capped.waiting, usedToday: capped.usedToday, reads: gh.calls };
  writeFileSync(join(values.out, "list.json"), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(values.out, "ledger.json"), `${JSON.stringify(capped.ledger)}\n`);
  const next = nextCursor(cursor, { now, listedMetadata: !manual, waiting: capped.waiting, started: capped.start.flat(), acts: listing.acts });
  writeFileSync(join(values.out, "cursor.json"), `${JSON.stringify(next)}\n`);
  const matrix = capped.start.map((batch, i) => ({ index: i + 1, items: batch.join(",") }));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `batches=${JSON.stringify(matrix)}\n`);
  const s = listing.skipped;
  console.log(
    `Listed ${listing.listed} since ${listing.since ?? "none today"}, ${listing.alreadyRead} already read at the same act today; starting ${capped.start.length} batches, ${capped.waiting} waiting for a later run (${capped.usedToday} started earlier today of ${BATCHES_PER_DAY}); ${gh.calls} reads.`,
  );
  if (s) console.log(`Not listed: ${s.waitingOnAuthor} waiting on author, ${s.canWrite} by accounts that can write, ${s.automation} by automation, ${s.unchanged} unchanged.`);
  capped.start.forEach((batch, i) => console.log(`Batch ${i + 1}: ${batch.join(", ")}`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
