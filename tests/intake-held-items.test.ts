/**
 * Two ways a round missed an outside comment made after the crew's last reply
 * (docs/outside-intake.md, "What a round lists"). On issue #3033 the crew replied at 10:44:54Z, the
 * author answered at 10:54:55Z, and the close the reply asked for ran later from a queued workflow
 * run, so a list that counted only comments after the close never read the answer. And a picks task
 * that waited on one flagged item kept the markers of every item it had already answered, as
 * waiting tasks kept theirs, so no round listed a new comment on any of them. Who closed an item
 * and when a task was marked now decide instead.
 */

import { describe, expect, it } from "vitest";
import { inFlightFrom, parseTaskAnswer } from "../scripts/intake/in-flight.mjs";
import type { SavedComment, SavedItem } from "../scripts/intake/owed-items.mjs";
import { loginsToRead, owedItems } from "../scripts/intake/owed-items.mjs";

const REPO = "https://api.github.com/repos/example-org/infinitary";
const PERMISSIONS = { "maintainer-1": "admin", "helper-1": "triage" };
const WORKFLOW = { login: "github-actions[bot]", type: "Bot" };
const MAINTAINER = { login: "maintainer-1", type: "User" };

function issue(
  number: number,
  closer?: { login: string; type: string } | null,
  closed?: string,
): SavedItem {
  return {
    number,
    created_at: "2026-12-26T08:00:00Z",
    updated_at: "2026-12-27T11:00:00Z",
    comments: 2,
    user: { login: `reporter-${number}`, type: "User" },
    author_association: "NONE",
    labels: [{ name: "needs triage" }, { name: "idea" }],
    ...(closed ? { closed_at: closed, closed_by: closer ?? null } : {}),
  };
}

function comment(
  number: number,
  created: string,
  login: string,
  association = "NONE",
): SavedComment {
  return {
    issue_url: `${REPO}/issues/${number}`,
    created_at: created,
    user: { login, type: "User" },
    author_association: association,
  };
}
const crew = (number: number, created: string) => comment(number, created, "maintainer-1", "OWNER");
const author = (number: number, created: string) => comment(number, created, `reporter-${number}`);

const SINCE = "2026-12-27T10:00:00Z";
const REPLY = "2026-12-27T10:44:54Z";
const ANSWER = "2026-12-27T10:54:55Z";
const CLOSE = "2026-12-27T10:59:00Z";

const listed = (input: Parameters<typeof owedItems>[0]) =>
  owedItems({ since: SINCE, permissions: PERMISSIONS, ...input }).batches.flat();

describe("a closed item, by who closed it", () => {
  const answeredBeforeClose = (closer: { login: string; type: string } | null) =>
    listed({
      closed: [issue(3033, closer, CLOSE)],
      comments: [crew(3033, REPLY), author(3033, ANSWER)],
    });

  it("lists an answer to the crew's reply written before the workflow's queued close", () => {
    expect(answeredBeforeClose(WORKFLOW)).toEqual([3033]);
  });

  it("lists it the same when the crew closed it by hand, or GitHub names no closer", () => {
    expect(answeredBeforeClose(MAINTAINER)).toEqual([3033]);
    expect(answeredBeforeClose(null)).toEqual([3033]);
  });

  it("leaves it when its author closed it after that comment, and lists a comment after their close", () => {
    const self = { login: "reporter-3033", type: "User" };
    expect(answeredBeforeClose(self)).toEqual([]);
    expect(
      listed({
        closed: [issue(3033, self, CLOSE)],
        comments: [crew(3033, REPLY), author(3033, "2026-12-27T11:05:00Z")],
      }),
    ).toEqual([3033]);
  });

  it("counts an account that can only triage as outside, and one that can write as the crew", () => {
    const helper = { login: "helper-1", type: "User" };
    expect(answeredBeforeClose(helper)).toEqual([]);
    expect(
      listed({
        closed: [issue(3033, helper, CLOSE)],
        comments: [crew(3033, REPLY), author(3033, ANSWER)],
        permissions: { ...PERMISSIONS, "helper-1": "write" },
      }),
    ).toEqual([3033]);
  });

  it("never lists a comment older than the crew's last reply, and with no reply counts from the close", () => {
    expect(
      listed({
        closed: [issue(3033, WORKFLOW, CLOSE)],
        comments: [author(3033, "2026-12-27T10:40:00Z"), crew(3033, REPLY)],
      }),
    ).toEqual([]);
    expect(
      listed({ closed: [issue(3033, MAINTAINER, CLOSE)], comments: [author(3033, ANSWER)] }),
    ).toEqual([]);
    expect(
      listed({
        closed: [issue(3033, MAINTAINER, CLOSE)],
        comments: [author(3033, "2026-12-27T11:05:00Z")],
      }),
    ).toEqual([3033]);
  });

  it("reads the permission of a person who closed someone else's item, and of no author or bot", () => {
    const helper = { login: "helper-2", type: "User" };
    const closed = [
      issue(1, helper, CLOSE),
      issue(2, { login: "reporter-2", type: "User" }, CLOSE),
      issue(3, WORKFLOW, CLOSE),
    ];
    expect(loginsToRead({ closed })).toEqual(["helper-2"]);
    expect(() => owedItems({ closed })).toThrow("No saved permission for helper-2");
    expect(loginsToRead({ closed, permissions: { "helper-2": "none" } })).toEqual([]);
  });
});

describe("an item a live task holds", () => {
  const MARKED = Date.parse("2026-12-27T09:00:00Z");
  const open = [issue(3033), issue(3042)];

  it("lists a new comment on an item a picks task already answered, and holds the one it waits on", () => {
    // The picks task's markers came at 09:00; #3033 got its reply after that, #3042 none.
    const comments = [crew(3033, REPLY), author(3033, ANSWER), author(3042, ANSWER)];
    const holds = [3033, 3042].map((number) => ({
      number,
      key: "INF-20009",
      markedAt: MARKED,
      waiting: false,
    }));
    const result = owedItems({
      since: SINCE,
      open,
      comments,
      permissions: PERMISSIONS,
      inFlight: holds,
    });
    expect(result.batches.flat()).toEqual([3033]);
    expect(result.skipped.inFlight).toBe(1);
  });

  it("holds an item whose only crew reply came before the marking, or whose marking time is unknown", () => {
    const comments = [crew(3033, REPLY), author(3033, ANSWER)];
    const after = Date.parse("2026-12-27T10:50:00Z");
    expect(
      listed({
        open,
        comments,
        inFlight: [{ number: 3033, key: "INF-1", markedAt: after, waiting: false }],
      }),
    ).not.toContain(3033);
    expect(
      listed({
        open,
        comments,
        inFlight: [{ number: 3033, key: "INF-1", markedAt: null, waiting: false }],
      }),
    ).not.toContain(3033);
    expect(listed({ open, comments, inFlight: [3033] })).not.toContain(3033);
  });

  it("lets a waiting task's item through on an outside comment after the crew's last reply, and on nothing else", () => {
    const hold = [{ number: 2074, key: "INF-19784", markedAt: MARKED, waiting: true }];
    const waits = [issue(2074)];
    // The crew's reply is older than the round's window, as on most rounds.
    expect(listed({ open: waits, comments: [author(2074, ANSWER)], inFlight: hold })).toEqual([
      2074,
    ]);
    expect(
      listed({
        open: waits,
        comments: [author(2074, "2026-12-27T10:30:00Z"), crew(2074, REPLY)],
        inFlight: hold,
      }),
    ).toEqual([]);
  });

  it("holds an item while any task that is not its waiting task has not been answered since its marking", () => {
    const comments = [author(2074, ANSWER)];
    const holds = [
      { number: 2074, key: "INF-19784", markedAt: MARKED, waiting: true },
      { number: 2074, key: "INF-22000", markedAt: MARKED, waiting: false },
    ];
    expect(listed({ open: [issue(2074)], comments, inFlight: holds })).toEqual([]);
  });
});

describe("in-flight.mjs, when each held item was marked", () => {
  const ITEMS = [
    "shown: 2",
    "total: 2",
    "tasks[2]:",
    "  - key: INF-20009",
    "    status: idle",
    "    title: Outside intake picks",
    "    matching_markers[2]{marker,from}:",
    '      "item:3033",INF-20002',
    '      "item:3042",INF-20002',
    "  - key: INF-19784",
    "    status: open",
    '    title: "Thank and close #2074"',
    "    matching_markers[1]{marker}:",
    '      "item:2074"',
  ].join("\n");
  const WAITING = [
    "shown: 1",
    "total: 1",
    "tasks[1]{key,status,title}:",
    '  INF-19784,open,"Thank and close #2074"',
  ].join("\n");
  const base = {
    "tasks-items-1": parseTaskAnswer(ITEMS),
    "tasks-waiting-1": parseTaskAnswer(WAITING),
  };

  it("asks for the marking notes of every holding task and the task its markers came from", () => {
    const [read, ...others] = inFlightFrom(
      { "tasks-items-1": parseTaskAnswer(ITEMS) },
      { markings: true },
    ).reads.slice(1);
    expect(others).toEqual([]);
    expect(read).toEqual({
      file: "tasks-marked-1",
      command: `infinitary-task-axi sql --query "SELECT key, at, text FROM v_task_events_v1 WHERE kind = 'note' AND text LIKE 'Markers added to this task: %' AND key IN ('INF-19784','INF-20002','INF-20009')"`,
      rows: "marked-1.jsonl",
    });
    expect(inFlightFrom({ "tasks-items-1": parseTaskAnswer(ITEMS) }).reads).toEqual([]);
  });

  it("gives each hold its newest marking, from the task the marker came from, and whether its task waits", () => {
    const rows = [
      {
        key: "INF-20002",
        at: 100,
        text: "Markers added to this task: item:3009, item:3033, item:3042.",
      },
      { key: "INF-20002", at: 300, text: "Markers added to this task: item:3042." },
      { key: "INF-19784", at: 200, text: "Markers added to this task: item:2074." },
      { key: "INF-19784", at: 400, text: "Markers taken off this task: item:2074." },
    ];
    const result = inFlightFrom({ ...base, "tasks-marked-1": { rows } }, { markings: true });
    expect(result.reads).toEqual([]);
    expect(result.holds).toEqual([
      { number: 3033, key: "INF-20009", markedAt: 100, waiting: false },
      { number: 3042, key: "INF-20009", markedAt: 300, waiting: false },
      { number: 2074, key: "INF-19784", markedAt: 200, waiting: true },
    ]);
  });

  it("leaves a hold with no marking time when the rows could not be read", () => {
    const result = inFlightFrom({ ...base, "tasks-marked-1": { rows: null } }, { markings: true });
    expect(result.holds.map((hold) => hold.markedAt)).toEqual([null, null, null]);
  });
});
