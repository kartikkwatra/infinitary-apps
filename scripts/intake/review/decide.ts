/**
 * What GitHub's review says of one version, decided with no model from the reviewer's answer and the
 * second reader's (docs/outside-intake.md, "Reviewed on GitHub"). Only a finding both agree on that
 * names a line of the change is kept, and anything unfinished, doubted or left to a person is the
 * crew's: a missing or odd answer can hold a version back, never pass one.
 */

import { passMark } from "../../intake-labels.mjs";
import { DEFAULT_REPO, checkDraft, readMethodTemplates } from "../draft-check.mjs";
import { hashOf } from "../shadow/gate.mjs";
import { tokenShapes } from "../shadow/token-shape.mjs";
import { holds } from "./change.ts";
import type { Facts } from "./material.ts";
import { reviewMark } from "./thread.mjs";

/** The most comments that ask one pull request's author for changes, the crew's and GitHub's together. */
export const MOST_REQUESTS = 2;
const MOST_FINDINGS = 12;
const MOST_WORDS = 1_200;

export type Finding = { file: string; line: number; severity: "serious" | "ordinary"; title: string; problem: string; change: string };
type HandOver = { reason: string; why: string };
export type Review = {
  readAll: boolean;
  criteria: {
    strategy: "fits" | "against" | "cannot-tell";
    problem: "confirmed" | "cannot-tell";
    duplicate: number | null;
    need: { kind: "issue" | "bug" | "no"; issue: number | null; where: string; why: string };
  };
  requests: { id: string; verdict: "met" | "withdrawn" | "open"; why: string }[];
  reply: { kind: "disputes" | "asks" | "later" | "thanks" | "other"; answer: string | null } | null;
  findings: Finding[];
  handOver: HandOver[];
  verdict: "pass" | "changes" | "hand-over";
};
export type Second = {
  readAll: boolean;
  findings: { index: number; verdict: "holds" | "fails" | "cannot-tell"; serious: boolean }[];
  requests: { id: string; agrees: boolean }[];
  need: { agrees: boolean };
  criteria: { agrees: boolean };
  reply: { agrees: boolean } | null;
  missed: { file: string; line: number; problem: string }[];
  handOver: HandOver[];
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isOneOf = (value: unknown, ...words: string[]) => isText(value) && words.includes(value);
const isList = (value: unknown, each: (one: Record<string, unknown>) => boolean) => Array.isArray(value) && value.every((one) => isRecord(one) && each(one));
const isHandOver = (one: Record<string, unknown>) => isText(one.reason) && isText(one.why);

/** The reviewer's answer when every part has the shape its prompt names, else null: a part that is missing is never read as nothing found. */
export function readReviewAnswer(answer: unknown): Review | null {
  const review = isRecord(answer) ? answer.review : null;
  if (!isRecord(review) || !isRecord(review.criteria) || !isRecord(review.criteria.need)) return null;
  const { criteria } = review;
  const need = criteria.need as Record<string, unknown>;
  const ok =
    typeof review.readAll === "boolean" &&
    isOneOf(criteria.strategy, "fits", "against", "cannot-tell") &&
    isOneOf(criteria.problem, "confirmed", "cannot-tell") &&
    (criteria.duplicate === null || Number.isInteger(criteria.duplicate)) &&
    isOneOf(need.kind, "issue", "bug", "no") &&
    isList(review.requests, (one) => isText(one.id) && isOneOf(one.verdict, "met", "withdrawn", "open") && isText(one.why)) &&
    (review.reply === null || (isRecord(review.reply) && isOneOf(review.reply.kind, "disputes", "asks", "later", "thanks", "other") && (review.reply.answer === null || isText(review.reply.answer)))) &&
    isList(review.findings, (one) => isText(one.file) && Number.isInteger(one.line) && isOneOf(one.severity, "serious", "ordinary") && isText(one.title) && isText(one.problem) && isText(one.change)) &&
    isList(review.handOver, isHandOver) &&
    isOneOf(review.verdict, "pass", "changes", "hand-over");
  return ok ? (review as unknown as Review) : null;
}

/** The second reader's answer, held to its shape the same way. */
export function readSecondAnswer(answer: unknown): Second | null {
  const second = isRecord(answer) ? answer.second : null;
  if (!isRecord(second)) return null;
  const agrees = (value: unknown) => isRecord(value) && typeof value.agrees === "boolean";
  const ok =
    typeof second.readAll === "boolean" &&
    isList(second.findings, (one) => Number.isInteger(one.index) && isOneOf(one.verdict, "holds", "fails", "cannot-tell") && typeof one.serious === "boolean") &&
    isList(second.requests, (one) => isText(one.id) && typeof one.agrees === "boolean") &&
    agrees(second.need) &&
    agrees(second.criteria) &&
    (second.reply === null || agrees(second.reply)) &&
    isList(second.missed, (one) => isText(one.file) && isText(one.problem)) &&
    isList(second.handOver, isHandOver);
  return ok ? (second as unknown as Second) : null;
}

/** `request`, `pass`, `accept` and `answer` are one comment each, `wait` a label with none, `crew` nothing at all, `unfinished` one more try. */
export type Outcome = "request" | "pass" | "accept" | "answer" | "wait" | "crew" | "unfinished";
export type Decision = {
  number: number;
  head: string;
  key: string;
  state: string;
  kind: Facts["kind"];
  outcome: Outcome;
  /** Why the crew gets it, or what it still has to do after an `accept`. */
  why: string[];
  /** Whether this is also the project's first yes, which adds `accepted`. */
  firstYes: boolean;
  /** What a reply that needs no answer is marked on. */
  words: Facts["words"];
  body?: string;
  /** The hash of `body`, which the posting job checks. */
  passed?: string;
  /** Findings kept, and those dropped with why, for whoever reads the artifact. */
  kept: Finding[];
  dropped: { file: string; line: number; title: string; why: string }[];
};

/** A model's words on one line; never cut, since half a sentence can say the opposite. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const counted = (count: number, one: string, many = `${one}s`) => `${["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][count] ?? count} ${count === 1 ? one : many}`;

type Said = {
  facts: Facts;
  kind: "request" | "pass" | "accept" | "answer";
  findings: Finding[];
  still: { id: string; why: string; url?: string }[];
  withdrawn: { id: string; why: string; url?: string }[];
  settled: string[];
  stands: string[];
  answer: string | null;
  yes: string | null;
};

const linked = ({ url }: { url?: string }) => (url ? `[An earlier request](${url})` : "An earlier request");
const mark = (disposition: string) => `<!-- infinitary-triage v1 disposition=${disposition} -->`;

/** The comment, without its hidden review line, and the triage mark it ends with, if any. */
function words({ facts, kind, findings, still, withdrawn, answer, yes }: Said, crewmateLine: string): { text: string; disposition: string | null } {
  const version = `\`${facts.head.slice(0, 7)}\``;
  const total = findings.length + still.length;
  const paragraphs = [crewmateLine];
  if (yes) paragraphs.push(`Thank you for this pull request. ${yes}`);
  if (kind === "request") {
    paragraphs.push(`A review read version ${version} before its checks run, and asks for ${counted(total, "change")}.`);
    if (findings.length > 0) paragraphs.push(findings.map((each, at) => `${at + 1}. **${oneLine(each.title)}** (\`${each.file}:${each.line}\`): ${oneLine(each.problem)} ${oneLine(each.change)}`).join("\n"));
  }
  if (answer) paragraphs.push(oneLine(answer));
  if (still.length > 0) paragraphs.push(still.map((each) => `- ${linked(each)} is still open: ${oneLine(each.why)}`).join("\n"));
  if (withdrawn.length > 0) paragraphs.push(withdrawn.map((each) => `- ${linked(each)} is withdrawn: ${oneLine(each.why)}`).join("\n"));
  if (kind === "request" || kind === "answer") paragraphs.push("Please push a new version, or reply here if a request is wrong or unclear. The review reads either.");
  if (kind === "accept") paragraphs.push("A maintainer's review reads its code next, so nothing waits on you.");
  // The page's own words for a pass ("The review").
  if (kind === "pass") paragraphs.push(`A review of version ${version} found nothing to change before its checks run. GitHub starts them by itself once it has room, so nothing waits on you.`);
  return { text: paragraphs.join("\n\n"), disposition: kind === "request" || kind === "answer" ? "changes-requested" : yes ? "accepted" : null };
}

function render(said: Said, repo: string): { body: string } | { problems: string[] } {
  const { crewmateLine } = readMethodTemplates();
  const { text, disposition } = words(said, crewmateLine);
  const draft = disposition ? `${text}\n\n${mark(disposition)}` : text;
  const { ok, problems } = checkDraft({ draft, author: said.facts.author, itemKind: "pull", noMark: disposition === null, repo });
  const shapes = tokenShapes(text);
  if (!ok || shapes.length > 0) return { problems: [...problems.map((each) => each.message), ...shapes.map((name) => `it holds a ${name} token shape`)] };
  const hidden = reviewMark({ sha: said.facts.head, kind: said.kind, asks: said.findings.length, settled: said.settled, stands: said.stands });
  return { body: [text, "", hidden, ...(disposition ? [mark(disposition)] : []), ...(said.kind === "pass" ? [passMark(said.facts.head)] : [])].join("\n") };
}

/** Decides one reading. `review` and `second` are the agents' answers as parsed JSON, or null for one that never came. */
export function decide({ facts, review: reviewed, second: checked, repo = DEFAULT_REPO }: { facts: Facts; review: unknown; second: unknown; repo?: string }): Decision {
  const kept: Finding[] = [];
  const dropped: Decision["dropped"] = [];
  const ends = (outcome: Outcome, why: string[], more: Partial<Decision> = {}): Decision => ({
    number: facts.number,
    head: facts.head,
    key: facts.key,
    state: facts.state,
    kind: facts.kind,
    outcome,
    why,
    firstYes: false,
    words: facts.words,
    kept,
    dropped,
    ...more,
  });
  const review = readReviewAnswer(reviewed);
  if (!review) return ends("unfinished", ["the reviewer gave no whole answer"]);
  // The second reader is not asked about a version the reviewer already leaves to a person.
  const handed = review.handOver.map(({ reason, why }) => `${reason}: ${why}`);
  if (handed.length > 0 || review.verdict === "hand-over") return ends("crew", handed.length > 0 ? handed : ["the reviewer leaves it to a person"]);
  const second = readSecondAnswer(checked);
  if (!second) return ends("unfinished", ["the second reader gave no whole answer"]);
  if (second.handOver.length > 0) return ends("crew", second.handOver.map(({ reason, why }) => `${reason}: ${why}`));
  if (!review.readAll || !second.readAll) return ends("crew", ["a reader did not read the whole change"]);

  // Findings.
  const doubts: string[] = [];
  for (const [at, finding] of review.findings.entries()) {
    const drop = (why: string) => void dropped.push({ file: finding.file, line: finding.line, title: finding.title, why });
    const verdicts = second.findings.filter(({ index }) => index === at);
    const [verdict] = verdicts;
    if (verdicts.length !== 1 || !verdict) return ends("unfinished", ["the second reader left a finding out"]);
    if (verdict.verdict === "fails") {
      drop("the second reader found it does not hold");
      // Words planted in a change may fool one reader, so a serious fault takes both to clear it.
      if (finding.severity === "serious") doubts.push(`the second reader rejects a fault the review calls serious, at ${finding.file}:${finding.line}`);
    } else if (verdict.verdict === "cannot-tell") {
      drop("the second reader could not tell");
      doubts.push(`the readers differ on ${finding.file}:${finding.line}`);
    } else if (!holds(facts.lines, finding.file, finding.line)) {
      drop("it names no line of the change");
      doubts.push(`a finding both hold names no line of the change: ${finding.title}`);
    } else {
      const serious = finding.severity === "serious" && verdict.serious;
      // With no version known to have been read, no line counts as read: a doubt here must never pass a fault.
      const read = facts.fresh !== null && !holds(facts.fresh, finding.file, finding.line);
      if (read && !serious) {
        drop("it is new, about a line already read, and not serious to both readers");
        if (finding.severity === "serious" || verdict.serious) doubts.push(`the readers differ on whether a fault is serious, at ${finding.file}:${finding.line}`);
      } else kept.push({ ...finding, severity: serious ? "serious" : "ordinary" });
    }
  }
  if (doubts.length > 0) return ends("crew", doubts);
  if (second.missed.length > 0) return ends("crew", second.missed.map((each) => `the second reader found what the review left out, at ${each.file}:${each.line}: ${each.problem}`));
  if (review.verdict === "changes" && review.findings.length === 0 && !review.requests.some((each) => each.verdict === "open")) return ends("crew", ["the reviewer asks for changes and names none"]);
  if (kept.length > MOST_FINDINGS) return ends("crew", [`it has ${kept.length} findings, more than one comment asks for`]);

  // Earlier requests.
  const byId = new Map(facts.open.map((request) => [request.id, request]));
  const judged = new Map(review.requests.map((each) => [each.id, each]));
  const agreed = new Map(second.requests.map((each) => [each.id, each.agrees]));
  if (review.requests.length !== byId.size || judged.size !== byId.size || [...byId.keys()].some((id) => !judged.has(id) || !agreed.has(id)))
    return ends("unfinished", ["an earlier request has no verdict"]);
  if ([...byId.keys()].some((id) => agreed.get(id) !== true)) return ends("crew", ["the readers differ on an earlier request"]);
  const verdictOf = (verdict: string) => [...judged.values()].filter((each) => each.verdict === verdict).map((each) => ({ ...each, url: byId.get(each.id)?.url }));
  const [still, withdrawn] = [verdictOf("open"), verdictOf("withdrawn")];
  const settled = [...judged.values()].filter((each) => each.verdict !== "open").map((each) => each.id);
  if (still.some(({ id }) => byId.get(id)?.stood)) return ends("crew", ["its author disagrees with one request a second time"]);

  // The need.
  const { criteria } = review;
  let yes: string | null = null;
  if (!facts.accepted) {
    const { need } = criteria;
    const fits = second.need.agrees && second.criteria.agrees && criteria.strategy === "fits" && criteria.problem === "confirmed" && criteria.duplicate === null;
    if (fits && need.kind === "issue" && need.issue !== null && facts.agreedIssues.includes(need.issue))
      yes = `It is accepted: it does what [#${need.issue}](https://github.com/${repo}/issues/${need.issue}) asks, which the project already agreed to.`;
    else if (fits && need.kind === "bug" && need.where) yes = "It is accepted: it fixes a bug that is on `main` today.";
    if (yes === null) return ends("crew", ["the need is not one the project already agreed to, or a reader could not confirm it"]);
  } else if (criteria.strategy === "against" || criteria.duplicate !== null || !second.criteria.agrees) return ends("crew", ["a reader doubts the project still wants it"]);

  // What is said.
  const reply = facts.kind === "reply" ? review.reply : null;
  if (facts.kind === "reply" && !reply) return ends("unfinished", ["the reviewer did not read the reply"]);
  if (reply && second.reply?.agrees !== true) return ends("crew", ["the readers differ on the author's reply"]);
  const send = (said: Omit<Said, "facts" | "still" | "withdrawn" | "settled" | "yes">, why: string[] = []) => {
    const rendered = render({ facts, still, withdrawn, settled, yes, ...said }, repo);
    if ("problems" in rendered) return ends("crew", rendered.problems.map((problem) => `its comment cannot be sent: ${problem}`));
    return ends(said.kind, why, { body: rendered.body, passed: hashOf(rendered.body), firstYes: yes !== null });
  };
  const answer = reply && ["disputes", "asks"].includes(reply.kind) ? reply.answer : null;
  if (answer !== null && answer.length > MOST_WORDS) return ends("crew", ["the answer to its author is too long to send"]);

  if (kept.length > 0 || still.length > 0) {
    const stands = reply?.kind === "disputes" ? still.map((each) => each.id) : [];
    if (reply && kept.length === 0) {
      if ((reply.kind === "later" || reply.kind === "thanks") && settled.length === 0) return ends("wait", []);
      if (!answer) return ends("crew", ["its author's reply has no answer"]);
      return send({ kind: "answer", findings: [], stands, answer });
    }
    if (facts.asked >= MOST_REQUESTS) return ends("crew", ["it would be the third request on this pull request"]);
    return send({ kind: "request", findings: kept, stands, answer });
  }
  if (facts.inGitHub.length > 0) {
    const why = [`nothing to change, and it changes ${facts.inGitHub.join(", ")}, whose checks a maintainer starts`];
    return yes ? send({ kind: "accept", findings: [], stands: [], answer }, why) : ends("crew", why);
  }
  return send({ kind: "pass", findings: [], stands: [], answer });
}
