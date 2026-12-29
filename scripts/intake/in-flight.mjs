/**
 * What the task record says of outside items (docs/outside-intake.md, "The list"): which are
 * already in flight, which got news from a finished step, and which wait on work of their own; from
 * the answers the list step saved with `infinitary-task-axi tasks ... > file`. It never prints a
 * goal: a follow-up's goal can quote a stranger.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode } from "@toon-format/toon";

/**
 * The live tasks holding items, each marked `item:N` (docs/outside-intake.md, "The list").
 * `--status live`, since an idle task, such as a picks task waiting on its card, is not `open`.
 * A closed task's markers count in the live task its work moved to, so a picks or send task holds
 * the items of the follow-ups the first mate dropped with `replaced_by` naming it.
 * 25 to a page: a row lists every marker that found it, and a page past the answer's size comes
 * back with no rows at all.
 */
const ITEMS_READ = "infinitary-task-axi tasks --status live --marker-prefix item: --limit 25";
const ITEM_MARKER = /^item:(\d+)$/;
/** What a waiting task's goal and a step's goal hold whole. */
const WAITING_TEXT = "When the work ends";
const NEWS_TEXT = "Outside request (#";
/** Every issue's waiting task names this section of the method in its goal, as the thank-yous rule relies on. */
const WAITING_READ = `infinitary-task-axi tasks --status live --side-effect true --text "${WAITING_TEXT}" --limit 100`;
/** A step on an outside item opens its goal so ("The outside request first"). */
const NEWS_READ = (since) => `infinitary-task-axi tasks --status closed --text "${NEWS_TEXT}" --since ${since} --limit 100`;
const NEWS_GOAL = /^Outside request \(#(\d+)\)/;
const CLOSED = new Set(["done", "dropped"]);
const ANSWER_FILE = /^(?:tasks-(?:items|waiting|news)-\d+|goal-[A-Z][A-Z0-9]*-\d+)$/;

/** One saved `infinitary-task-axi tasks` answer, decoded; an unreadable or refused one throws. */
export function parseTaskAnswer(text, file = "answer") {
  let value;
  try {
    value = decode(text.trim());
  } catch (error) {
    throw new Error(`${file} is not a saved infinitary-task-axi answer: ${error.message}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${file} is not a saved infinitary-task-axi answer: read it again`);
  }
  if ("error" in value) throw new Error(`${file} holds a refused read (${value.error}): read it again`);
  return value;
}

/** A list answer's rows. With no match the answer's `tasks` is a sentence, not a list. */
function rowsOf(answer, file) {
  if (Array.isArray(answer.tasks)) return answer.tasks;
  if (answer.matching === 0 || answer.total === 0) return [];
  const said = typeof answer.result === "string" ? ` (${answer.result})` : "";
  throw new Error(`${file} holds no task list${said}: read it again from its first page`);
}

/**
 * Whether a row is past a list's whole-text finds: the search lists every task whose title or goal
 * holds the text before any that holds only some of its words, and `match.in` alone does not tell
 * them apart, since such a word find can sit in a goal too. A row with no `match`, from an app that
 * finds whole texts only, is never past them.
 */
function pastWhole(row, text) {
  if (text === undefined || !row?.match) return false;
  const held = `${row.title}\n${row.match.snippet ?? ""}`.toLowerCase();
  return !held.includes(text.toLowerCase());
}

/** A goal answer's text, or null when the record holds no task by that key. */
function goalOf(answer, file) {
  if (answer.field === "goal" && typeof answer.value === "string") return answer.value;
  if (answer.matching === 0) return null;
  throw new Error(`${file} holds no goal: read it again with --field goal`);
}

/**
 * The items in flight from the saved answers, keyed by file name: `tasks-<kind>-<page>` list reads
 * and `goal-<KEY>` goal reads. `reads` names each read still to save, in order.
 *
 * Given `newsSince`, an ISO time, `news` holds each item a step on it closed since then, with when;
 * a step that merged is left out, since the item hears of it when a release holds the work ("When
 * the work ends"), and so is one dropped or replaced, which found nothing. Given `waitingTasks`, `waiting` holds each item a live waiting task names in its
 * title, and `unnamed` the keys of those whose title names none.
 */
export function inFlightFrom(answers, { newsSince = null, waitingTasks = false } = {}) {
  const reads = [];
  /**
   * Every saved row of one list read, or with `text` only those holding it whole; its first page
   * still to save is asked for.
   */
  const rowsFrom = (file, first, text) => {
    const limit = first.match(/--limit (\d+)$/)[1];
    const rows = [];
    let command = first;
    for (let page = 1; ; page++) {
      const name = `${file}-${page}`;
      if (!(name in answers)) {
        reads.push({ file: name, command });
        return rows;
      }
      const answer = answers[name];
      const found = rowsOf(answer, name);
      rows.push(...found.filter((row) => !pastWhole(row, text)));
      if (!answer.next || pastWhole(found.at(-1), text)) return rows;
      if (!/^[A-Za-z0-9_=-]+$/.test(String(answer.next))) throw new Error(`${name} holds a next page this script cannot name`);
      command = `infinitary-task-axi tasks --next ${answer.next} --limit ${limit}`;
    }
  };
  const tasks = [];
  for (const row of rowsFrom("tasks-items", ITEMS_READ)) {
    if (CLOSED.has(row.status)) continue;
    // A row without them would read as holding nothing, and its items would be listed again.
    if (!Array.isArray(row.matching_markers)) throw new Error(`${row.key}'s row in tasks-items holds no markers: read the list again`);
    const items = row.matching_markers.flatMap(({ marker }) => String(marker).match(ITEM_MARKER)?.[1] ?? []).map(Number);
    tasks.push({ key: row.key, title: row.title, items: [...new Set(items)].sort((a, b) => a - b) });
  }
  const waiting = new Set();
  const unnamed = [];
  if (waitingTasks) {
    for (const row of rowsFrom("tasks-waiting", WAITING_READ, WAITING_TEXT)) {
      if (CLOSED.has(row.status)) continue;
      const numbers = [...String(row.title).matchAll(/#(\d+)\b/g)].map((m) => Number(m[1]));
      if (numbers.length) for (const n of numbers) waiting.add(n);
      else unnamed.push(row.key);
    }
  }
  const finished = newsSince === null ? [] : rowsFrom("tasks-news", NEWS_READ(newsSince), NEWS_TEXT).filter((row) => row.status !== "dropped" && row.closed_reason !== "merged" && row.closed_reason !== "superseded");

  const goal = (key) => {
    const name = `goal-${key}`;
    if (!(name in answers)) {
      if (!reads.some((read) => read.file === name)) reads.push({ file: name, command: `infinitary-task-axi tasks --key ${key} --field goal` });
      return undefined;
    }
    return goalOf(answers[name], name);
  };

  const news = [];
  for (const row of finished) {
    const number = Number(goal(row.key)?.match(NEWS_GOAL)?.[1]);
    if (Number.isInteger(number)) news.push({ number, at: row.updated_at ?? newsSince });
  }
  const items = [...new Set(tasks.flatMap((task) => task.items))].sort((a, b) => a - b);
  return { items, tasks, news, waiting: [...waiting].sort((a, b) => a - b), unnamed, reads };
}

/** Every saved task record answer in `dir`, decoded, by file name. */
export function readTaskAnswers(dir) {
  const answers = {};
  for (const name of readdirSync(dir).sort()) {
    if (ANSWER_FILE.test(name)) answers[name] = parseTaskAnswer(readFileSync(join(dir, name), "utf8"), name);
  }
  return answers;
}
