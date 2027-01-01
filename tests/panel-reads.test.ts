import { expect, it } from "vitest";
import { panelReadProblems, panelReads } from "../scripts/panel-reads";

// The approved plan for reading the batches (INF-20846), its repository rule: each read a
// built-in panel's manifest names has the command agents read it by, or the reason there is none,
// and the check refuses a missing one. The project's own entries are the check's run to hold.
const MANIFESTS = [
  { path: "panels/line/manifest.json", text: '{"reads":["batches.list","feed.recent"]}' },
  { path: "panels/plain/manifest.json", text: "{}" },
];
const TEMPLATES = "`infinitary-task-axi tasks --key <key>`\n`infinitary-app-axi state`";
const ENTRIES = {
  "batches.list": { command: "infinitary-task-axi tasks --batches" },
  "feed.recent": { none: "It carries someone else's words." },
};

it("passes a panel whose every read has its command or its reason", () => {
  expect(panelReadProblems(panelReads(MANIFESTS), ENTRIES, TEMPLATES)).toEqual([]);
});

it.each([
  [
    "a read with no entry",
    { "feed.recent": ENTRIES["feed.recent"] },
    'the read "batches.list" has no entry',
  ],
  ["a blank reason", { ...ENTRIES, "feed.recent": { none: " " } }, '"feed.recent" gives no reason'],
  [
    "a command no agent is served",
    { ...ENTRIES, "batches.list": { command: "infinitary-task-axi task --batches" } },
    '"infinitary-task-axi task --batches", which is not a command agents are served',
  ],
  [
    "an entry no panel's read needs",
    { ...ENTRIES, "tasks.board": { none: "Gone." } },
    'no built-in panel reads "tasks.board" any more',
  ],
])("refuses %s, and nothing else", (_name, entries, words) => {
  expect(panelReadProblems(panelReads(MANIFESTS), entries, TEMPLATES)).toEqual([
    expect.stringContaining(words),
  ]);
});
