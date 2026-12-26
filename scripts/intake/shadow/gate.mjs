/**
 * The gate of GitHub's side of intake, with no model (docs/outside-intake.md, "On GitHub"): for each
 * draft it decides whether the send task would send it or leave it for the maintainer, from
 * draft-check.mjs, the one-reply rule, "What is odd" and the checker's verdicts, and what GitHub's
 * side then does with the item. No agent certifies its own reply. It writes nothing to GitHub: it
 * stores the decisions, and the posting job posts only a text whose hash this gate recorded.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ACCEPTED, HANDOFF_LABELS, isRegistryItem, NEEDS_MAINTAINER, NEEDS_REPRODUCE, WAITING } from "../../intake-labels.mjs";
import { checkDraft, readMethodTemplates } from "../draft-check.mjs";
import { isBotCrewReply } from "../outside.mjs";
import { gitHubReader } from "./github.mjs";
import { tokenShapes } from "./token-shape.mjs";

const CLAIM_BASES = new Set(["item", "file", "release"]);

/**
 * Whether the checker's verdict passes a claim resting on `restsOn`: a file or a release must hold
 * when reread; a claim resting on the item passes as the reader's reading ("The send task").
 */
const passes = (verdict, restsOn) => verdict === "holds" || (verdict === "reading" && restsOn === "item");

/**
 * Whether a reply still answers an outside act: no crew reply came after the author's or another
 * outside account's newest act ("The send task", "Every write"). `meta.comments` holds each
 * comment's author facts and time, never its words.
 */
export function owesReply(meta) {
  return Date.parse(newestOutsideAct(meta)) > newestCrewReply(meta);
}

/** When the author or another outside account last acted: filing the item or commenting. */
export function newestOutsideAct(meta) {
  const times = [meta.createdAt, ...meta.comments.filter((c) => !c.bot && !c.canWrite).map((c) => c.createdAt)];
  return times.reduce((newest, time) => (Date.parse(time) > Date.parse(newest) ? time : newest));
}

const isCrewReply = (comment) => Boolean(comment.crewReply) || (!comment.bot && comment.canWrite);

/** When the crew, or GitHub's side, last replied, in milliseconds; -Infinity when neither did. */
export const newestCrewReply = (meta) => Math.max(-Infinity, ...meta.comments.filter(isCrewReply).map((c) => Date.parse(c.createdAt)));

/** Whether anyone of the crew, or GitHub's side, ever replied on the item. */
export const hasCrewReply = (meta) => meta.comments.some(isCrewReply);

/** The hash that ties a stored reply to the text the gate passed. */
export const hashOf = (body) => createHash("sha256").update(String(body), "utf8").digest("hex");

/** The dispositions that rest on the crew's own record or the maintainer's choice, never on what GitHub's side can read. */
const RECORD_DISPOSITIONS = new Set(["released", "pr-welcome"]);
/** The readings whose first reply carries no mark ("What a round answers"). */
const UNMARKED_READINGS = new Set(["bug", "idea-number"]);

/**
 * What GitHub's side does with an item once decided: post the passed reply or not, and the label
 * that hands the item to the local round, or null for none. An item GitHub's side never answers
 * (a pull request, a closed one, a report of a registry listing, one that already waits on its author or the local round) and one
 * whose facts are unknown get neither; so does one no agent finished, which a later run reads again.
 */
export function actionFor({ decision, digest, meta, finished }) {
  const nothing = { post: false, label: null };
  if (!meta || meta.kind !== "issue" || meta.state !== "open" || !finished || !digest || !owesReply(meta)) return nothing;
  const labels = meta.labels ?? [];
  if (isRegistryItem(labels) || labels.some((name) => name === WAITING || HANDOFF_LABELS.includes(name))) return nothing;
  if (decision.decision !== "would-send" || hasCrewReply(meta)) return { post: false, label: NEEDS_MAINTAINER };
  if (decision.noMark && digest.reading === "bug") return { post: true, label: NEEDS_REPRODUCE };
  // Its offer, or the plan its acceptance promises, waits for the maintainer's pick on the local side.
  const owesOffer = decision.offer !== null || decision.noMark || decision.disposition === ACCEPTED;
  return { post: true, label: owesOffer ? NEEDS_MAINTAINER : null };
}

/** One draft's decision: `would-send`, or `hold` with every reason found. */
export function decide({ draft, digest, verdict, meta, releases, strategyFile, pagePath }) {
  const reasons = [];
  const shapes = tokenShapes(JSON.stringify(draft));
  if (shapes.length) return { decision: "refused", reasons: [`holds a token shape: ${shapes.join(", ")}`] };
  if (!digest) reasons.push("no digest for this item");
  if (!meta) reasons.push("GitHub's facts for this item could not be read");
  else {
    if (meta.state !== "open") reasons.push("the item is closed");
    if (!owesReply(meta)) reasons.push("a crew reply already came after the newest outside act");
    if (meta.openPulls?.length) reasons.push(`an open pull request names it: ${meta.openPulls.map((n) => `#${n}`).join(", ")}`);
    if (draft.author && meta.author && draft.author.toLowerCase() !== meta.author.toLowerCase()) reasons.push("the draft names another author");
    if (draft.kind !== meta.kind) reasons.push(`the draft calls ${meta.kind === "pull" ? "a pull request" : "an issue"} ${draft.kind === "pull" ? "a pull request" : "an issue"}`);
  }
  const release = draft.release ? releases.find((r) => r.tag === draft.release) : null;
  if (draft.release && !release) reasons.push(`release ${draft.release} is not a published release`);
  const check = checkDraft({
    draft: draft.body,
    author: meta?.author ?? draft.author,
    itemKind: (meta?.kind ?? draft.kind) === "pull" ? "pull" : "issue",
    noMark: Boolean(draft.noMark),
    prerelease: release ? Boolean(release.prerelease) : undefined,
    strategyFile,
    ...(pagePath ? { pagePath } : {}),
  });
  for (const problem of check.problems) reasons.push(`draft-check ${problem.check}: ${problem.message}`);
  if (!draft.noMark && (draft.disposition ?? null) !== check.disposition) reasons.push("the drafted disposition differs from the reply's mark");
  if (check.disposition === "declined") reasons.push("a reply that says no waits for the maintainer");
  if (RECORD_DISPOSITIONS.has(check.disposition)) reasons.push(`${check.disposition} rests on the crew's record`);
  const unmarkedReading = UNMARKED_READINGS.has(digest?.reading);
  if (check.disposition === ACCEPTED && unmarkedReading) reasons.push("a bug or an idea whose case is a number is never accepted from reading it");
  if (draft.noMark && digest && !unmarkedReading) reasons.push("only a bug's or a measured idea's first reply carries no mark");
  if (draft.noMark && digest?.reading === "bug" && !digest.steps?.length) reasons.push("the report gives no steps to reproduce");
  const claims = Array.isArray(draft.claims) ? draft.claims : [];
  if (!claims.length) reasons.push("the draft lists no claim and what it rests on");
  for (const claim of claims) if (!CLAIM_BASES.has(claim.restsOn)) reasons.push(`a claim rests on ${claim.restsOn ?? "nothing"}`);
  if (!verdict) reasons.push("the checker gave no verdict");
  else {
    // Each verdict names the draft claim it rechecks by index. A null index is a claim the checker
    // found that the drafter did not list: it passes only as holding or as the item's reading.
    const verdicts = Array.isArray(verdict.claims) ? verdict.claims : [];
    claims.forEach((claim, index) => {
      const found = verdicts.filter((v) => v.index === index);
      if (!found.length) reasons.push(`the checker gave no verdict on claim ${index + 1}`);
      for (const v of found) if (!passes(v.verdict, claim.restsOn)) reasons.push(`the checker found claim ${index + 1} ${v.verdict === "fails" ? "fails" : `is ${v.verdict ?? "unmarked"}`}`);
    });
    for (const v of verdicts) {
      if (v.index === null || v.index === undefined) {
        if (!passes(v.verdict, "item")) reasons.push(`the checker found an unlisted claim that ${v.verdict === "fails" ? "fails" : `is ${v.verdict ?? "unmarked"}`}`);
      } else if (!Number.isInteger(v.index) || v.index < 0 || v.index >= claims.length) reasons.push("the checker named a claim the draft does not list");
    }
  }
  if (digest?.reading === "security") reasons.push("a public report of a security problem");
  // "One account on several items" is a typed digest fact: alone it holds nothing, beside any other
  // sign it holds ("Standing answers", "What is odd"). Every written sign holds.
  const odd = [...(digest?.odd ?? []), ...(draft.odd ?? []), ...(verdict?.odd ?? [])];
  for (const sign of odd) reasons.push(`odd: ${sign}`);
  if (odd.length && digest?.oneAccountSeveralItems) reasons.push("odd: one account on several items, beside another sign");
  return { decision: reasons.length ? "hold" : "would-send", reasons, disposition: check.disposition };
}

/** Every item's decision for one batch. */
export function gateBatch({ batch, digest, drafts, verdicts, metas, releases, strategyFile, pagePath }) {
  const decisions = [];
  const byNumber = (list) => new Map((list ?? []).map((entry) => [entry.number, entry]));
  const digests = byNumber(digest?.items);
  const batchRead = Boolean(digest);
  const verdictsBy = byNumber(verdicts?.verdicts);
  const draftsBy = byNumber(drafts?.drafts);
  const skipped = byNumber(drafts?.skipped);
  const record = (number, decision) => {
    // An agent a limit stopped leaves no file, so its items count as unfinished, never as held.
    const finished = Boolean(drafts) && (decision.decision === "skip" || Boolean(verdicts));
    const action = decision.decision === "unread" ? { post: false, label: null } : actionFor({ decision, digest: digests.get(number), meta: metas[number], finished });
    decisions.push({ ...decision, action });
  };
  for (const number of batch) {
    const draft = draftsBy.get(number);
    const newest = metas[number] ? newestOutsideAct(metas[number]) : null;
    const digest = digests.get(number);
    // A decision is about the act the reader saw, so a comment written while the agents ran never
    // counts as answered.
    const actAt = digest ? (digest.actAt ?? null) : newest;
    if (digest && newest !== null && Date.parse(actAt) !== Date.parse(newest)) {
      record(number, { number, actAt, decision: "unread", reasons: ["someone wrote on it after the reader read it, so a later run reads it again"] });
    } else if (!digest) {
      const reason = batchRead ? "not in the digest; it is read again after a new outside act or on the next Pacific day" : "the batch's read left no digest";
      record(number, { number, actAt, decision: "unread", reasons: [reason] });
    } else if (draft) {
      const result = decide({ draft, digest, verdict: verdictsBy.get(number), meta: metas[number], releases, strategyFile, pagePath });
      const passed = result.decision === "would-send" ? { passed: hashOf(draft.body) } : {};
      record(number, { number, actAt, kind: draft.kind, noMark: Boolean(draft.noMark), offer: draft.offer ?? null, ...result, ...passed, ...(result.decision === "refused" ? {} : { body: draft.body }) });
    } else {
      const skip = skipped.get(number);
      record(number, { number, actAt, decision: "skip", reasons: [skip ? `${skip.reason}: ${skip.note ?? ""}`.trim() : "the drafter returned nothing for it"] });
    }
  }
  return decisions;
}

/**
 * The repository's open pull requests that name an issue. GitHub's own closing links are narrower:
 * "Closes #1, #2" links only #1. So any mention counts, and a round judges what the author meant.
 */
export async function openPullsNaming(gh, { number, repositoryUrl }) {
  const events = await gh.readAll(`/{repo}/issues/${number}/timeline?per_page=100`, { maxPages: 10 });
  const sources = events.filter((event) => event.event === "cross-referenced").map((event) => event.source?.issue);
  const open = sources.filter((source) => source?.pull_request && source.state === "open" && source.repository_url === repositoryUrl);
  return [...new Set(open.map((source) => source.number))];
}

/**
 * GitHub's facts the gate needs for each item: kind, state, author and each comment's author and
 * time, and with `pulls`, which a reply needs, the open pull requests that name an issue.
 */
export async function readMetas(gh, numbers, { pulls = false } = {}) {
  const { crewmateLine } = readMethodTemplates();
  const permissions = new Map();
  const canWrite = async (login) => {
    if (!permissions.has(login)) {
      const answer = await gh.read(`/{repo}/collaborators/${encodeURIComponent(login)}/permission`);
      permissions.set(login, ["admin", "write"].includes(answer.permission));
    }
    return permissions.get(login);
  };
  const metas = {};
  for (const number of numbers) {
    try {
      const issue = await gh.read(`/{repo}/issues/${number}`);
      const comments = await gh.readAll(`/{repo}/issues/${number}/comments?per_page=100`, { maxPages: 10 });
      const facts = [];
      for (const comment of comments) {
        const bot = comment.user?.type === "Bot" || /\[bot\]$/.test(comment.user?.login ?? "");
        const crewReply = isBotCrewReply(comment, crewmateLine) ? { crewReply: true } : {};
        facts.push({ bot, canWrite: bot ? false : await canWrite(comment.user?.login ?? ""), createdAt: comment.created_at, ...crewReply });
      }
      metas[number] = { kind: issue.pull_request ? "pull" : "issue", state: issue.state, author: issue.user?.login ?? "", labels: (issue.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)), createdAt: issue.created_at, comments: facts };
      if (pulls && !issue.pull_request) metas[number].openPulls = await openPullsNaming(gh, { number, repositoryUrl: issue.repository_url });
    } catch {
      metas[number] = null;
    }
  }
  return metas;
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

async function main() {
  const { values } = parseArgs({
    options: {
      batch: { type: "string" },
      digest: { type: "string" },
      drafts: { type: "string" },
      verdicts: { type: "string" },
      releases: { type: "string" },
      strategy: { type: "string" },
      out: { type: "string" },
    },
  });
  if (!values.batch || !values.digest || !values.drafts || !values.verdicts || !values.releases || !values.strategy || !values.out) {
    console.error("Usage: gate.mjs --batch 1,2 --digest F --drafts F --verdicts F --releases F --strategy STRATEGY.md --out F");
    process.exit(2);
  }
  const batch = values.batch.split(",").map(Number);
  const gh = gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const [digest, drafts, verdicts] = [values.digest, values.drafts, values.verdicts].map(readJson);
  const decisions = gateBatch({
    batch,
    digest,
    drafts,
    verdicts,
    metas: await readMetas(gh, batch, { pulls: true }),
    releases: readJson(values.releases) ?? [],
    strategyFile: values.strategy,
  });
  // A step that fails leaves no file, so the cursor counts the batch as read only when all three did.
  const finished = Boolean(digest && drafts && verdicts);
  writeFileSync(values.out, `${JSON.stringify({ batch, finished, decisions }, null, 2)}\n`);
  const count = (kind) => decisions.filter((d) => d.decision === kind).length;
  console.log(`Gate: ${count("would-send")} would send, ${count("hold")} held, ${count("skip")} skipped, ${count("unread")} unread, ${count("refused")} refused. The gate posts nothing.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
