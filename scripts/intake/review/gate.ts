/**
 * The steps of GitHub's review around its readers, with no model (docs/outside-intake.md,
 * "Reviewed on GitHub"): `input` makes one reader's message from the change's text, what main's
 * checks said and the answers before it, and `decide` turns every answer into decisions and keeps
 * what was read.
 *
 *   node scripts/intake/review/gate.ts input --role reviewer|states|callers|rules|confirmer --index <n> --material <folder> --answers <folder> --out <file>
 *   node scripts/intake/review/gate.ts decide --list <file> --material <folder> --answers <folder> --out <folder>
 *     `answers` holds what the jobs before kept: checks-<n>.json, review-<n>.json, look-<role>-<n>.json, second-<n>.json and usage-<role>-<n>.json.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Checked } from "./checks.ts";
import { allFindings, type Decision, decide, readReviewAnswer } from "./decide.ts";
import { checksText, type Facts, secondText } from "./material.ts";
import { keepRead, type Read } from "./queue.ts";

/** The readers that each look for one kind of fault, by their roles in scripts/intake/shadow/agent.mjs. */
export const LOOKS = ["states", "callers", "rules"] as const;

/** Whether another reading can change anything: not of a review with no answer, nor of one that leaves the version to a person. */
export function needsMore(answer: unknown): boolean {
  const review = readReviewAnswer(answer);
  return review !== null && review.handOver.length === 0 && review.verdict !== "hand-over";
}

type Listed = { trial?: boolean; picks: { index: number; number: number; key: string }[]; held: Decision[]; open: number[]; read: Read };

const json = (file: string): unknown => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

const looksOf = (answers: string, index: number) => LOOKS.map((role) => json(join(answers, `look-${role}-${index}.json`)));

/** One reader's message, or null when its reading could change nothing: its version was left to a person, or an answer it builds on never came. */
export function inputFor(role: string, { index, material, answers }: { index: number; material: string; answers: string }): string | null {
  const checked = json(join(answers, `checks-${index}.json`)) as Checked | null;
  if (!checked) return null;
  const text = `${readFileSync(join(material, String(index), "text.txt"), "utf8")}\n\n${checksText(checked)}`;
  if (role === "reviewer") return text;
  const review = json(join(answers, `review-${index}.json`));
  if (!needsMore(review)) return null;
  if (role !== "confirmer") return text;
  const findings = allFindings(review, looksOf(answers, index));
  return findings && secondText(text, { ...(review as { review: object }).review, findings: findings.map((finding, at) => ({ index: at, ...finding })) });
}

/** Whether the plan's limit stopped any reader, so the version was not tried. */
const wasLimited = (answers: string, index: number) =>
  ["reviewer", ...LOOKS, "confirmer"].some((role) => (json(join(answers, `usage-${role}-${index}.json`)) as { limited?: boolean } | null)?.limited === true);

/** Decides every pick of one run from its files, and says what the next list may leave out. */
export function decideRun({ list, material, answers, repo }: { list: Listed; material: string; answers: string; repo?: string }): { decisions: Decision[]; read: Read } {
  const decided = list.picks.map(({ index }) => {
    const facts = json(join(material, String(index), "facts.json")) as Facts;
    const review = json(join(answers, `review-${index}.json`));
    const second = json(join(answers, `second-${index}.json`));
    const checks = json(join(answers, `checks-${index}.json`)) as Checked | null;
    return decide({ facts, checks, review, looks: looksOf(answers, index), second, ...(repo ? { repo } : {}) });
  });
  const decisions = [...decided, ...list.held];
  const finished = new Set(decisions.filter((each) => each.outcome !== "unfinished").map((each) => each.number));
  const started = [...list.picks.filter(({ index, number }) => finished.has(number) || !wasLimited(answers, index)), ...list.held];
  return { decisions, read: keepRead(list.read, { started, finished, open: new Set(list.open) }) };
}

/** One line a decision, for the run's page; it quotes nothing a stranger or a model wrote. */
export const summaryOf = (decisions: readonly Decision[]) =>
  decisions.map((each) => `- #${each.number}, version ${each.head.slice(0, 7)}: ${each.outcome}${each.firstYes ? ", with the first yes" : ""}${each.kept.length ? `, ${each.kept.length} findings` : ""}`).join("\n");

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { role: { type: "string" }, index: { type: "string" }, out: { type: "string" }, list: { type: "string" }, material: { type: "string" }, answers: { type: "string" } },
  });
  const [step] = positionals;
  if (step === "input" && values.role && values.index && values.material && values.answers && values.out) {
    const input = inputFor(values.role, { index: Number(values.index), material: values.material, answers: values.answers });
    if (input !== null) writeFileSync(values.out, input);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `wanted=${input !== null}\n`);
    console.log(input === null ? "This version needs no reading here." : `The ${values.role} reads this version.`);
    return;
  }
  if (step === "decide" && values.list && values.material && values.answers && values.out) {
    const list = json(values.list) as Listed;
    const { decisions, read } = decideRun({ list, material: values.material, answers: values.answers, ...(process.env.GITHUB_REPOSITORY ? { repo: process.env.GITHUB_REPOSITORY } : {}) });
    mkdirSync(values.out, { recursive: true });
    writeFileSync(join(values.out, "decisions.json"), `${JSON.stringify({ decisions }, null, 2)}\n`);
    // A trial answers versions people already answered: nothing it says is sent, or counts as read.
    if (!list.trial) writeFileSync(join(values.out, "read.json"), JSON.stringify(read));
    const posts = !list.trial && decisions.some((each) => !["crew", "unfinished"].includes(each.outcome));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `posts=${posts}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryOf(decisions)}\n`);
    console.log(summaryOf(decisions));
    return;
  }
  throw new Error("usage: gate.ts input --role <role> --index <n> --material <folder> --answers <folder> --out <file> | gate.ts decide --list <file> --material <folder> --answers <folder> --out <folder>");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
