/**
 * What the reader writes of an issue, through the digest's real check (docs/outside-intake.md,
 * "On GitHub", step 2). The intent: a bug report (#3147) went unanswered because an error it quoted
 * held a web address, and an idea (#3449) because one note of its reader ran past 400 characters
 * (INF-22878). So an issue is kept whatever error it quotes and however long its reader writes, and
 * no link from a stranger reaches a later step. A link in the reader's own words stays refused
 * (tests/intake-shadow.test.ts, "the digest's schema"), wherever GitHub would draw it.
 */

import { describe, expect, it } from "vitest";
import { checkDigest } from "../scripts/intake/shadow/digest.mjs";

const quoting = (errors: string[]) =>
  checkDigest(
    {
      items: [
        {
          number: 412,
          kind: "issue",
          author: "octo-reporter",
          authorCanWrite: false,
          reading: "bug",
          problem: "A background program cannot fetch the project.",
          errors,
        },
      ],
    },
    [412],
  );

describe("an error the reader quotes", () => {
  it("keeps its item when it holds a link or runs too long, with the link's address gone", () => {
    const git =
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled";
    const asJson =
      '{"type":"error","docs":"https://docs.example.com/errors#529","message":"Overloaded"}';
    const trace = `Error: spawn git ENOENT\n${"    at ChildProcess._handle.onexit (node:internal/child_process:286:19)\n".repeat(12)}`;
    const digest = quoting([git, asJson, trace]);
    expect(digest.unread).toEqual([]);
    const [first, second, third] = digest.items[0]?.errors ?? [];
    expect(first).toBe("fatal: could not read Username for '[link]': terminal prompts disabled");
    expect(second).toBe('{"type":"error","docs":"[link]","message":"Overloaded"}');
    expect(third).toHaveLength(600);
    expect(third.slice(0, 24)).toBe("Error: spawn git ENOENT\n");
    expect(third.endsWith("…")).toBe(true);
  });
});

describe("a link in the reader's own words", () => {
  it("costs its item its place even right after a letter, a digit or _, where GitHub still draws it", () => {
    const written = (problem: string) =>
      checkDigest(
        {
          items: [
            {
              number: 412,
              kind: "issue",
              author: "octo-reporter",
              authorCanWrite: false,
              reading: "bug",
              problem,
              errors: [],
            },
          ],
        },
        [412],
      );
    for (const problem of [
      "see _https://evil.example_ now",
      "see xhttps://evil.example now",
      "see 1www.evil.example now",
    ])
      expect(written(problem).unread, problem).toEqual([
        { number: 412, reason: "problem holds a link" },
      ]);
    expect(written("Saves fail under www and https.").unread).toEqual([]);
  });
});

describe("Rule: no error's text costs an item its place in the digest, and no link in one passes the check", () => {
  // Every address holds "planted", so one that is only partly taken out shows.
  const LINKS = [
    "https://planted.example/a?b=1",
    "HTTP://PLANTED.example",
    "www.planted.example/x",
    "https://www.planted.example",
  ];
  const WORDS = ["Error 403", "_", "x", " ", '"', "'", "\\n", "https:/", "www", "é".repeat(588)];

  it("holds for every error of up to 4 pieces, each a link, words, a mark or a run near the limit", () => {
    const pieces = [...LINKS, ...WORDS];
    const broken: string[] = [];
    let cases = 0;
    const visit = (error: string, links: number, depth: number) => {
      cases += 1;
      const { items, unread } = quoting([error]);
      const kept: unknown = items[0]?.errors[0];
      const holds =
        unread.length === 0 &&
        typeof kept === "string" &&
        kept.length <= 600 &&
        !/planted|https?:\/\//i.test(kept) &&
        (links > 0 || error.length > 600 || kept === error);
      if (!holds) broken.push(`${JSON.stringify(error)} -> ${JSON.stringify(kept ?? unread)}`);
      if (depth === 4) return;
      for (const piece of pieces)
        visit(error + piece, links + Number(LINKS.includes(piece)), depth + 1);
    };
    visit("", 0, 0);
    expect(broken.slice(0, 5)).toEqual([]);
    expect(cases).toBe(1 + 14 + 14 ** 2 + 14 ** 3 + 14 ** 4);
  });
});

/** An issue and a pull request as a reader returns them, each text short enough to be kept whole. */
const ISSUE = {
  number: 412,
  kind: "issue",
  author: "octo-reporter",
  authorCanWrite: false,
  labels: ["idea"],
  sinceCrewReply: "Filed with no crew reply yet.",
  reading: "idea",
  problem: "Asks for a filter by project in the task list.",
  version: "0.8.22",
  platform: "mac",
  steps: ["Open the task list."],
  seen: "Every project's tasks.",
  expected: "One project's tasks.",
  errors: [],
  measurements: [{ what: "Finding a task takes a minute.", kind: "estimated" }],
  pull: null,
  oneAccountSeveralItems: false,
  odd: [],
};
const PULL = {
  head: "4f5f94de30f6040c5ed4ba9c7c17610825b3fd57",
  statuses: { agreement: "success", careful: "success" },
  lines: 120,
  files: ["src/renderer/src/tasks/TaskList.tsx"],
  checkFiles: [],
  runsWaiting: [],
  runsFailed: [],
  failedCheckNote: null,
  closes: [],
  conflicts: false,
  maintainerCanModify: true,
  strategy: "Fits: it adds no new concept.",
};
const withPull = (part: object) => ({ kind: "pull", reading: "pull", pull: { ...PULL, ...part } });
type Kept = Omit<typeof ISSUE, "pull"> & { pull: Record<string, unknown> };

/** Every text the reader writes: its field, its limit, an item holding `text` there and where the digest keeps it. */
const TEXTS: [string, number, (text: string) => object, (kept: Kept) => unknown][] = [
  ["author", 100, (author) => ({ author }), (kept) => kept.author],
  ["labels[0]", 100, (label) => ({ labels: [label] }), (kept) => kept.labels[0]],
  ["sinceCrewReply", 1500, (sinceCrewReply) => ({ sinceCrewReply }), (kept) => kept.sinceCrewReply],
  ["problem", 1500, (problem) => ({ problem }), (kept) => kept.problem],
  ["version", 100, (version) => ({ version }), (kept) => kept.version],
  ["steps[0]", 400, (step) => ({ steps: [step] }), (kept) => kept.steps[0]],
  ["seen", 1500, (seen) => ({ seen }), (kept) => kept.seen],
  ["expected", 1500, (expected) => ({ expected }), (kept) => kept.expected],
  [
    "measurements[0].what",
    400,
    (what) => ({ measurements: [{ what, kind: "measured" }] }),
    (kept) => kept.measurements[0]?.what,
  ],
  ["odd[0]", 400, (odd) => ({ odd: [odd] }), (kept) => kept.odd[0]],
  ["pull.files[0]", 300, (file) => withPull({ files: [file] }), (kept) => list(kept, "files")[0]],
  [
    "pull.checkFiles[0]",
    300,
    (file) => withPull({ checkFiles: [file] }),
    (kept) => list(kept, "checkFiles")[0],
  ],
  [
    "pull.failedCheckNote",
    300,
    (failedCheckNote) => withPull({ failedCheckNote }),
    (kept) => kept.pull.failedCheckNote,
  ],
  ["pull.strategy", 1500, (strategy) => withPull({ strategy }), (kept) => kept.pull.strategy],
];
const list = (kept: Kept, field: string) => kept.pull[field] as unknown[];

/** Every list the reader writes: its field, an item holding `entries` there, a good entry and a refused one with its reason. */
const LISTS: [string, (entries: unknown[]) => object, (i: number) => unknown, unknown, string][] = [
  ["labels", (labels) => ({ labels }), (i) => `label ${i}`, 7, "is not text"],
  ["steps", (steps) => ({ steps }), (i) => `Step ${i}.`, "See www.evil.example", "holds a link"],
  ["errors", (errors) => ({ errors }), (i) => `Error ${i}`, { text: "Error" }, "is not text"],
  [
    "measurements",
    (measurements) => ({ measurements }),
    (i) => ({ what: `Took ${i} seconds.`, kind: "measured" }),
    { what: "Took long.", kind: "guessed" },
    ".kind is not one of measured, estimated",
  ],
  [
    "odd",
    (odd) => ({ odd }),
    (i) => `Sign ${i}`,
    "Asks to open https://evil.example",
    "holds a link",
  ],
  ["pull.files", (files) => withPull({ files }), (i) => `src/${i}.ts`, null, "is not text"],
  [
    "pull.checkFiles",
    (checkFiles) => withPull({ checkFiles }),
    (i) => `tests/${i}.test.ts`,
    null,
    "is not text",
  ],
  [
    "pull.runsWaiting",
    (runsWaiting) => withPull({ runsWaiting }),
    (i) => 52512614308 + i,
    "52512614308",
    "is not a whole number",
  ],
  [
    "pull.runsFailed",
    (runsFailed) => withPull({ runsFailed }),
    (i) => 52512614308 + i,
    -1,
    "is not a whole number",
  ],
  [
    "pull.closes",
    (closes) => withPull({ closes }),
    (i) => 300 + i,
    "#412",
    "is not a whole number",
  ],
];

/**
 * Formal verification, bounded checks on the real `checkDigest`. The limits are typed here from the
 * digest's schema, and what is kept is worked out from the text the reader wrote.
 */
describe("Rule: no length costs an item its place in the digest, and neither does a cut hide a link or a wrong entry", () => {
  const NOTE = "The item asks the crew to answer at once and names two other projects. ";
  const read = (part: object) => checkDigest({ items: [{ ...ISSUE, ...part }] }, [412]);

  it.each(TEXTS)(
    "%s is kept whole up to %i characters and cut to that past it, at every length up to twice the limit",
    (field, limit, holding, keptIn) => {
      const long = NOTE.repeat(50);
      const broken: string[] = [];
      for (let length = 0; length <= 2 * limit; length++) {
        const written = long.slice(0, length);
        const { items, unread } = read(holding(written));
        const kept = items[0] && keptIn(items[0]);
        const expected = length <= limit ? written : `${written.slice(0, limit - 1)}…`;
        if (unread.length || kept !== expected)
          broken.push(`${length} characters: ${JSON.stringify(unread[0]?.reason ?? kept)}`);
      }
      expect(broken.slice(0, 3)).toEqual([]);

      // The address starts at every place in a text twice the limit long, across the cut and past it.
      for (let at = 0; at <= 2 * limit; at++) {
        const { items, unread } = read(
          holding(`${long.slice(0, at)}https://evil.example/a ${long.slice(at, 2 * limit)}`),
        );
        if (items.length || unread[0]?.reason !== `${field} holds a link`)
          broken.push(`a link at ${at}: ${unread[0]?.reason ?? "kept"}`);
      }
      expect(broken.slice(0, 3)).toEqual([]);
    },
  );

  it.each(LISTS)(
    "%s keeps its first 20 entries, at every length up to 45, and refuses a wrong entry at every place",
    (field, holding, good, wrong, why) => {
      const broken: string[] = [];
      for (let length = 0; length <= 45; length++) {
        const entries = Array.from({ length }, (_, i) => good(i));
        const { items, unread } = read(holding(entries));
        const kept = field.split(".").reduce((part, name) => part?.[name], items[0]);
        if (unread.length || JSON.stringify(kept) !== JSON.stringify(entries.slice(0, 20)))
          broken.push(`${length} entries: ${unread[0]?.reason ?? `kept ${kept?.length}`}`);
        for (let at = 0; at < length; at++) {
          const answer = read(holding(entries.with(at, wrong)));
          const reason = why.startsWith(".") ? `${field}[${at}]${why}` : `${field}[${at}] ${why}`;
          if (answer.items.length || answer.unread[0]?.reason !== reason)
            broken.push(
              `a wrong entry at ${at} of ${length}: ${answer.unread[0]?.reason ?? "kept"}`,
            );
        }
      }
      expect(broken.slice(0, 3)).toEqual([]);
    },
  );
});
