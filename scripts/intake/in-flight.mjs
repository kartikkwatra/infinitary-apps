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
 * The titles whose live tasks hold items in flight, and the file each title's list is saved to.
 * A live task counts when its title starts with one, since the first mate may add words such as
 * ", batch 23". A picks or send task's goal names by key the follow-ups it took, which the first
 * mate dropped when it filed the task, so their `Items:` lines stay in flight while it is live.
 */
export const IN_FLIGHT_TITLES = [
  { title: "Outside intake drafts to send", file: "tasks-drafts", takes: false },
  { title: "Outside intake asks", file: "tasks-asks", takes: false },
  { title: "Outside intake picks", file: "tasks-picks", takes: true },
  { title: "Send outside intake drafts", file: "tasks-send", takes: true },
];

/** `--status live`, since an idle task, such as a picks task waiting on its card, is not `open`. */
const LIST_READ = (title) => `infinitary-task-axi tasks --status live --text "${title}" --limit 100`;
/** Every issue's waiting task names this section of the method in its goal, as the thank-yous rule relies on. */
const WAITING_READ = 'infinitary-task-axi tasks --status live --side-effect true --text "When the work ends" --limit 100';
/** A step on an outside item opens its goal so ("The outside request first"). */
const NEWS_READ = (since) => `infinitary-task-axi tasks --status closed --text "Outside request (#" --since ${since} --limit 100`;
const NEWS_GOAL = /^Outside request \(#(\d+)\)/;
const CLOSED = new Set(["done", "dropped"]);
const ANSWER_FILE = /^(?:tasks-(?:drafts|asks|picks|send|waiting|news)-\d+|goal-[A-Z][A-Z0-9]*-\d+)$/;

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

/** A goal answer's text, or null when the record holds no task by that key. */
function goalOf(answer, file) {
  if (answer.field === "goal" && typeof answer.value === "string") return answer.value;
  if (answer.matching === 0) return null;
  throw new Error(`${file} holds no goal: read it again with --field goal`);
}

/**
 * The list on an `Items:` line runs to its first `.` or `;` that ends a sentence: proposers go on
 * after it, on the same line, with round keys, report file names and commit ids.
 */
const ITEMS_LIST = /^Items:(.*?)(?:[.;](?=\s|$)|$)/;
/**
 * An item number stands alone, `#` optional: digits joined to a word, directly or by `-`, `.` or
 * `/`, are part of a task key (INF-15704), a file name (task-report-6aa15335.txt), a commit id
 * (699dd1bee3), SHA-256 or a version (0.8.16), never an item.
 */
const ITEM_NUMBER = /(?<!\w|\w[-./])\d+(?!\w|[-./]\w)/g;

/** The item numbers the list on a goal's first line holds when it is the `Items:` line, else null. */
export function itemsLine(goal) {
  const first = (goal ?? "").split("\n", 1)[0].trim();
  const list = first.match(ITEMS_LIST);
  return list ? (list[1].match(ITEM_NUMBER) ?? []).map(Number) : null;
}

/**
 * The items in flight from the saved answers, keyed by file name: `tasks-<kind>-<page>` list reads
 * and `goal-<KEY>` goal reads. `reads` names each read still to save, in order; `handCheck` each
 * live task whose goal holds no `Items:` line and names no follow-up that holds one.
 *
 * Given `newsSince`, an ISO time, `news` holds each item a step on it closed since then, with when;
 * a step that merged is left out, since the item hears of it when a release holds the work ("When
 * the work ends"). Given `waitingTasks`, `waiting` holds each item a live waiting task names in its
 * title, and `unnamed` the keys of those whose title names none.
 */
export function inFlightFrom(answers, { newsSince = null, waitingTasks = false } = {}) {
  const reads = [];
  /** Every saved row of one list read; its first page still to save is asked for. */
  const rowsFrom = (file, first) => {
    const rows = [];
    let command = first;
    for (let page = 1; ; page++) {
      const name = `${file}-${page}`;
      if (!(name in answers)) {
        reads.push({ file: name, command });
        return rows;
      }
      const answer = answers[name];
      rows.push(...rowsOf(answer, name));
      if (!answer.next) return rows;
      if (!/^[A-Za-z0-9_=-]+$/.test(String(answer.next))) throw new Error(`${name} holds a next page this script cannot name`);
      command = `infinitary-task-axi tasks --next ${answer.next} --limit 100`;
    }
  };
  const live = new Map();
  for (const { title, file } of IN_FLIGHT_TITLES) {
    for (const row of rowsFrom(file, LIST_READ(title))) {
      const kind = IN_FLIGHT_TITLES.find((entry) => String(row.title).startsWith(entry.title));
      if (!kind || CLOSED.has(row.status) || live.has(row.key)) continue;
      live.set(row.key, { key: row.key, title: row.title, takes: kind.takes });
    }
  }
  const waiting = new Set();
  const unnamed = [];
  if (waitingTasks) {
    for (const row of rowsFrom("tasks-waiting", WAITING_READ)) {
      if (CLOSED.has(row.status)) continue;
      const numbers = [...String(row.title).matchAll(/#(\d+)\b/g)].map((m) => Number(m[1]));
      if (numbers.length) for (const n of numbers) waiting.add(n);
      else unnamed.push(row.key);
    }
  }
  const finished = newsSince === null ? [] : rowsFrom("tasks-news", NEWS_READ(newsSince)).filter((row) => row.closed_reason !== "merged");

  const goal = (key) => {
    const name = `goal-${key}`;
    if (!(name in answers)) {
      if (!reads.some((read) => read.file === name)) reads.push({ file: name, command: `infinitary-task-axi tasks --key ${key} --field goal` });
      return undefined;
    }
    return goalOf(answers[name], name);
  };

  const tasks = [];
  const handCheck = [];
  for (const task of live.values()) {
    const text = goal(task.key);
    if (text === undefined) continue;
    const own = itemsLine(text);
    const items = [...(own ?? [])];
    const from = [];
    let named = own !== null;
    if (task.takes && text) {
      // Only this project's keys: a goal also names versions and words such as UTF-8.
      const prefix = task.key.slice(0, task.key.lastIndexOf("-"));
      const keys = new Set(text.match(new RegExp(`\\b${prefix}-\\d+\\b`, "g")) ?? []);
      keys.delete(task.key);
      for (const key of keys) {
        const source = goal(key);
        const sourceItems = source ? itemsLine(source) : null;
        if (sourceItems === null) continue;
        named = true;
        from.push(key);
        items.push(...sourceItems);
      }
    }
    if (!named) handCheck.push({ key: task.key, title: task.title });
    tasks.push({ key: task.key, title: task.title, items: [...new Set(items)].sort((a, b) => a - b), from });
  }
  const news = [];
  for (const row of finished) {
    const number = Number(goal(row.key)?.match(NEWS_GOAL)?.[1]);
    if (Number.isInteger(number)) news.push({ number, at: row.updated_at ?? newsSince });
  }
  const items = [...new Set(tasks.flatMap((task) => task.items))].sort((a, b) => a - b);
  return { items, tasks, handCheck, news, waiting: [...waiting].sort((a, b) => a - b), unnamed, reads };
}

/** Every saved task record answer in `dir`, decoded, by file name. */
export function readTaskAnswers(dir) {
  const answers = {};
  for (const name of readdirSync(dir).sort()) {
    if (ANSWER_FILE.test(name)) answers[name] = parseTaskAnswer(readFileSync(join(dir, name), "utf8"), name);
  }
  return answers;
}
