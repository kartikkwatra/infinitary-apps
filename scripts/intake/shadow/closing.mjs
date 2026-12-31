/**
 * Whether an issue may close as fixed or repeated, with no model (docs/outside-intake.md, "Closed on
 * GitHub"). `settleFind` turns the two closers' answers into one find beside git and the published
 * releases, and `decideClosing` holds it against GitHub's facts of the issue as they are now. It
 * stores each decision with its reply and writes nothing to GitHub.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ACCEPTED, HANDOFF_LABELS, isRegistryItem, PR_WELCOME, RELEASED, WAITING } from "../../intake-labels.mjs";
import { checkDraft, renderClosing } from "../draft-check.mjs";
import { appOfCommit, publicRelease, readStore } from "../public-release.mjs";
import { compareVersionTags } from "../release-holds.mjs";
import { isFind } from "./close-read.mjs";
import { reportedTag } from "./closing-facts.mjs";
import { hashOf, hasCrewReply, newestOutsideAct, owesReply, readMetas } from "./gate.mjs";
import { gitHubReader } from "./github.mjs";

/** Labels that say someone acts on the issue, so closing it is not this side's to decide. */
const TAKEN = new Set([ACCEPTED, WAITING, RELEASED, ...HANDOFF_LABELS]);

/** Fewer letters of a commit id than this name nothing for certain. */
const SHORTEST_COMMIT = 9;

/** The offered commits an answer names, or null when it names one it was not offered, or none. */
function commitsOf(answer, offered) {
  const named = Array.isArray(answer.commits) ? answer.commits : [];
  const found = named.map((name) => (typeof name === "string" && name.length >= SHORTEST_COMMIT ? offered.find(({ commit }) => commit.startsWith(name)) : undefined));
  return named.length && found.every(Boolean) ? found.map(({ commit }) => commit) : null;
}

/**
 * The find both closers agree on for one issue: `{number, found, commits, older, out, files, reasons}`,
 * where `reasons` is every one why it is none. `facts` is what `writeFacts` returned and
 * `releaseOf(commits)` says where work is out, as `publicRelease` does. `read` is whether the
 * closers finished with the issue, a find no second one read being unfinished.
 */
export function settleFind({ issue, answers, facts, releaseOf }) {
  const { number, since, digest } = issue;
  const mine = answers.filter((answer) => answer.number === number);
  const first = mine.find((answer) => answer.reader === 1);
  const second = mine.find((answer) => answer.reader === 2);
  const files = [...new Set(mine.flatMap((answer) => (Array.isArray(answer.files) ? answer.files : [])))].filter((file) => typeof file === "string").slice(0, 20);
  const base = { number, files, why: mine.map((answer) => String(answer.why ?? "").slice(0, 600)) };
  const none = (reasons, read = true) => ({ ...base, read, found: null, reasons });
  if (!first) return none(["no closer read it"], false);
  if (!isFind(first)) return none([first.odd?.length ? "the first closer found something odd" : "the first closer found it open"]);
  if (!second) return none(["no second closer read it"], false);
  if (!isFind(second)) return none([second.odd?.length ? "the second closer found something odd" : "the second closer found it open"]);
  if (first.found !== second.found) return none(["the closers differ on how it is settled"]);
  if (first.found === "repeated") {
    const older = first.older;
    if (older !== second.older) return none(["the closers name different issues"]);
    if (!Number.isInteger(older) || older >= number || !facts.open.includes(older)) return none(["the issue they name is not an older open one they were given"]);
    return { ...base, read: true, found: "repeated", older, reasons: [] };
  }
  const offered = facts.commits.filter(({ at }) => Date.parse(at) >= Date.parse(since));
  const commits = [first, second].map((answer) => commitsOf(answer, offered));
  if (commits.includes(null)) return none(["a closer named no commit since the version the issue reports"]);
  const all = [...new Set(commits.flat())];
  const out = releaseOf(all);
  const tag = reportedTag(digest);
  // A release the fault was seen on, or a later one, that holds the commit shows it fixed nothing.
  if (tag && out.release?.name.startsWith("v") && compareVersionTags(tag, out.release.name) >= 0) return none([`it was reported on ${tag}, which already holds the work`]);
  return { ...base, read: true, found: "fixed", commits: all, out, reasons: [] };
}

/**
 * Whether the issue a find is about may close now, `{number, close, reasons}` with the reply and its
 * hash when it may. `meta` and `older` are GitHub's facts of the issue and of the one a repeat names,
 * as `readMetas` gives them, and `digest` is what the closers judged.
 */
export function decideClosing({ find, digest, meta, older }) {
  const reasons = [...find.reasons];
  if (!find.found && !reasons.length) reasons.push("no find");
  for (const sign of digest?.odd ?? []) reasons.push(`the reader found something odd: ${sign}`);
  if (!meta) reasons.push("GitHub's facts for this issue could not be read");
  else {
    const labels = meta.labels ?? [];
    if (meta.kind !== "issue" || meta.state !== "open") reasons.push("it is not an open issue");
    if (isRegistryItem(labels) || labels.some((name) => TAKEN.has(name))) reasons.push(`it is labeled ${labels.join(", ")}`);
    const welcomed = labels.includes(PR_WELCOME);
    if (!welcomed && (digest?.reading !== "bug" || hasCrewReply(meta))) reasons.push("it neither welcomes a pull request nor is a new bug");
    if (welcomed && owesReply(meta)) reasons.push("someone wrote on it after the crew's last reply");
    if (!digest?.actAt || Date.parse(digest.actAt) !== Date.parse(newestOutsideAct(meta))) reasons.push("someone wrote on it after its digest was made");
    if (!Array.isArray(meta.openPulls)) reasons.push("GitHub's open pull requests for it could not be read");
    else if (meta.openPulls.length) reasons.push(`an open pull request names it: ${meta.openPulls.map((n) => `#${n}`).join(", ")}`);
  }
  if (find.found === "fixed" && !find.out?.release) reasons.push(`no release people can get holds the work; it waits for ${find.out?.waits ?? "one"}`);
  if (find.found === "repeated" && (older?.kind !== "issue" || older.state !== "open")) reasons.push(`#${find.older} is not an open issue`);
  if (reasons.length) return { number: find.number, close: false, reasons };
  const reply =
    find.found === "fixed"
      ? { release: find.out.release.name, releaseUrl: find.out.release.url, prerelease: find.out.release.prerelease }
      : { older: find.older };
  const body = renderClosing({ author: meta.fromDiscord ? null : meta.author, ...reply });
  const check = checkDraft({ draft: body, author: meta.author, fromDiscord: Boolean(meta.fromDiscord), itemKind: "issue", closing: true, ...reply });
  if (!check.ok) return { number: find.number, close: false, reasons: check.problems.map((problem) => `draft-check ${problem.check}: ${problem.message}`) };
  return { number: find.number, close: true, reasons: [], disposition: check.disposition, ...reply, body, passed: hashOf(body) };
}

/** Holds each repeat whose older issue closes in the same run: its reporter would be sent to a closed one. */
export function holdChains(decisions) {
  const closing = new Set(decisions.filter((decision) => decision.close).map((decision) => decision.number));
  return decisions.map((decision) => {
    if (!decision.close || !closing.has(decision.older)) return decision;
    const { body: _body, passed: _passed, ...rest } = decision;
    return { ...rest, close: false, reasons: [`#${decision.older} closes in the same run`] };
  });
}

/** Every find of a run held against GitHub's facts, oldest issue first. `digests` is by number. */
export async function decideFinds(gh, { finds, digests }) {
  const found = finds.filter((find) => find.found);
  const metas = await readMetas(gh, found.map((find) => find.number), { pulls: true });
  const older = await readMetas(gh, [...new Set(found.flatMap((find) => find.older ?? []))]);
  return holdChains([...finds].sort((a, b) => a.number - b.number).map((find) => (find.found ? decideClosing({ find, digest: digests.get(find.number), meta: metas[find.number], older: older[find.older] }) : { number: find.number, close: false, reasons: find.reasons })));
}

/**
 * Where work is out: the first stable release that holds all of it, or while none does the first
 * published one ("A fix the report did not lead to").
 */
export function closingRelease({ commits, releases, store, repository, cwd }) {
  const work = commits.map((commit) => ({ commit, app: appOfCommit(commit, cwd) }));
  const stable = publicRelease({ work, releases: releases.filter((release) => !release.prerelease), store, repository, cwd });
  return stable.release ? stable : publicRelease({ work, releases, store, repository, cwd });
}

async function main() {
  const { values } = parseArgs({ options: { settle: { type: "boolean", default: false }, facts: { type: "string" }, answers: { type: "string" }, releases: { type: "string" }, cwd: { type: "string", default: process.cwd() }, finds: { type: "string" }, out: { type: "string" } } });
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  if (values.settle && values.facts && values.answers && values.releases && values.out) {
    const facts = read(values.facts);
    // A step that stopped before it wrote an answer leaves every issue unread, which decides nothing.
    const { answers, stopped } = existsSync(values.answers) ? read(values.answers) : { answers: [], stopped: null };
    const releases = read(values.releases);
    const store = await readStore();
    const repository = process.env.GITHUB_REPOSITORY;
    const releaseOf = (commits) => closingRelease({ commits, releases, store, repository, cwd: values.cwd });
    const finds = facts.issues.map((issue) => settleFind({ issue, answers, facts, releaseOf }));
    writeFileSync(values.out, `${JSON.stringify({ finds, digests: facts.issues.map((issue) => issue.digest), stopped }, null, 2)}\n`);
    console.log(`Both closers found ${finds.filter((find) => find.found).length} of ${finds.length} issues fixed or repeated.`);
    return;
  }
  if (!values.settle && values.finds && values.out) {
    const { finds, digests } = read(values.finds);
    const gh = gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
    const decisions = await decideFinds(gh, { finds, digests: new Map(digests.map((digest) => [digest.number, digest])) });
    writeFileSync(values.out, `${JSON.stringify({ decisions }, null, 2)}\n`);
    for (const { number, close, reasons, disposition } of decisions) console.log(`#${number}: ${close ? `may close as ${disposition}` : `stays open, ${reasons.join("; ")}`}`);
    return;
  }
  console.error("Usage: closing.mjs --settle --facts F --answers F --releases F [--cwd CHECKOUT] --out FINDS\n       closing.mjs --finds FINDS --out DECISIONS");
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
