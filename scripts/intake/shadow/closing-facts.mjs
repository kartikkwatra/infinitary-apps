/**
 * What the closers read of each issue, written with no model (docs/outside-intake.md, "Closed on
 * GitHub"): its digest, the commits on main since the version it reports with the files each
 * changed, the digests of every open issue, the older ones nearest to it in wording and the closed
 * ones it names that the crew closed as a repeat of one still open. Nothing here holds an issue's
 * own words. The files are lines a search answers whole, since Claude Code's search leaves a longer
 * one out.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readMark } from "../../triage-mark.mjs";
import { FILING_ACCOUNT, trustedCommentMark } from "../discord-mark.mjs";
import { readMethodTemplates } from "../draft-check.mjs";
import { isBotCrewReply, loginOf, mayWrite, WRITES } from "../outside.mjs";
import { INPUT_DIR } from "./agent.mjs";
import { newestDigests, readDigestFiles, readOpenIssues } from "./digest-store.mjs";
import { gitHubReader } from "./github.mjs";

/** Issues one closer reads at once, each with a search of its own through the code. */
export const ISSUES_PER_CLOSER = 4;
/** Letters of a commit id the closers copy; main holds a few thousand commits, so none is ambiguous. */
const COMMIT = 12;
/** Older issues each closer is handed: a right one came first of up to 1,274 in all five repeats of the sampled issues. */
const NEAREST = 5;
/** Closed issues looked up for one issue, so a digest that lists dozens cannot spend the token's calls. */
const LOOKED_UP = 5;
/** Letters a closer gets of the reply that closed a repeat; the crew's are far shorter. */
const REPLY = 1_500;
/** Under the 500 characters above which Claude Code's search leaves a line out. */
const LINE = 400;

const VERSION = /\b(\d+\.\d+\.\d+(?:-alpha\.\d+)?)\b/;
/** The desktop release tag a digest's version names, or null. A phone app has versions of its own. */
export const reportedTag = ({ platform, version }) => {
  const found = platform === "phone" ? null : VERSION.exec(version ?? "")?.[1];
  return found ? `v${found}` : null;
};

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const isoOf = (seconds) => new Date(seconds * 1000).toISOString();

/** Tells when a tag was cut, from the checkout `cwd`: its commit's own time, or null for a tag git does not hold. */
export const cutIn = (cwd) => (tag) => {
  try {
    return isoOf(Number(git(cwd, ["log", "-1", "--format=%ct", `refs/tags/${tag}`, "--"])));
  } catch {
    return null;
  }
};

/**
 * From when a commit can have fixed an issue: the cut of the version it reports, when that came before
 * the issue, so a report from an old version finds the fix that shipped since; else when it was
 * opened. A release is published hours after its cut, and it lacks what reached main in between.
 */
export function sinceOf({ digest, openedAt, cutOf }) {
  const tag = reportedTag(digest);
  const cut = tag && cutOf(tag);
  return cut && Date.parse(cut) < Date.parse(openedAt) ? cut : openedAt;
}

/**
 * The commits that reached `ref` since `since`, newest first: `{commit, at, subject, files}`. `at` is
 * when the branch took the commit, which for one that came with a merge is the merge's time: its own
 * can be days older than a release that lacks it.
 */
export function commitsSince({ cwd, since, ref = "HEAD" }) {
  const from = Math.floor(Date.parse(since) / 1000);
  const base = git(cwd, ["rev-list", "-1", "--first-parent", `--before=${isoOf(from - 1)}`, ref, "--"]).trim();
  const entries = git(cwd, ["log", "--no-renames", "--name-only", "-z", "--format=%x1e%H%x1f%P%x1f%ct%x1f%s%x1f", base ? `${base}..${ref}` : ref, "--"])
    .split("\x1e")
    .slice(1)
    .map((entry) => {
      const [commit, parents, made, subject, names] = entry.split("\x1f");
      return { commit, parents: parents.split(" "), made: Number(made), subject, files: names.split("\0").map((name) => name.trim()).filter(Boolean) };
    });
  const by = new Map(entries.map((entry) => [entry.commit, entry]));
  const branch = [];
  // Git lists the tip first, and a branch's own line runs through first parents.
  for (let entry = entries[0]; entry; entry = by.get(entry.parents[0])) branch.unshift(entry);
  for (const taken of branch)
    for (const waiting = [taken]; waiting.length; ) {
      const entry = waiting.pop();
      if (!entry || entry.landed) continue;
      entry.landed = taken.made;
      waiting.push(...entry.parents.map((parent) => by.get(parent)));
    }
  return entries
    .filter(({ landed }) => landed >= from)
    .sort((a, b) => b.landed - a.landed)
    .map(({ commit, landed, subject, files }) => ({ commit, at: isoOf(landed), subject, files }));
}

const oneLine = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const wrap = (value) => oneLine(value).match(new RegExp(`.{1,${LINE}}(?: |$)|\\S{${LINE}}`, "g"))?.map((line) => line.trim()) ?? [];

/** A digest as lines: what it says of the issue, never who wrote it. */
export function digestLines(digest) {
  const lines = [`#${digest.number} (${digest.reading})`];
  const say = (name, value) => {
    const [first, ...rest] = wrap(value);
    if (first) lines.push(`${name}: ${first}`, ...rest);
  };
  say("Problem", digest.problem);
  say("Version", [digest.version, digest.platform].filter(Boolean).join(", "));
  for (const step of digest.steps ?? []) say("Step", step);
  say("Seen", digest.seen);
  say("Expected", digest.expected);
  for (const error of digest.errors ?? []) say("Error", error);
  for (const measured of digest.measurements ?? []) say("Measured", measured.what);
  return lines;
}

/** How often each word stands in what a digest says of the issue, its endings cut so that wait and waiting meet. */
const wordsOf = ({ problem, steps, seen, expected, errors }) => {
  const words = new Map();
  for (const [word] of [problem, ...(steps ?? []), seen, expected, ...(errors ?? [])].join(" ").toLowerCase().matchAll(/[a-z][a-z-]{2,}/g)) {
    const stem = word.replace(/(ing|ed|es|s)$/, "");
    words.set(stem, (words.get(stem) ?? 0) + 1);
  }
  return words;
};

/**
 * The open issues older than each of `issues` whose digests share the most words with it, nearest
 * first; a word counts for more the fewer digests hold it. A closer that searched alone missed the
 * older issue when the two name the same fault in different words. Returns number to numbers.
 */
export function nearestOlder(issues, open) {
  const words = new Map([...open, ...issues].map((digest) => [digest.number, wordsOf(digest)]));
  const holding = new Map();
  for (const each of words.values()) for (const word of each.keys()) holding.set(word, (holding.get(word) ?? 0) + 1);
  const weights = new Map(
    [...words].map(([number, each]) => {
      const raw = [...each].map(([word, times]) => [word, (1 + Math.log(times)) * Math.log(1 + words.size / holding.get(word))]);
      const length = Math.hypot(...raw.map(([, weight]) => weight)) || 1;
      return [number, new Map(raw.map(([word, weight]) => [word, weight / length]))];
    }),
  );
  const alike = (a, b) => [...weights.get(a)].reduce((sum, [word, weight]) => sum + weight * (weights.get(b).get(word) ?? 0), 0);
  return new Map(
    issues.map(({ number }) => [
      number,
      open
        .filter((older) => older.number < number)
        .map((older) => ({ number: older.number, alike: alike(number, older.number) }))
        .filter((older) => older.alike > 0)
        .sort((a, b) => b.alike - a.alike || a.number - b.number)
        .slice(0, NEAREST)
        .map((older) => older.number),
    ]),
  );
}

const NAMED = /(?<![\w/&])#(\d+)\b/g;
const namedIn = (text) => [...new Set([...String(text ?? "").matchAll(NAMED)].map((match) => Number(match[1])))];

/**
 * What the project said when it closed an issue as a repeat, for a closer: a closed issue has no
 * digest, and this alone tells which fault it reported. A quoted line would be a stranger's words and
 * a handle a person's name, so both go.
 */
const ownWords = (body, crewmateLine) =>
  oneLine(
    body
      .replace(crewmateLine, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/^\s*>.*$/gm, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/@[\w-]+/g, "the reporter"),
  ).slice(0, REPLY);

/**
 * The closed issues each digest names that the crew closed as a repeat of one still open, as
 * `{closed, older, reply}` by the issue's number. Only a reply by someone who can write here, or GitHub's
 * own, counts, since anyone can write the mark; a reply that names two open issues does not say which.
 */
export async function closedRepeats(gh, issues, open) {
  const still = new Set(open);
  const { crewmateLine } = readMethodTemplates();
  const permissions = new Map();
  const canWrite = async (comment) => {
    const login = loginOf(comment);
    if (!mayWrite(comment)) return false;
    if (!permissions.has(login)) permissions.set(login, WRITES.has((await gh.read(`/{repo}/collaborators/${encodeURIComponent(login)}/permission`)).permission));
    return permissions.get(login);
  };
  const looked = new Map();
  const olderOf = async (closed) => {
    const comments = await gh.readAll(`/{repo}/issues/${closed}/comments?per_page=100`, { maxPages: 3 });
    for (const comment of comments.toReversed()) {
      // It carries over a person's words from Discord, so a mark in it is theirs, never the crew's.
      if (trustedCommentMark(comment, FILING_ACCOUNT)) continue;
      if (readMark(comment.body) !== "duplicate" || !(isBotCrewReply(comment, crewmateLine) || (await canWrite(comment)))) continue;
      const named = namedIn(comment.body).filter((number) => number < closed && still.has(number));
      return named.length === 1 ? { older: named[0], reply: ownWords(comment.body, crewmateLine) } : null;
    }
    return null;
  };
  const found = new Map();
  for (const digest of issues) {
    const { number, problem, steps, seen, expected } = digest;
    const closed = namedIn([problem, ...(steps ?? []), seen, expected].join(" ")).filter((each) => each !== number && !still.has(each)).slice(0, LOOKED_UP);
    const repeats = [];
    for (const each of closed) {
      // A number a stranger wrote may name nothing; that leaves the closer one fact less.
      if (!looked.has(each)) looked.set(each, await olderOf(each).catch(() => null));
      const repeat = looked.get(each);
      if (repeat && repeat.older < number) repeats.push({ closed: each, ...repeat });
    }
    if (repeats.length) found.set(number, repeats);
  }
  return found;
}

/** The digest fields a closer judges by; an author, a time or GitHub's labels say nothing of the code. */
const judged = ({ number, reading, problem, version, platform, steps, seen, expected, errors, measurements }, { since, nearest, closedRepeats: repeats }) => ({ number, since: since.slice(0, 10), nearest, closedRepeats: repeats, reading, problem, version, platform, steps, seen, expected, errors, measurements });

/**
 * Writes the closers' files into `dir` and returns what the decision needs of the same facts, of which
 * a closer sees only its own issues' part: each issue's `since`, nearest older issues and named closed
 * repeats, and the commits and older issues it was offered.
 * `issues` are `{digest, openedAt}` and `open` the open issues with a digest, `{digest, labels}`;
 * `repeats` is `closedRepeats`'s answer, and `cutOf` tells when a tag was cut.
 */
export function writeFacts({ dir, issues, open, cutOf, commits, repeats = new Map() }) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "older"), { recursive: true });
  const write = (name, lines) => writeFileSync(join(dir, name), lines.map((line) => `${line}\n`).join(""));
  write("commits.tsv", commits.map(({ commit, at, subject }) => `${commit.slice(0, COMMIT)}\t${at.slice(0, 10)}\t${oneLine(subject).slice(0, LINE)}`));
  write("files.tsv", commits.flatMap(({ commit, files }) => files.map((file) => `${file}\t${commit.slice(0, COMMIT)}`)));
  write("older.tsv", open.map(({ digest, labels }) => `#${digest.number}\t${labels.join(",")}\t${oneLine(digest.problem)}`.slice(0, LINE)));
  for (const { digest } of open) write(join("older", `${digest.number}.md`), digestLines(digest));
  const nearest = nearestOlder(issues.map(({ digest }) => digest), open.map(({ digest }) => digest));
  return {
    commits: commits.map(({ commit, at }) => ({ commit, at })),
    open: open.map(({ digest }) => digest.number),
    issues: issues.map(({ digest, openedAt }) => ({ number: digest.number, since: sinceOf({ digest, openedAt, cutOf }), nearest: nearest.get(digest.number), closedRepeats: repeats.get(digest.number) ?? [], digest })),
  };
}

/** What a closer's own digests file holds for one group, from the facts `writeFacts` returned. */
export const groupDigests = (facts, numbers) => ({ issues: facts.issues.filter((issue) => numbers.includes(issue.number)).map(({ digest, ...given }) => judged(digest, given)) });

async function main() {
  const { values } = parseArgs({ options: { issues: { type: "string" }, picked: { type: "string" }, digests: { type: "string", multiple: true, default: [] }, cwd: { type: "string" }, out: { type: "string" } } });
  if (Boolean(values.issues) === Boolean(values.picked) || !values.cwd || !values.out) {
    console.error("Usage: closing-facts.mjs (--issues 12,34 | --picked FILE) --digests FILE [--digests FILE ...] --cwd CHECKOUT --out FILE");
    process.exit(2);
  }
  const gh = gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const listed = await readOpenIssues(gh);
  const picked = values.picked ? readDigestFiles([values.picked]) : [];
  const digests = newestDigests([...readDigestFiles(values.digests), ...picked]);
  const wanted = new Set(values.picked ? picked.flatMap(({ items }) => items.map((item) => item.number)) : values.issues.split(",").filter(Boolean).map(Number));
  const known = listed.filter((issue) => digests.has(issue.number)).map((issue) => ({ ...issue, digest: digests.get(issue.number) }));
  const issues = known.filter((issue) => wanted.has(issue.number)).map(({ digest, createdAt }) => ({ digest, openedAt: createdAt }));
  const cutOf = cutIn(values.cwd);
  const since = issues.map((issue) => sinceOf({ ...issue, cutOf })).reduce((min, each) => (Date.parse(each) < Date.parse(min) ? each : min), new Date().toISOString());
  const repeats = await closedRepeats(gh, issues.map(({ digest }) => digest), listed.map(({ number }) => number));
  const facts = writeFacts({ dir: join(values.cwd, INPUT_DIR), issues, open: known, cutOf, repeats, commits: issues.length ? commitsSince({ cwd: values.cwd, since }) : [] });
  writeFileSync(values.out, `${JSON.stringify(facts)}\n`);
  console.log(`Facts for ${issues.length} of ${wanted.size} issues: ${facts.commits.length} commits since ${since.slice(0, 10)}, ${facts.open.length} of ${listed.length} open issues with a digest.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
