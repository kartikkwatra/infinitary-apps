/**
 * The schema of the reader's digest (docs/outside-intake.md, "The read"), checked by a script so the
 * reader's words reach the drafter only in the digest's fields. Keys outside the schema are dropped;
 * an item whose fields break the schema, or that holds a link, leaves the digest and is named unread.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const READINGS = ["bug", "idea", "idea-number", "question", "security", "pull"];
const STATUS_STATES = ["success", "failure", "error", "pending", "missing"];
/** A digest field is the reader's own short words; a longer one is an item's words carried over. */
const TEXT = 1_500;
const QUOTE = 600;
const LIST = 20;
/** Raw links in items stay with the reader ("The read"). */
const LINK = /\bhttps?:\/\/|\bwww\.[a-z0-9-]+\.[a-z]/i;

class Refused extends Error {}

const text = (value, field, max = TEXT, { nullable = false } = {}) => {
  if (value === null && nullable) return null;
  if (typeof value !== "string") throw new Refused(`${field} is not text`);
  if (value.length > max) throw new Refused(`${field} is longer than ${max} characters`);
  if (LINK.test(value)) throw new Refused(`${field} holds a link`);
  return value;
};
const list = (value, field, each) => {
  if (!Array.isArray(value)) throw new Refused(`${field} is not a list`);
  if (value.length > LIST) throw new Refused(`${field} holds more than ${LIST} entries`);
  return value.map((entry, i) => each(entry, `${field}[${i}]`));
};
const oneOf = (value, field, allowed) => {
  if (!allowed.includes(value)) throw new Refused(`${field} is not one of ${allowed.join(", ")}`);
  return value;
};
const int = (value, field) => {
  if (!Number.isInteger(value) || value < 0) throw new Refused(`${field} is not a whole number`);
  return value;
};
const bool = (value, field) => {
  if (typeof value !== "boolean") throw new Refused(`${field} is not true or false`);
  return value;
};

const commitId = (value) => {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) throw new Refused("pull.head is not a full commit id");
  return value;
};

function checkPull(pull) {
  if (pull === null) return null;
  if (typeof pull !== "object") throw new Refused("pull is not an object");
  return {
    head: commitId(pull.head),
    statuses: {
      agreement: oneOf(pull.statuses?.agreement, "pull.statuses.agreement", STATUS_STATES),
      careful: oneOf(pull.statuses?.careful, "pull.statuses.careful", STATUS_STATES),
    },
    lines: pull.lines === null ? null : int(pull.lines, "pull.lines"),
    files: list(pull.files ?? [], "pull.files", (f, field) => text(f, field, 300)),
    checkFiles: list(pull.checkFiles ?? [], "pull.checkFiles", (f, field) => text(f, field, 300)),
    runsWaiting: list(pull.runsWaiting ?? [], "pull.runsWaiting", int),
    runsFailed: list(pull.runsFailed ?? [], "pull.runsFailed", int),
    failedCheckNote: text(pull.failedCheckNote ?? null, "pull.failedCheckNote", 300, { nullable: true }),
    closes: list(pull.closes ?? [], "pull.closes", int),
    maintainerCanModify: bool(pull.maintainerCanModify, "pull.maintainerCanModify"),
    strategy: text(pull.strategy ?? "", "pull.strategy"),
  };
}

/** One item's digest in the schema's fields alone, or a `Refused` naming why not. */
function checkItem(item, batch) {
  if (!item || typeof item !== "object") throw new Refused("an item is not an object");
  const number = int(item.number, "number");
  if (!batch.includes(number)) throw new Refused(`#${number} is not in this batch`);
  const kind = oneOf(item.kind, "kind", ["issue", "pull"]);
  return {
    number,
    kind,
    author: text(item.author, "author", 100),
    authorCanWrite: bool(item.authorCanWrite, "authorCanWrite"),
    labels: list(item.labels ?? [], "labels", (l, field) => text(l, field, 100)),
    sinceCrewReply: text(item.sinceCrewReply ?? "", "sinceCrewReply"),
    reading: oneOf(item.reading, "reading", READINGS),
    problem: text(item.problem ?? "", "problem"),
    version: text(item.version ?? null, "version", 100, { nullable: true }),
    steps: list(item.steps ?? [], "steps", (s, field) => text(s, field, 400)),
    seen: text(item.seen ?? "", "seen"),
    expected: text(item.expected ?? "", "expected"),
    errors: list(item.errors ?? [], "errors", (e, field) => text(e, field, QUOTE)),
    measurements: list(item.measurements ?? [], "measurements", (m, field) => ({
      what: text(m?.what, `${field}.what`, 400),
      kind: oneOf(m?.kind, `${field}.kind`, ["measured", "estimated"]),
    })),
    pull: kind === "pull" ? checkPull(item.pull ?? null) : null,
    oneAccountSeveralItems: bool(item.oneAccountSeveralItems ?? false, "oneAccountSeveralItems"),
    odd: list(item.odd ?? [], "odd", (o, field) => text(o, field, 400)),
  };
}

/**
 * Checks a reader's answer against the schema for `batch`, the item numbers it was given. Returns
 * the digest to store and each item left out with its reason; an item the reader did not return
 * counts as unread, which a later run lists again.
 */
export function checkDigest(answer, batch) {
  const items = [];
  const unread = [];
  const given = Array.isArray(answer?.items) ? answer.items : [];
  const seen = new Set();
  for (const raw of given) {
    try {
      const item = checkItem(raw, batch);
      if (seen.has(item.number)) throw new Refused(`#${item.number} appears twice`);
      seen.add(item.number);
      items.push(item);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const number = Number.isInteger(raw?.number) && batch.includes(raw.number) ? raw.number : null;
      unread.push({ number, reason: error.message });
    }
  }
  for (const number of batch) {
    if (!seen.has(number) && !unread.some((u) => u.number === number)) unread.push({ number, reason: "not in the digest" });
  }
  return { items, unread };
}

/**
 * The digest with each item's `actAt`, the newest outside act fetch-items.mjs had read when the
 * reader saw the item, never the reader's own word. A reply answers no act after it.
 */
export function dateDigest(digest, read) {
  const acts = new Map(read.items.map((item) => [item.number, item.actAt]));
  return { ...digest, items: digest.items.map((item) => ({ ...item, actAt: acts.get(item.number) ?? null })) };
}

function main() {
  const { values } = parseArgs({ options: { answer: { type: "string" }, read: { type: "string" }, batch: { type: "string" }, out: { type: "string" } } });
  if (!values.answer || !values.read || !values.batch || !values.out) {
    console.error("Usage: digest.mjs --answer FILE --read ITEMS_FILE --batch 1,2 --out FILE");
    process.exit(2);
  }
  const batch = values.batch.split(",").map(Number);
  const digest = dateDigest(checkDigest(JSON.parse(readFileSync(values.answer, "utf8")), batch), JSON.parse(readFileSync(values.read, "utf8")));
  writeFileSync(values.out, `${JSON.stringify(digest, null, 2)}\n`);
  console.log(`Digest: ${digest.items.length} items kept, ${digest.unread.length} left for a later run.`);
  for (const entry of digest.unread) console.log(`Left out #${entry.number ?? "?"}: ${entry.reason}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
