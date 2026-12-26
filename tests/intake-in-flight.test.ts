/**
 * The list step's in-flight check (docs/outside-intake.md, "The list"): in-flight.mjs reads the
 * task record answers the list step saved with `infinitary-task-axi tasks ... > file` and names
 * the items live drafts and asks follow-ups, picks tasks and send tasks already hold.
 * The intent is INF-13758: INF-13753's list grepped those answers for `key:` lines, found no
 * in-flight task though 94 were live, and relisted 662 items. Every answer below has the shape
 * the command printed on the live record, with keys and statuses from that record and goals cut
 * to their first lines.
 * What a finished step and a waiting task say of an item is INF-15909's approved plan, part
 * intake-send: a round lists items with news in the task record.
 */

import { describe, expect, it } from "vitest";
import { inFlightFrom, itemsLine, parseTaskAnswer } from "../scripts/intake/in-flight.mjs";
import { pickFrom, seededRandom } from "./helpers/seededRandom";

const answers = (files: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, parseTaskAnswer(text, name)]),
  );

const NONE = [
  "matching: 0",
  "tasks: 0 matching tasks",
  "help[1]: Run `infinitary-task-axi tasks --status live` to list open and active tasks",
].join("\n");

/** Every row has the same fields, so the command prints them as a table with no `key:` line. */
const DRAFTS_TABLE = [
  "shown: 2",
  "total: 2",
  "by_status:",
  "  open: 2",
  "tasks[2]{key,status,title,waiting}:",
  '  INF-13648,open,Outside intake drafts to send,"Waits for your Start · since Dec 14, 8:57 PM"',
  '  INF-13513,open,Outside intake drafts to send,"Waiting for INF-12470 · since Dec 14, 1:45 PM"',
  "help[1]: Run `infinitary-task-axi tasks --key <KEY>` for a task's overview",
].join("\n");

/**
 * The search matches goals too: a running task whose goal names the titles, a drafts follow-up
 * whose goal names its asks, and a dropped asks follow-up, as a list saved without --status holds.
 */
const ASKS_ROWS = [
  "shown: 4",
  "total: 4",
  "by_status:",
  "  running: 1",
  "  open: 2",
  "  dropped: 1",
  "tasks[4]:",
  "  - key: INF-13758",
  "    status: running",
  "    title: Intake list misses open in-flight intake tasks",
  "  - key: INF-13649",
  "    status: open",
  "    title: Outside intake asks",
  '    waiting: "Waits for your Start · since Dec 14, 8:59 PM"',
  "  - key: INF-13648",
  "    status: open",
  "    title: Outside intake drafts to send",
  '    waiting: "Waits for your Start · since Dec 14, 8:57 PM"',
  "  - key: INF-12159",
  "    status: dropped",
  "    title: Outside intake asks",
  "help[1]: Run `infinitary-task-axi tasks --key <KEY>` for a task's overview",
].join("\n");

/** An idle task is live but not open: `--status open` left INF-12293 out. */
const PICKS_TABLE = [
  "shown: 1",
  "total: 1",
  "tasks[1]{key,status,title,waiting}:",
  "  INF-12293,idle,Outside intake picks,waiting on you",
  "help[1]: Run `infinitary-task-axi tasks --key <KEY>` for a task's overview",
].join("\n");

const SEND_TABLE = [
  "shown: 1",
  "total: 1",
  "tasks[1]{key,status,title,waiting}:",
  "  INF-12470,idle,Send outside intake drafts,waiting on you",
  "help[1]: Run `infinitary-task-axi tasks --key <KEY>` for a task's overview",
].join("\n");

const goal = (key: string, text: string) =>
  [
    "field: goal",
    "as: text",
    "offset: 1",
    `length: ${text.length}`,
    `value: ${JSON.stringify(text)}`,
    `help[1]: Run \`infinitary-task-axi tasks --key ${key}\` for the task overview`,
  ].join("\n");

const LISTS = {
  "tasks-drafts-1": DRAFTS_TABLE,
  "tasks-asks-1": ASKS_ROWS,
  "tasks-picks-1": NONE,
  "tasks-send-1": NONE,
};

describe("in-flight.mjs, the items live intake tasks already hold", () => {
  it("names the four list reads first, each with --status live", () => {
    expect(inFlightFrom({}).reads).toEqual([
      {
        file: "tasks-drafts-1",
        command:
          'infinitary-task-axi tasks --status live --text "Outside intake drafts to send" --limit 100',
      },
      {
        file: "tasks-asks-1",
        command: 'infinitary-task-axi tasks --status live --text "Outside intake asks" --limit 100',
      },
      {
        file: "tasks-picks-1",
        command:
          'infinitary-task-axi tasks --status live --text "Outside intake picks" --limit 100',
      },
      {
        file: "tasks-send-1",
        command:
          'infinitary-task-axi tasks --status live --text "Send outside intake drafts" --limit 100',
      },
    ]);
  });

  it("finds follow-ups printed as a table, and only live tasks with an intake title (INF-13753)", () => {
    const before = inFlightFrom(answers(LISTS));
    expect(before.reads.map((read) => read.command)).toEqual([
      "infinitary-task-axi tasks --key INF-13648 --field goal",
      "infinitary-task-axi tasks --key INF-13513 --field goal",
      "infinitary-task-axi tasks --key INF-13649 --field goal",
    ]);
    const after = inFlightFrom(
      answers({
        ...LISTS,
        "goal-INF-13648": goal(
          "INF-13648",
          "Items: 1539, 1540, 1541\n\nDrafts from the outside intake round INF-13629.",
        ),
        "goal-INF-13513": goal(
          "INF-13513",
          "Items: 1488\n\nDrafts from the outside intake round INF-13490.",
        ),
        "goal-INF-13649": goal(
          "INF-13649",
          "Items: 1540, 1541, 1553\n\nAsks from the outside intake round INF-13629.",
        ),
      }),
    );
    expect(after.reads).toEqual([]);
    expect(after.items).toEqual([1488, 1539, 1540, 1541, 1553]);
    expect(after.tasks.map((task) => task.key)).toEqual(["INF-13648", "INF-13513", "INF-13649"]);
    expect(after.handCheck).toEqual([]);
  });

  it("holds the items of the follow-ups an idle picks task took, though they closed", () => {
    const lists = { ...LISTS, "tasks-picks-1": PICKS_TABLE };
    const picks = goal(
      "INF-12293",
      'Show the asks of outside intake follow-ups INF-12159, INF-12128 and INF-12121 by docs/outside-intake.md, "The picks".',
    );
    const named = inFlightFrom(answers({ ...lists, "goal-INF-12293": picks }));
    expect(named.reads.map((read) => read.file)).toEqual([
      "goal-INF-13648",
      "goal-INF-13513",
      "goal-INF-13649",
      "goal-INF-12159",
      "goal-INF-12128",
      "goal-INF-12121",
    ]);
    const read = inFlightFrom(
      answers({
        ...lists,
        "goal-INF-13648": goal("INF-13648", "Items: 1539"),
        "goal-INF-13513": goal("INF-13513", "Items: 1488"),
        "goal-INF-13649": goal("INF-13649", "Items: 1553"),
        "goal-INF-12293": picks,
        "goal-INF-12159": goal(
          "INF-12159",
          "Items: 803, 804\n\nAsks from the outside intake round INF-12110.",
        ),
        "goal-INF-12128": goal(
          "INF-12128",
          "Items: 768\n\nAsks from the outside intake round INF-12066.",
        ),
        "goal-INF-12121": goal(
          "INF-12121",
          "Items: 655, 656\n\nAsks from the outside intake round INF-12060.",
        ),
      }),
    );
    expect(read.tasks.find((task) => task.key === "INF-12293")).toEqual({
      key: "INF-12293",
      title: "Outside intake picks",
      items: [655, 656, 768, 803, 804],
      from: ["INF-12159", "INF-12128", "INF-12121"],
    });
    expect(read.items).toEqual([655, 656, 768, 803, 804, 1488, 1539, 1553]);
    expect(read.handCheck).toEqual([]);
  });

  it("holds the items of a send task whose title adds words after its own (INF-15855)", () => {
    // INF-15816 ran as "Send outside intake drafts, batch 23" after the first mate closed the
    // drafts follow-up INF-15815 it took; the exact title match dropped it, so none of its 15
    // items counted as in flight while it sent them. Its goal names INF-15815 and the
    // "Outside intake drafts to send" title, so the drafts list matches it too.
    const running = [
      "shown: 1",
      "total: 1",
      "tasks[1]{key,status,title}:",
      '  INF-15816,running,"Send outside intake drafts, batch 23"',
      "help[1]: Run `infinitary-task-axi tasks --key <KEY>` for a task's overview",
    ].join("\n");
    const result = inFlightFrom(
      answers({
        "tasks-drafts-1": running,
        "tasks-asks-1": NONE,
        "tasks-picks-1": NONE,
        "tasks-send-1": running,
        "goal-INF-15816": goal(
          "INF-15816",
          'Send the drafts of INF-15815 (Outside intake drafts to send: #1236, #1253, #1259, #1273, #1285, #1287, #1300, #1301, #1309, #1316, #1318, #1319, #1322, #1333, #1335; drafts in round INF-15704 report) by docs/outside-intake.md, "The send task".',
        ),
        "goal-INF-15815": goal(
          "INF-15815",
          "Items: #1236, #1253, #1259, #1273, #1285, #1287, #1300, #1301, #1309, #1316, #1318, #1319, #1322, #1333, #1335. Drafts are in round INF-15704's report (overflow/task-report-6aa15335.txt); read it whole, including its plan decision, recheck and send per docs/outside-intake.md.",
        ),
        "goal-INF-15704": goal(
          "INF-15704",
          'Run "The proposals" of the Outside intake rule 91e2cfe0 on reader INF-15702\'s digest (batch 7 of 22, list INF-15686).',
        ),
      }),
    );
    expect(result.reads).toEqual([]);
    expect(result.tasks.map(({ key, title, from }) => ({ key, title, from }))).toEqual([
      { key: "INF-15816", title: "Send outside intake drafts, batch 23", from: ["INF-15815"] },
    ]);
    expect(result.items).toEqual([
      1236, 1253, 1259, 1273, 1285, 1287, 1300, 1301, 1309, 1316, 1318, 1319, 1322, 1333, 1335,
    ]);
    expect(result.handCheck).toEqual([]);
  });

  it("asks for a hand check of a live task whose goal and named follow-ups hold no Items line", () => {
    const send = goal(
      "INF-12470",
      'Post the reporter question from INF-12408\'s report on issue #994 (it did not reproduce on 0.8.16), by docs/outside-intake.md, "The send task", following d:d-2jfx2p.',
    );
    const result = inFlightFrom(
      answers({
        "tasks-drafts-1": [
          "shown: 1",
          "total: 1",
          "tasks[1]{key,status,title,waiting}:",
          '  INF-13186,open,Outside intake drafts to send,"Waiting for INF-12470 · since Dec 13, 7:40 PM"',
        ].join("\n"),
        "tasks-asks-1": NONE,
        "tasks-picks-1": NONE,
        "tasks-send-1": SEND_TABLE,
        "goal-INF-13186": goal(
          "INF-13186",
          "Draft and send, by docs/outside-intake.md, a needs-info reply on issue #1319.",
        ),
        "goal-INF-12470": send,
        "goal-INF-12408": goal(
          "INF-12408",
          "Outside request (#994): a dropped task's row keeps spinning in Tasks.",
        ),
      }),
    );
    expect(result.reads).toEqual([]);
    expect(result.items).toEqual([]);
    expect(result.handCheck).toEqual([
      { key: "INF-13186", title: "Outside intake drafts to send" },
      { key: "INF-12470", title: "Send outside intake drafts" },
    ]);
  });

  it("reads the next page a page names, and refuses a page whose read the app no longer keeps", () => {
    const token = "eyJjdXQiOiJkNzJkMDYyOS03MTA2LTQ4MTgtYjY1Yy1kODQ1MTE3MjMwOGQiLCJza2lwIjoyfQ";
    const first = DRAFTS_TABLE.replace("total: 2", `total: 4\nnext: ${token}`);
    expect(inFlightFrom(answers({ ...LISTS, "tasks-drafts-1": first })).reads[0]).toEqual({
      file: "tasks-drafts-2",
      command: `infinitary-task-axi tasks --next ${token} --limit 100`,
    });
    const stale = answers({
      ...LISTS,
      "tasks-drafts-1": first,
      "tasks-drafts-2":
        'result: "This list\'s earlier read is no longer retained. Read it again from its first page, without next."',
    });
    expect(() => inFlightFrom(stale)).toThrow(
      "tasks-drafts-2 holds no task list (This list's earlier read is no longer retained. Read it again from its first page, without next.): read it again from its first page",
    );
  });

  it("names items a finished step has news on, never one whose step merged", () => {
    const news = [
      "shown: 3",
      "total: 3",
      "tasks[3]{key,status,title,closed_reason,updated_at}:",
      '  INF-15101,done,Reproduce the blank card,answered,"2026-12-23T19:10:00.000Z"',
      '  INF-15102,done,Fix the frozen composer,merged,"2026-12-23T20:00:00.000Z"',
      '  INF-15103,done,Tidy the intake notes,answered,"2026-12-23T21:00:00.000Z"',
    ].join("\n");
    const lists = { ...LISTS, "tasks-drafts-1": NONE, "tasks-asks-1": NONE };
    const newsSince = "2026-12-23T17:00:00Z";
    expect(inFlightFrom(answers(lists), { newsSince }).reads).toEqual([
      {
        file: "tasks-news-1",
        command: `infinitary-task-axi tasks --status closed --text "Outside request (#" --since ${newsSince} --limit 100`,
      },
    ]);
    const listed = { ...lists, "tasks-news-1": news };
    expect(inFlightFrom(answers(listed), { newsSince }).reads.map((read) => read.file)).toEqual([
      "goal-INF-15101",
      "goal-INF-15103",
    ]);
    const all = answers({
      ...listed,
      "goal-INF-15101": goal("INF-15101", "Outside request (#1602): the card stays blank."),
      "goal-INF-15103": goal("INF-15103", "Tidy the notes that name Outside request (#1603)."),
    });
    const result = inFlightFrom(all, { newsSince });
    expect(result.reads).toEqual([]);
    expect(result.news).toEqual([{ number: 1602, at: "2026-12-23T19:10:00.000Z" }]);
  });

  it("names the items live waiting tasks carry in their titles, and each task whose title names none", () => {
    const waiting = [
      "shown: 3",
      "total: 3",
      "tasks[3]{key,status,title}:",
      '  INF-15201,open,"Thank and close #1540 and #1541"',
      '  INF-15202,open,"Thank the reporter"',
      '  INF-15203,dropped,"Thank and close #1542"',
    ].join("\n");
    const lists = { ...LISTS, "tasks-drafts-1": NONE, "tasks-asks-1": NONE };
    const result = inFlightFrom(answers({ ...lists, "tasks-waiting-1": waiting }), {
      waitingTasks: true,
    });
    expect(result.reads).toEqual([]);
    expect(result.waiting).toEqual([1540, 1541]);
    expect(result.unnamed).toEqual(["INF-15202"]);
  });

  it("refuses an answer the command refused", () => {
    expect(() =>
      parseTaskAnswer('error: "Unknown flag: --json"\ncode: VALIDATION_ERROR', "tasks-asks-1"),
    ).toThrow("tasks-asks-1 holds a refused read (Unknown flag: --json): read it again");
  });
});

/**
 * A follow-up's `Items:` line counts only the item numbers its list holds, never the digits in the
 * words, file names and task keys a proposer goes on with on the same line (INF-15855's follow-up).
 * Read whole, INF-15815's line put 6, 15335 and 15704 in flight beside its 15 items, and the live
 * asks follow-ups' lines added such numbers as 1, 222, 256 and 699. The goals are those tasks' own.
 */
describe("itemsLine, the item numbers an Items line lists", () => {
  it.each([
    [
      "INF-15815, a round key and a report file after the list",
      "Items: #1236, #1253, #1259, #1273, #1285, #1287, #1300, #1301, #1309, #1316, #1318, #1319, #1322, #1333, #1335. Drafts are in round INF-15704's report (overflow/task-report-6aa15335.txt); read it whole, including its plan decision, recheck and send per docs/outside-intake.md.",
      [1236, 1253, 1259, 1273, 1285, 1287, 1300, 1301, 1309, 1316, 1318, 1319, 1322, 1333, 1335],
    ],
    [
      "SCR-2708, keys before the list ends and a commit id after it",
      "Items: #804, #810, #860 from round INF-15695 on INF-15691's digest. Draft replies per docs/outside-intake.md; #860 claims a fix only once a published tag holds 699dd1bee3. Each draft passes draft-check.mjs.",
      [804, 810, 860],
    ],
    [
      "SCR-2709, a word after an item, and a list ended by a semicolon",
      "Items: #810 offer, #837, PRs #821, #822, #824, #825, #833, #876, #882, #891, #920, #932, #933, #934, #936, #953 from round INF-15695 on INF-15691's digest; also check INF-12679 (#808) has a reproduce step and whether main already fixes INF-13998 (#890).",
      [810, 837, 821, 822, 824, 825, 833, 876, 882, 891, 920, 932, 933, 934, 936, 953],
    ],
    [
      "SCR-2710, notes with commas in brackets inside the list",
      "Items: #1046, #1051, #1052, #1054, #1061, #1063, #1065, #1073, #992 (accepted reply after reproduce, confirm fix state per waiting task) and PRs #968, #1010, #1015, #1022, #1057 (needs-info check), from round INF-15694 on INF-15692's digest. Each draft passes draft-check.mjs.",
      [1046, 1051, 1052, 1054, 1061, 1063, 1065, 1073, 992, 968, 1010, 1015, 1022, 1057],
    ],
    [
      "SCR-2714, a file name whose dot ends no sentence",
      "Items: #1122, #1204, plus fenced one-item rereads for PRs #1173 and #1175, from round INF-15703 (read its report overflow/task-report-682f4c8b.txt whole). Also: link INF-12614 to plan INF-12906; route INF-12795's standby finding to INF-12832; reconcile INF-12762 with INF-12971 and INF-13301.",
      [1122, 1204, 1173, 1175],
    ],
  ])("reads %s", (_case, goal, items) => {
    expect(itemsLine(goal)).toEqual(items);
  });

  it("gives back the numbers a generated Items line lists, whatever words go with them", () => {
    // Each case writes a line in the shapes the live goals above take: items with or without `#`,
    // notes and keys inside the list, then a sentence end and words with numbers of every kind.
    const next = seededRandom(0x15855);
    const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
    const chance = (share: number) => next() < share;
    const hex = (length: number) => {
      const digits = Array.from({ length }, () => pickFrom(next, [..."0123456789abcdef"]));
      digits[int(0, length - 1)] = pickFrom(next, [..."abcdef"]);
      return digits.join("");
    };
    const key = () => `${pickFrom(next, ["INF", "SCR", "FI3"])}-${int(1, 19999)}`;
    const file = () => `overflow/task-report-${hex(8)}.txt`;
    const version = () => `${int(0, 2)}.${int(0, 20)}.${int(0, 300)}`;
    /** Words with digits that are never an item, as a list's notes and the words after it hold. */
    const joined = () =>
      pickFrom(next, [
        key,
        () => `${key()}'s`,
        file,
        () => hex(int(7, 12)),
        version,
        () => `v${version()}-alpha.${int(1, 300)}`,
        () => "SHA-256",
        () => "UTF-8",
      ])();
    const notes = [
      () => " offer",
      () => " (picks)",
      () => " (accepted reply after reproduce, confirm fix state per waiting task)",
      () => ` at ${hex(8)}`,
      () => ` (reported on ${version()})`,
      () => ` reconcile ${key()} with ${key()}/${key()}`,
      () => ` (see ${file()})`,
      () => " thank-you queue",
      () => ` (${joined()})`,
    ];
    const lead = ["PRs ", "plus ", "plus review of PR ", "record repair for "];
    const middles = [
      () => ` from round ${key()} on ${key()}'s digest`,
      () => ` from round ${key()} (read its report ${file()} whole)`,
      () => `, all per round ${key()}'s report (${file()})`,
    ];
    /** After the list ends, standing numbers too: a line's later sentences cite items and counts. */
    const after = () =>
      pickFrom(next, [
        () => joined(),
        () => `#${int(1, 99999)}`,
        () => String(int(1, 99999)),
        () => `batch ${int(1, 30)} of ${int(1, 30)}`,
        () =>
          pickFrom(next, [
            "read",
            "it",
            "whole",
            "and",
            "send",
            "per",
            "docs/outside-intake.md",
            "also",
          ]),
      ])();

    for (let round = 0; round < 3000; round++) {
      const items = Array.from({ length: chance(0.03) ? 0 : int(1, 20) }, () =>
        pickFrom(next, [int(1, 9), int(10, 999), int(1000, 99999), int(1000, 99999)]),
      );
      let line = "Items:";
      items.forEach((item, at) => {
        if (at > 0) line += pickFrom(next, [", ", " and ", ", and ", ", "]);
        else line += " ";
        if (at > 0 && chance(0.15)) line += pickFrom(next, lead);
        line += `${chance(0.75) ? "#" : ""}${item}`;
        if (chance(0.2)) line += pickFrom(next, notes)();
      });
      if (items.length === 0) line += " none";
      if (chance(0.5)) line += pickFrom(next, middles)();
      const end = pickFrom(next, [
        { mark: ".", more: true },
        { mark: ";", more: true },
        { mark: ".", more: false },
        { mark: "", more: false },
      ]);
      line += end.mark;
      if (end.more)
        line += ` ${Array.from({ length: int(1, 12) }, after).join(" ")}${chance(0.5) ? "." : ""}`;
      const goal = chance(0.3)
        ? `${line}\n\nAsks from the outside intake round ${key()}, #${int(1, 99999)}.`
        : line;
      expect(itemsLine(goal), goal).toEqual(items);
    }
  });
});
