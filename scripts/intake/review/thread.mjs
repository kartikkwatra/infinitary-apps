/**
 * What was said on one outside pull request, as GitHub's review needs it (docs/outside-intake.md,
 * "Reviewed on GitHub"): the requests still open, how often its author was asked, what they wrote
 * since the last answer, and whether anyone else spoke. It decides from who wrote what and from the
 * marks of accounts that can write, never from what a comment says.
 */

import { readPass, readUpdates } from "../../intake-labels.mjs";
import { readMark } from "../../triage-mark.mjs";
import { isAutomation, isBotCrewReply, loginOf, opensAsCrew, readHandBack, readScriptMark, WORKFLOW_BOT } from "../outside.mjs";
import { ASKS } from "../turn-facts.mjs";

const ID = "[0-9]+\\.[0-9]+";
const LIST = `(?:${ID}(?:,${ID})*)?`;
const REVIEW_MARK = new RegExp(
  `^<!-- infinitary-review v1 sha=([0-9a-f]{40}) kind=(request|answer|pass|accept) asks=([0-9]+) settled=(${LIST}) stands=(${LIST}) -->$`,
);
/** The hidden lines that may follow the review's own: the triage mark and the pass. */
const MARKS_BELOW = 2;

/**
 * The hidden line of a review's comment: the version it read, how many numbered requests it makes,
 * and the ids of earlier requests it settles or answered with why they stand. A request's id is its
 * comment's own and its place in it.
 */
export const reviewMark = ({ sha, kind, asks = 0, settled = [], stands = [] }) =>
  `<!-- infinitary-review v1 sha=${sha} kind=${kind} asks=${asks} settled=${settled.join(",")} stands=${stands.join(",")} -->`;

/** What a comment's review line says, or null. It counts only alone on its line among the last ones, as a quote of one would not be. */
export function readReview(body) {
  const lines = String(body ?? "").trimEnd().split("\n").slice(-1 - MARKS_BELOW);
  for (const line of lines) {
    const [, sha, kind, asks, settled, stands] = REVIEW_MARK.exec(line) ?? [];
    if (sha) return { sha, kind, asks: Number(asks), settled: settled.split(",").filter(Boolean), stands: stands.split(",").filter(Boolean) };
  }
  return null;
}

/** The text of a review's numbered requests, in their order. */
function numbered(body, count) {
  const lines = String(body).split("\n");
  return Array.from({ length: count }, (_, at) => lines.find((line) => line.startsWith(`${at + 1}. `))?.slice(`${at + 1}. `.length) ?? "");
}

const time = (iso) => Date.parse(iso);
/** Whether words show a picture or a video, which no agent here sees. */
export const showsPicture = (text) => /!\[|<img|<video|user-attachments\/assets/i.test(String(text ?? ""));

/**
 * `pull` is GitHub's REST pull request, `comments`, `reviews` and `inline` its issue comments,
 * reviews and review comments, and `canWrite` the logins that can write to the project.
 *
 * `asked` counts the comments that asked for changes, the crew's and GitHub's, and not the script's
 * for missing basics. `open` holds each request nobody settled, with `stood` once an answer already
 * said why it stands, and `lastAsk` the newest comment that asked, null once a pass or another mark
 * settled everything asked. `lastRead` is the newest version a review of GitHub's, or a pass or
 * hand-back of the crew's, names, whose lines were read; the crew's requests name none, so after one
 * it can be older than what the crew read, which counts too few lines as read and never too many. `words` are the
 * author's comments since the last answer and `before` their earlier ones. `others` are the comments of
 * anyone but the author, the crew and automation since the last answer, a maintainer's plain words included.
 */
export function readThread({ pull, comments, reviews = [], inline = [], canWrite, crewmateLine }) {
  const author = loginOf(pull);
  const said = [
    ...comments.map((each) => ({ ...each, at: time(each.created_at), where: "comment" })),
    ...reviews.filter((each) => each.submitted_at && (each.body || each.state === "CHANGES_REQUESTED")).map((each) => ({ ...each, at: time(each.submitted_at), where: "review" })),
    ...inline.map((each) => ({ ...each, at: time(each.created_at), where: "inline" })),
  ].toSorted((a, b) => a.at - b.at || a.id - b.id);

  let open = [];
  let asked = 0;
  let lastAsk = null;
  let lastRead = null;
  let answeredAt = -Infinity;
  const others = [];
  const words = [];
  for (const each of said) {
    const login = loginOf(each);
    const body = String(each.body ?? "").replace(/\r\n/g, "\n");
    /** An edit after the last answer is new words, whenever the comment was first written. */
    const at = Math.max(each.at, time(each.updated_at ?? "") || 0);
    if (isAutomation(each)) {
      if (login !== WORKFLOW_BOT || !isBotCrewReply({ ...each, body }, crewmateLine) || readScriptMark(body)) continue;
      const review = readReview(body);
      if (review) {
        const stands = new Set(review.stands);
        const settled = new Set(review.settled);
        open = open.filter(({ id }) => !settled.has(id)).map((request) => (stands.has(request.id) ? { ...request, stood: true } : request));
        if (review.kind === "pass" || review.kind === "accept") [open, lastAsk] = [[], null];
        if (review.kind === "request") asked++;
        if (review.kind === "request" || review.kind === "answer") lastAsk = { at: each.at };
        lastRead = review.sha;
        open.push(...numbered(body, review.asks).map((text, at) => ({ id: `${each.id}.${at + 1}`, by: "github", at: each.at, url: each.html_url, text, stood: false })));
        answeredAt = each.at;
        continue;
      }
    }
    const crew = isAutomation(each) || (canWrite.has(login) && login !== author);
    if (crew) {
      const mark = readMark(body);
      if (mark && ASKS.has(mark)) {
        asked++;
        lastAsk = { at: each.at };
        open.push({ id: `${each.id}.1`, by: "crew", at: each.at, url: each.html_url, text: body.replace(crewmateLine, "").replace(/<!--[\s\S]*?-->/g, "").trim(), stood: false });
        answeredAt = each.at;
      } else if (mark || readPass(body)) {
        [open, lastAsk] = [[], null];
        // Without a pass nobody judges what was asked again, so a fault still there has to be found anew.
        lastRead = readPass(body) ?? readHandBack(body);
        answeredAt = each.at;
      } else if (opensAsCrew(body, crewmateLine)) answeredAt = each.at;
      else if (readUpdates(body).length === 0) others.push({ id: each.id, where: each.where, login, at });
      continue;
    }
    if (login === author && author !== "") words.push({ id: each.id, where: each.where, at, text: body, path: each.path ?? null, line: each.line ?? null });
    else others.push({ id: each.id, where: each.where, login, at });
  }
  // GitHub's times are whole seconds, so words in the answer's own second count as after it.
  const since = (each) => each.at >= answeredAt;
  return { author, open, asked, lastAsk, lastRead, words: words.filter(since), before: words.filter((each) => !since(each)), others: others.filter(since) };
}

/**
 * What one pull request was when it was read, as one line: the posting job writes only while GitHub
 * still says the same. Any push, edit, comment, review or answer since changes it, GitHub's own
 * review included: a pass carries no triage mark, so only its comment says that it was given.
 */
export function stateOf({ item, comments, reviews, inline }) {
  const people = (rows) => rows.filter((each) => !isAutomation(each));
  const newestOf = (rows) => people(rows).reduce((most, each) => Math.max(most, each.id), 0);
  const edited = people([...comments, ...inline]).reduce((most, each) => Math.max(most, time(each.updated_at ?? each.created_at)), 0);
  const reviewed = comments.reduce((most, each) => (loginOf(each) === WORKFLOW_BOT && readReview(each.body) ? Math.max(most, each.id) : most), 0);
  const { facts, head, labels } = item;
  const newest = (times) => times.reduce((most, at) => Math.max(most, at), 0);
  return [head, newest(facts.authorActs ?? []), newest((facts.marks ?? []).map((mark) => mark.at)), newestOf(comments), reviewed, newestOf(reviews), newestOf(inline), edited, labels.includes("accepted")].join(" ");
}
