/**
 * Whose turn an open outside issue or pull request is (docs/outside-intake.md, "Whose turn it is"):
 * ours, its author's, or anyone's, since a pull request for it is welcome. It decides from what
 * happened, never from a label, so a label a failed, late or overlapping run left wrong never
 * decides itself. scripts/intake/turn-facts.mjs reads the facts, scripts/turn-labels.mjs sets the
 * labels, and the timer asks again before it writes (scripts/waiting-on-author.mjs).
 */

import { ACCEPTED, HANDOFF_LABELS, NEEDS_TRIAGE, PR_WELCOME, WAITING } from "../intake-labels.mjs";
import { DISPOSITIONS } from "../triage-mark.mjs";

/** The dispositions that ask the author for something, and those that leave the item to anyone. */
const adding = (label) =>
  new Set(Object.keys(DISPOSITIONS).filter((name) => DISPOSITIONS[name].add.includes(label)));
const ASKS = adding(WAITING);
const WELCOMES = adding(PR_WELCOME);

/** Why it is that turn, in the words the run's index carries to the intake list (./owed-items.mjs). */
export const WHY = Object.freeze({
  requiredFails: "required check fails",
  checksFailed: "checks failed",
  asked: "asked",
  answered: "answered",
  welcome: "welcome",
  draft: "draft left",
  unanswered: "no answer yet",
});
/** The reasons a pull request waits on its author whatever anyone says on it. */
export const CHECK_FAILS = new Set([WHY.requiredFails, WHY.checksFailed]);

/** How many days its author leaves a draft before it waits on them. */
export const IDLE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

const newest = (times) => times.reduce((most, time) => Math.max(most, time), -Infinity);

/**
 * The turn, why, and since when in milliseconds, with the address of the comment or check that asks,
 * where one does. `now` is the moment a draft's age is judged against. `facts`, every time in milliseconds:
 *
 * - `kind`: "pull" or "issue", and `createdAt`;
 * - `marks`: each triage mark the crew or GitHub's side of intake wrote, `{ disposition, at, url }`;
 * - `authorActs`: when its author commented, pushed, edited it or reopened it;
 * - for a pull request, about its newest version alone: `requiredFails`, whether either required
 *   check fails, and `requiredUrl`, where that check says why; `versionAt`, when it arrived;
 *   `crewUpdateAt`, when the crew pushed it, or null; and `note`, the failed-check note's
 *   `{ waits, labeled, at, editedAt, url }`, or null;
 * - for a pull request its author marks as a draft, `draftedAt`, when they last did, else null, and
 *   `authorWords`, when they commented.
 */
export function whoseTurn(facts, now = Date.now()) {
  const said = turnOf(facts);
  if (said.turn !== "us" || (facts.draftedAt ?? null) === null) return said;
  // A draft waits on nobody until its author leaves it, unless they wrote something nobody answered.
  const answeredAt = newest((facts.marks ?? []).map((mark) => mark.at));
  if ((facts.authorWords ?? []).some((at) => at >= answeredAt)) return said;
  // The facts hold only the newest version's arrival, so the crew's push stands for the author's before it.
  const since = newest([facts.createdAt, facts.draftedAt, answeredAt, facts.crewUpdateAt ?? -Infinity, ...(facts.authorActs ?? [])]);
  return now - since >= IDLE_DAYS * DAY ? { turn: "author", why: WHY.draft, since } : said;
}

/** The turn of an item, a draft judged as if it were ready. */
function turnOf(facts) {
  const { kind, createdAt, marks = [], authorActs = [] } = facts;
  const { requiredFails = false, versionAt = createdAt, crewUpdateAt = null, note = null } = facts;
  // Words cannot make a required check pass, so a reply never ends this wait.
  if (requiredFails) return { turn: "author", why: WHY.requiredFails, since: versionAt, url: facts.requiredUrl };

  const applies = marks.filter(({ disposition }) => (DISPOSITIONS[disposition].only ?? kind) === kind);
  const last = applies.reduce((best, mark) => (best && best.at > mark.at ? best : mark), null);
  const asked = last !== null && ASKS.has(last.disposition);

  // An answer that asks for nothing, after the note, took the version on as it is.
  const takenOn = applies.some((mark) => !ASKS.has(mark.disposition) && mark.at >= note?.editedAt);
  if (note?.waits === "author" && !takenOn)
    return { turn: "author", why: WHY.checksFailed, since: note.at, url: note.url };

  if (asked) {
    // GitHub's times are whole seconds, so an act in the same second as the request counts as its answer:
    // that costs the crew a look, while the other reading would hide the author's words.
    const answers = authorActs.filter((at) => at >= last.at);
    if (crewUpdateAt !== null && crewUpdateAt >= last.at) answers.push(crewUpdateAt);
    // The note takes off a label it put on before the request, once its checks pass (scripts/failed-checks.mjs).
    if (note?.labeled && note.at <= last.at && note.editedAt >= last.at) answers.push(note.editedAt);
    if (answers.length === 0) return { turn: "author", why: WHY.asked, since: last.at, url: last.url };
    return { turn: "us", why: WHY.answered, since: Math.min(...answers) };
  }
  if (last && WELCOMES.has(last.disposition)) return { turn: "anyone", why: WHY.welcome, since: last.at };
  const after = authorActs.filter((at) => last === null || at >= last.at);
  if (last === null) return { turn: "us", why: WHY.unanswered, since: createdAt };
  return { turn: "us", why: last.disposition, since: after.length ? Math.min(...after) : last.at };
}

/** When the author last did anything, in milliseconds, or null. */
export const lastAct = ({ authorActs = [] }) => (authorActs.length ? newest(authorActs) : null);

const OURS = [NEEDS_TRIAGE, ACCEPTED, ...HANDOFF_LABELS];

/** Whose turn a set of label names says it is, as every reader of the labels takes them, or null when none says. */
export function turnOfLabels(labels) {
  if (labels.includes(WAITING)) return "author";
  if (OURS.some((name) => labels.includes(name))) return "us";
  return labels.includes(PR_WELCOME) ? "anyone" : null;
}

/** The labels to add and to take off so the item's labels say `turn`; both empty when they already do. */
export function labelChanges(labels, turn) {
  if (turnOfLabels(labels) === turn) return { add: [], remove: [] };
  if (turn === "author") return { add: [WAITING], remove: [] };
  const remove = (turn === "us" ? [WAITING] : [WAITING, ...OURS]).filter((name) => labels.includes(name));
  const left = labels.filter((name) => !remove.includes(name));
  if (turnOfLabels(left) === turn) return { add: [], remove };
  return { add: [turn === "us" ? NEEDS_TRIAGE : PR_WELCOME], remove };
}
