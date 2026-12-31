/**
 * The waiting-on-author timer (docs/public-ci.md, "Intake"). Once a day it
 * reads every open issue and pull request labeled "waiting on author", and
 * every open draft:
 *
 * - REMIND_DAYS after it started waiting, it leaves one reminder;
 * - CLOSE_DAYS - REMIND_DAYS after that reminder, it closes the item with a
 *   note saying how to pick it up again;
 * - a pull request that passed its review and lacks only main it gives back to
 *   the maintainers instead of either.
 *
 * An item starts waiting at the latest of the label's newest addition, the newest
 * request, and its author's newest comment, reopening, push or change of draft, so anything the
 * author does starts the count again; a draft, when its author last did anything on it.
 * Just before it writes it asks whose turn the item is from what happened on it
 * (scripts/intake/whose-turn.mjs), so a label left on by a failed or late run
 * never reminds or closes an item that waits on the maintainers.
 *
 * An issue the crew filed from Discord waits on a person with no account here,
 * so its reminder names nobody and only a comment that carries their words
 * over starts the count again (scripts/intake/discord-mark.mjs).
 *
 * The workflow that runs it (waiting-on-author.yml) checks out only this
 * project's own copy of this file and the scripts it reads.
 */

import { ACCEPTED, CLOSED_BY_TIMER, WAITING } from "./intake-labels.mjs";
import { discordAuthor, relayedFor } from "./intake/discord-mark.mjs";
import { handBackMark } from "./intake/outside.mjs";
import { turnReader } from "./intake/turn-facts.mjs";
import { IDLE_DAYS, WHY, whoseTurn } from "./intake/whose-turn.mjs";
import { applyDisposition } from "./triage-mark.mjs";

/** A draft waits on its author from the day it is due its reminder. */
export const REMIND_DAYS = IDLE_DAYS;
export const CLOSE_DAYS = 28;
const DAY = 24 * 60 * 60 * 1000;
const REMINDER_MARK = "<!-- waiting-on-author reminder -->";
const CLOSE_MARK = "<!-- waiting-on-author close -->";
const BOT = "github-actions[bot]";

const kind = (item) => (item.pull_request ? "pull request" : "issue");

/** Where the request is, for the reminder's words; `url` is the comment or check that asks, where one does. */
const requestAt = (url) => (/^https:\/\/[^\s()<>]+$/.test(url ?? "") ? `[this request](${url})` : "the newest reply above");

/** `turn` is what `whoseTurn` says of the item now. */
export function reminderComment(item, turn = {}) {
  const left = CLOSE_DAYS - REMIND_DAYS;
  if (discordAuthor(item))
    return [
      REMINDER_MARK,
      `This issue is waiting on the person who wrote the Discord post it came from: ${requestAt(turn.url)} says what it needs. If nothing changes in the next ${left} days, it closes on its own. An answer in the Discord thread is carried over here, starts that count again, and puts it back in line for a maintainer.`,
    ].join("\n");
  if (turn.why === WHY.draft)
    return [
      REMINDER_MARK,
      `@${item.user.login}, this pull request has been a draft with no news from you for ${REMIND_DAYS} days. Mark it ready for review once it is, or reply here if you are still working on it. If nothing changes in the next ${left} days, it closes on its own. Anything you do on it starts that count again.`,
    ].join("\n");
  return [
    REMINDER_MARK,
    `@${item.user.login}, this ${kind(item)} is waiting on you: ${requestAt(turn.url)} says what it needs. If nothing changes in the next ${left} days, it closes on its own. Any reply from you starts that count again, and puts it back in line for a maintainer${item.pull_request ? " unless a failed check on it still needs a change" : ""}.`,
  ].join("\n");
}

export function closeComment(item) {
  if (discordAuthor(item))
    return [
      CLOSE_MARK,
      `This issue closes because it waited ${CLOSE_DAYS} days on the person who wrote the Discord post it came from. Thank you for it. You are welcome to pick it up again: write in the Discord thread, or open a new issue that links this one.`,
    ].join("\n");
  const accepted = item.pull_request && (item.labels ?? []).some((label) => label.name === ACCEPTED);
  return [
    CLOSE_MARK,
    `This ${kind(item)} closes because it waited on its author for ${CLOSE_DAYS} days. Thank you for it. ${
      item.pull_request
        ? "You are welcome to pick it up again: a reply here from you opens it again."
        : "You are welcome to pick it up again: open a new issue that links this one."
    }${accepted ? " The change is still wanted, so a maintainer may finish it in the meantime, with the credit yours." : ""}`,
  ].join("\n");
}

/** What a reviewed pull request that lacks only main gets instead of a reminder or a close. */
export function handBackComment(head) {
  return [
    handBackMark(head),
    `Only a conflict with \`main\` keeps this reviewed version (\`${head.slice(0, 7)}\`) from its merge, so a maintainer brings \`main\` in from here. There is nothing left for you to do. Thank you for it.`,
    "",
    "<!-- infinitary-triage v1 disposition=accepted -->",
  ].join("\n");
}

/**
 * What the timer owes an item now, or null while nothing is due. `since` is when it started waiting,
 * `reminded` when the timer reminded it since then, `turn` whose turn it is, and `onlyMain` whether
 * its version passed a review and was asked for nothing but main; times are in milliseconds.
 */
export function stepDue({ now, since, reminded, turn, onlyMain }) {
  if (since === null) return null;
  const due = reminded === null ? now - since >= REMIND_DAYS * DAY : now - reminded >= (CLOSE_DAYS - REMIND_DAYS) * DAY;
  if (!due) return null;
  if (turn !== "author") return "pass over";
  if (onlyMain) return "hand back";
  return reminded === null ? "remind" : "close";
}

/** Whether a version that passed its review waits on its author for a conflict with main alone. */
function onlyMainLeft(read, turn) {
  if (!read.pull || turn.why !== WHY.asked || !(read.pull.passed || read.pull.approved)) return false;
  const asked = read.pull.scripted.findLast((said) => said.at === turn.since);
  return asked?.sha === read.head && asked.asks.length === 1 && asked.asks[0] === "conflict";
}

/** When an item started waiting, from its timeline, as milliseconds; null when the label's addition is not found. */
export function waitingSince(item, timeline) {
  const author = item.user?.id;
  const onDiscord = discordAuthor(item);
  const times = timeline.flatMap((event) => {
    if (event.event === "labeled" && event.label?.name === WAITING) return [event.created_at];
    if (event.event === "committed") return [event.committer?.date];
    const actor = event.actor ?? event.user;
    if (onDiscord)
      return event.event === "commented" && relayedFor({ user: actor, body: event.body }) === onDiscord ? [event.created_at] : [];
    if (
      actor?.id === author &&
      !relayedFor({ user: actor, body: event.body }) &&
      ["commented", "reopened", "head_ref_force_pushed", "convert_to_draft", "ready_for_review"].includes(event.event)
    )
      return [event.created_at];
    return [];
  });
  const labeled = timeline.some(
    (event) => event.event === "labeled" && event.label?.name === WAITING,
  );
  if (!labeled) return null;
  return Math.max(...times.map((time) => Date.parse(time)).filter(Number.isFinite));
}

/** When the timer last reminded the item since `since`, as milliseconds, or null. */
function remindedAt(timeline, since) {
  const times = timeline
    .filter(
      (event) =>
        event.event === "commented" &&
        (event.actor ?? event.user)?.login === BOT &&
        event.body?.startsWith(REMINDER_MARK),
    )
    .map((event) => Date.parse(event.created_at))
    .filter((time) => time >= since);
  return times.length > 0 ? Math.max(...times) : null;
}

/**
 * Runs once, through actions/github-script's `github` client and `context`.
 * `now` is the moment the run judges ages against.
 */
export async function tick({ github, context, core, now = () => new Date() }) {
  const { owner, repo } = context.repo;
  const at = now().getTime();
  const reader = turnReader({ github, owner, repo });
  const labeled = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: "open",
    labels: WAITING,
    per_page: 100,
  });
  const known = new Set(labeled.map((item) => item.number));
  const open = await github.paginate(github.rest.pulls.list, { owner, repo, state: "open", per_page: 100 });
  const drafts = open
    .filter((pull) => pull.draft && pull.head.repo?.full_name !== `${owner}/${repo}` && !known.has(pull.number))
    .map(({ number, user, labels }) => ({ number, user, labels, state: "open", pull_request: {} }));
  const items = [...labeled, ...drafts];
  const done = { reminded: [], closed: [], handedBack: [], passed: [], failed: [] };
  const visit = async (item, number) => {
    const timeline = await github.paginate(github.rest.issues.listEventsForTimeline, {
      owner,
      repo,
      issue_number: number,
      per_page: 100,
    });
    const labeledSince = waitingSince(item, timeline);
    if (labeledSince !== null && at - labeledSince < REMIND_DAYS * DAY && !item.draft) return;
    const read = await reader.one(number);
    const turn = read === null ? { turn: null } : whoseTurn(read.facts, at);
    // A request newer than the label starts the wait again; a draft's wait is over before its label goes on.
    const asked = turn.turn === "author" ? turn.since : null;
    const since = turn.why === WHY.draft ? asked : labeledSince === null ? null : Math.max(labeledSince, asked ?? 0);
    const step = stepDue({
      now: at,
      since,
      reminded: since === null ? null : remindedAt(timeline, since),
      turn: turn.turn,
      onlyMain: read !== null && onlyMainLeft(read, turn),
    });
    const target = { owner, repo, issue_number: number };
    if (step === "pass over") done.passed.push(number);
    if (step === "remind") {
      await github.rest.issues.createComment({ ...target, body: reminderComment(item, turn) });
      done.reminded.push(number);
    }
    if (step === "hand back") {
      await github.rest.issues.createComment({ ...target, body: handBackComment(read.head) });
      // A workflow's comment starts no workflow, so its mark is applied here.
      await applyDisposition({ github, owner, repo, issue: item, disposition: "accepted" });
      done.handedBack.push(number);
    }
    if (step === "close") {
      if (item.pull_request) await github.rest.issues.addLabels({ ...target, labels: [CLOSED_BY_TIMER] });
      await github.rest.issues.createComment({ ...target, body: closeComment(item) });
      await github.rest.issues.update({
        ...target,
        state: "closed",
        // A pull request closes with no reason; GitHub keeps reasons for issues.
        ...(item.pull_request ? {} : { state_reason: "not_planned" }),
      });
      done.closed.push(number);
    }
  };
  for (const item of items) {
    try {
      await visit(item, item.number);
    } catch (error) {
      // One item GitHub refuses never keeps the others from their reminder.
      core.info(`#${item.number}: ${error.message}`);
      done.failed.push(item.number);
    }
  }
  const named = (numbers) => `${numbers.length}${numbers.map((n) => ` #${n}`).join("")}`;
  const line = `Read ${items.length}; reminded ${named(done.reminded)}; closed ${named(done.closed)}; given back to the maintainers ${named(done.handedBack)}; labeled but not waiting on its author ${named(done.passed)}; not read or written ${named(done.failed)}.`;
  core.info(line);
  if (done.failed.length > 0) core.setFailed(`Not read or written: ${named(done.failed)}. The next run tries them again.`);
  return done;
}
