/**
 * Scores GitHub's look for fixed and repeated issues on labeled ones (docs/outside-intake.md, "Closed
 * on GitHub"): the workflow's own scripts write the facts, run both closers in a copy of the project
 * at the set's commit and settle their answers, and each decision is held against its label.
 *
 * Usage: node scripts/evals/intake-closing.ts --set DIR --out DIR [--claude PATH]
 * DIR holds `set.json` (`Labeled`), and `digests.json` and `releases.json` as the workflow stores
 * them. Digests come from strangers' reports, so a set stays out of this repository.
 * The token comes from CLAUDE_CODE_OAUTH_TOKEN; nothing here prints it or a closer's raw output.
 * Writes OUT/{facts,closers,finds,decisions,score}.json and each closer's usage. It exits 1 when an
 * issue went unread, since a score over part of a set says nothing of the rest.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Closing, closingRelease, decideClosing, type Find, holdChains, settleFind } from "../intake/shadow/closing.mjs";
import { type ClosedRepeat, commitsSince, cutIn, sinceOf, writeFacts } from "../intake/shadow/closing-facts.mjs";
import { newestDigests, type OpenIssue } from "../intake/shadow/digest-store.mjs";
import type { Meta } from "../intake/shadow/gate.mjs";
import type { Store } from "../intake/public-release.mjs";

/** One labeled issue: what a right decision does with it, and for a repeat, which older issue it names. */
export type Label = { number: number; expect: "fixed" | "repeated" | "open"; older?: number };
/** `ref` is the commit the labels hold at, `open` every issue open then, and `closedRepeats` what the workflow reads from GitHub, by issue number. */
export type Labeled = { ref: string; repository: string; store: Store | null; open: OpenIssue[]; issues: Label[]; closedRepeats?: Record<string, ClosedRepeat[]> };

export type Score = { issues: number; closed: number; right: number; wrong: number[]; missed: number[]; precision: number | null; recall: number | null; f1: number | null; accuracy: number };

/** A close is right only for the labeled reason, and for a repeat only with the labeled older issue. */
export function scoreClosing(labels: readonly Label[], decisions: readonly (Pick<Closing, "number" | "close" | "older"> & { found: Find["found"] })[]): Score {
  const by = new Map(decisions.map((decision) => [decision.number, decision]));
  const closed = labels.filter(({ number }) => by.get(number)?.close);
  const right = closed.filter(({ number, expect, older }) => by.get(number)!.found === expect && (expect !== "repeated" || by.get(number)!.older === older));
  const due = labels.filter(({ expect }) => expect !== "open");
  const leftRight = labels.filter(({ number, expect }) => expect === "open" && !by.get(number)?.close);
  const precision = closed.length ? right.length / closed.length : null;
  const recall = due.length ? right.length / due.length : null;
  return {
    issues: labels.length,
    closed: closed.length,
    right: right.length,
    wrong: closed.filter((label) => !right.includes(label)).map(({ number }) => number),
    missed: due.filter((label) => !right.includes(label)).map(({ number }) => number),
    precision,
    recall,
    f1: precision === null || recall === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall),
    accuracy: (right.length + leftRight.length) / labels.length,
  };
}

const ROOT = resolve(import.meta.dirname, "../..");
/** An ignored folder of this working copy, for the reasons intake-shadow-replay.ts gives. */
const SCRATCH = join(ROOT, "lab");

async function main() {
  const { values } = parseArgs({ options: { set: { type: "string" }, out: { type: "string" }, claude: { type: "string", default: "claude" } } });
  if (!values.set || !values.out) {
    console.error("Usage: intake-closing.ts --set DIR --out DIR [--claude PATH]");
    process.exit(2);
  }
  const out = resolve(values.out);
  const read = (name: string) => JSON.parse(readFileSync(join(values.set!, name), "utf8"));
  const write = (name: string, value: unknown) => writeFileSync(join(out, name), `${JSON.stringify(value, null, 2)}\n`);
  const { ref, repository, store, open, issues, closedRepeats = {} }: Labeled = read("set.json");
  const releases = read("releases.json");
  const digests = newestDigests([read("digests.json")]);
  const without = issues.filter(({ number }) => !digests.has(number)).map(({ number }) => number);
  if (without.length) throw new Error(`No digest for ${without.join(", ")}`);
  const openedAt = new Map(open.map((issue) => [issue.number, issue.createdAt]));
  mkdirSync(out, { recursive: true });
  mkdirSync(SCRATCH, { recursive: true });
  const scratch = mkdtempSync(join(SCRATCH, "intake-closing-"));
  try {
    const checkout = join(scratch, "checkout");
    mkdirSync(checkout);
    execFileSync("sh", ["-c", `git -C "${ROOT}" archive "${ref}" | tar -x -C "${checkout}"`]);
    const asked = issues.map(({ number }) => ({ digest: digests.get(number), openedAt: openedAt.get(number)! }));
    const cutOf = cutIn(ROOT);
    const since = asked.map((issue) => sinceOf({ ...issue, cutOf })).reduce((min, each) => (Date.parse(each) < Date.parse(min) ? each : min));
    const known = open.filter(({ number }) => digests.has(number)).map((issue) => ({ digest: digests.get(issue.number), labels: issue.labels }));
    const facts = writeFacts({ dir: join(checkout, ".intake-shadow"), issues: asked, open: known, cutOf, commits: commitsSince({ cwd: ROOT, since, ref }), repeats: new Map(Object.entries(closedRepeats).map(([number, repeats]) => [Number(number), repeats])) });
    write("facts.json", facts);
    const run = spawnSync(
      process.execPath,
      [join(ROOT, "scripts/intake/shadow/close-read.mjs"), "--facts", join(out, "facts.json"), "--cwd", checkout, "--home", join(scratch, "home"), "--claude", values.claude, "--out", join(out, "closers.json"), "--usage", join(out, "usage-closer")],
      // agent.mjs starts no agent in a GitHub job whose attempt the intake's list did not count.
      { env: { ...process.env, GITHUB_RUN_ATTEMPT: "" }, encoding: "utf8" },
    );
    if (run.status !== 0) console.error(`${run.stdout}${run.stderr}`.trim());
    const { answers } = JSON.parse(readFileSync(join(out, "closers.json"), "utf8"));
    const releaseOf = (commits: string[]) => closingRelease({ commits, releases, store, repository, cwd: ROOT });
    const finds = facts.issues.map((issue) => settleFind({ issue, answers, facts, releaseOf }));
    write("finds.json", finds);
    // GitHub's own facts are the workflow's to read; here each issue is one the crew welcomed, with no later word.
    const meta = (number: number): Meta => {
      const at = digests.get(number).actAt;
      return { kind: "issue", state: openedAt.has(number) ? "open" : "closed", author: "reporter", labels: ["pr-welcome"], createdAt: at, comments: [{ bot: true, canWrite: false, crewReply: true, createdAt: new Date(Date.parse(at) + 1).toISOString() }], openPulls: [] };
    };
    const decisions = holdChains(finds.map((find) => decideClosing({ find, digest: digests.get(find.number), meta: meta(find.number), older: find.older && digests.has(find.older) ? meta(find.older) : null }))).map((decision, i) => ({ ...decision, found: finds[i]!.found }));
    write("decisions.json", decisions);
    const score = scoreClosing(issues, decisions);
    const usages = readdirSync(out).filter((name) => name.startsWith("usage-closer-")).map((name) => JSON.parse(readFileSync(join(out, name), "utf8")));
    const tokens = usages.reduce((sum, { tokens: t }) => sum + (t ? t.input + t.cacheRead + t.cacheWrite : 0), 0);
    const denials = usages.reduce((sum, usage) => sum + (usage.denials?.count ?? 0), 0);
    const unread = finds.filter((find) => !find.read).map((find) => find.number);
    write("score.json", { ...score, unread, closers: usages.length, inputTokens: tokens, refusedCalls: denials });
    const share = (value: number | null) => (value === null ? "none" : value.toFixed(3));
    console.log(`Closed ${score.closed} of ${score.issues}, ${score.right} rightly: precision ${share(score.precision)}, recall ${share(score.recall)}, F1 ${share(score.f1)}, accuracy ${share(score.accuracy)}.`);
    console.log(`Closed wrongly: ${score.wrong.join(", ") || "none"}. Missed: ${score.missed.join(", ") || "none"}. ${usages.length} closers read ${tokens} input tokens.`);
    if (unread.length) throw new Error(`Not read to the end: ${unread.join(", ")}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
