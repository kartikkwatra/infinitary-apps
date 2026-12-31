/**
 * The steps of GitHub's review around its two readers, with no model (docs/outside-intake.md,
 * "Reviewed on GitHub"): `second` makes the second reader's message from the first one's answer,
 * and `decide` turns both answers into decisions and keeps what was read.
 *
 *   node scripts/intake/review/gate.ts second --text <file> --review <file> --out <file>
 *   node scripts/intake/review/gate.ts decide --list <file> --material <folder> --answers <folder> --out <folder>
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Decision, decide, readReviewAnswer } from "./decide.ts";
import { type Facts, secondText } from "./material.ts";
import { keepRead, type Read } from "./queue.ts";

/** Whether a second reading can change anything: not of a review with no answer, nor of one that leaves the version to a person. */
export function needsSecond(answer: unknown): boolean {
  const review = readReviewAnswer(answer);
  return review !== null && review.handOver.length === 0 && review.verdict !== "hand-over";
}

type Listed = { trial?: boolean; picks: { index: number; number: number; key: string }[]; held: Decision[]; open: number[]; read: Read };

const json = (file: string): unknown => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

/** Whether the plan's limit stopped either reader, so the version was not tried. */
const wasLimited = (answers: string, index: number) =>
  ["reviewer", "confirmer"].some((role) => (json(join(answers, `usage-${role}-${index}.json`)) as { limited?: boolean } | null)?.limited === true);

/** Decides every pick of one run from its files, and says what the next list may leave out. */
export function decideRun({ list, material, answers, repo }: { list: Listed; material: string; answers: string; repo?: string }): { decisions: Decision[]; read: Read } {
  const decided = list.picks.map(({ index }) => {
    const facts = json(join(material, String(index), "facts.json")) as Facts;
    const review = json(join(answers, `review-${index}.json`));
    const second = json(join(answers, `second-${index}.json`));
    return decide({ facts, review, second, ...(repo ? { repo } : {}) });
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
    options: { text: { type: "string" }, review: { type: "string" }, out: { type: "string" }, list: { type: "string" }, material: { type: "string" }, answers: { type: "string" } },
  });
  const [step] = positionals;
  if (step === "second" && values.text && values.review && values.out) {
    const answer = json(values.review);
    const wanted = needsSecond(answer);
    if (wanted) writeFileSync(values.out, secondText(readFileSync(values.text, "utf8"), (answer as { review: unknown }).review));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `wanted=${wanted}\n`);
    console.log(wanted ? "The second reader checks this review." : "This review needs no second reading.");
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
  throw new Error("usage: gate.ts second --text <file> --review <file> --out <file> | gate.ts decide --list <file> --material <folder> --answers <folder> --out <folder>");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
