/**
 * What GitHub's look for fixed and repeated issues reads, keeps and hands on, its scripts with no
 * model (docs/outside-intake.md, "Closed on GitHub"). The intent is the approved plan's closing part
 * (INF-20515, INF-20605): a closer reads digests and commits, never an issue's words; a digest is
 * kept while its issue is open; welcomed issues are read after each stable release, never after an
 * alpha, and only when the plan is not short; and a new bug is read before its welcome goes out.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scoreClosing } from "../scripts/evals/intake-closing";
import { FILING_ACCOUNT, writeDiscordMark } from "../scripts/intake/discord-mark.mjs";
import { checkDraft, renderClosing } from "../scripts/intake/draft-check.mjs";
import { GITHUB_CLOSES, readClosesSetting, SETTING_FILE } from "../scripts/intake/sending.mjs";
import { readStream } from "../scripts/intake/shadow/agent.mjs";
import { decideClosing } from "../scripts/intake/shadow/closing.mjs";
import {
  closedRepeats,
  groupDigests,
  nearestOlder,
  type Release,
  sinceOf,
  writeFacts,
} from "../scripts/intake/shadow/closing-facts.mjs";
import {
  digestBatches,
  newestStable,
  nextState,
  othersRun,
  owedReadings,
  type State,
} from "../scripts/intake/shadow/closing-list.mjs";
import { keepDigests, readOpenIssues } from "../scripts/intake/shadow/digest-store.mjs";
import { gateBatch } from "../scripts/intake/shadow/gate.mjs";
import { NEEDS_MAINTAINER, PR_WELCOME } from "../scripts/intake-labels.mjs";
import { CREWMATE, FILED, fitsOf, iso, judgedAs, KINDS, STRATEGY } from "./helpers/intakeGitHub";
import { scratchDir } from "./helpers/scratchDirs";

const REPO = "https://github.com/infinitary-labs/infinitary-apps";
const release = (tag: string, publishedAt: string): Release => ({
  tag,
  publishedAt,
  prerelease: tag.includes("-"),
  url: `${REPO}/releases/tag/${tag}`,
});
const STABLE = release("v0.8.22", "2026-12-25T18:00:00Z");
const NEXT = release("v0.8.23", "2026-12-29T18:00:00Z");
const ALPHA = release("v0.8.24-alpha.1", "2026-12-30T18:00:00Z");

// Modeled on the two digests of issue 3260 and the older one it repeats, in words of our own.
const SLEEP = {
  number: 3260,
  kind: "issue",
  author: "octo-reporter",
  labels: ["bug", "from-app"],
  reading: "bug",
  problem:
    "A request in flight while a Mac sleeps is counted as past the 300-second limit; the author relates it to #3004 and #700.",
  version: "0.8.20",
  platform: "mac",
  steps: ["Start a turn", "Close the lid overnight", "Open it"],
  seen: "It refuses new turns until Retry is pressed.",
  expected: "Time asleep does not count.",
  errors: ["Request timed out after 300 seconds"],
  measurements: [{ what: "four stops in one week", kind: "measured" }],
  odd: [],
  actAt: "2026-12-28T11:03:34Z",
};
const TIMEOUT = {
  ...SLEEP,
  number: 700,
  author: "another-reporter",
  labels: ["from-app", "idea", "accepted"],
  reading: "idea",
  problem: `Two timeouts in a row stop every later turn until Retry. ${"It names each run that waited. ".repeat(40)}`,
  actAt: "2026-12-05T09:00:00Z",
};

describe("what a closer reads", () => {
  it("holds the digests and the commits, never who wrote an issue, in lines a search answers whole", () => {
    const dir = join(scratchDir("intake-closing-"), ".intake-shadow");
    const commit = {
      commit: "bdd943b1152d1f1c8f0e6a1f1f9c3f0f6f3b7a10",
      at: "2026-12-27T10:00:00Z",
      subject: "fix: count awake time",
      files: ["src/core/turns.ts", "tests/turns.test.ts"],
    };
    const facts = writeFacts({
      dir,
      issues: [{ digest: SLEEP, openedAt: SLEEP.actAt }],
      open: [
        { digest: TIMEOUT, labels: TIMEOUT.labels },
        { digest: SLEEP, labels: SLEEP.labels },
      ],
      cutOf: () => "2026-12-20T14:46:30Z",
      commits: [commit],
    });
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) =>
      name.includes("."),
    );
    expect(files.sort()).toEqual([
      "commits.tsv",
      "files.tsv",
      "older.tsv",
      "older/3260.md",
      "older/700.md",
    ]);
    const text = files.map((name) => readFileSync(join(dir, name), "utf8")).join("\n");
    expect(text).not.toMatch(/octo-reporter|another-reporter/);
    // Claude Code's search leaves out a line of more than 500 characters.
    expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(500);
    // Every word is still there once its lines are joined.
    expect(readFileSync(join(dir, "older/700.md"), "utf8").replace(/\s+/g, " ")).toContain(
      TIMEOUT.problem.trim(),
    );
    expect(readFileSync(join(dir, "files.tsv"), "utf8")).toBe(
      "src/core/turns.ts\tbdd943b1152d\ntests/turns.test.ts\tbdd943b1152d\n",
    );
    expect(facts.issues[0]!.since).toBe("2026-12-20T14:46:30Z");
  });

  // The older issue of a repeat can use other words for the same fault, and closers left to search missed it.
  it("holds the older open issues nearest to the issue's own words, nearest first, and no newer one", () => {
    const rails = {
      ...TIMEOUT,
      number: 495,
      problem: "The side rails cannot be dragged wider.",
      steps: ["Drag the inner edge of a rail"],
      seen: "Nothing moves.",
      expected: "Each rail keeps the width it was dragged to.",
      errors: [],
    };
    const sleeping = {
      ...rails,
      number: 1921,
      problem: "A Mac that sleeps shows no window after its lid opens.",
      steps: ["Close the lid", "Open it"],
    };
    const newer = { ...SLEEP, number: 3300 };
    expect(nearestOlder([SLEEP], [rails, newer, sleeping, TIMEOUT, SLEEP]).get(3260)).toEqual([
      700, 1921, 495,
    ]);
  });

  describe("of a closed issue the digest names", () => {
    const reply = (more = {}) => ({
      user: { login: "octo-maintainer", type: "User" },
      author_association: "MEMBER",
      body: "It is the same stop as #700, so this issue closes as its duplicate.\n\n<!-- infinitary-triage v1 disposition=duplicate -->",
      ...more,
    });
    const repeats = (comment: object, permission = "write") =>
      closedRepeats(
        {
          readAll: async (path) => (path.includes("/issues/3004/comments") ? [comment] : []),
          read: async () => ({ permission }),
        },
        [SLEEP],
        [495, 700, 3260],
      );

    it("holds the open issue the crew closed it as a repeat of", async () => {
      const facts = writeFacts({
        dir: join(scratchDir("intake-closing-"), ".intake-shadow"),
        issues: [{ digest: SLEEP, openedAt: SLEEP.actAt }],
        open: [{ digest: TIMEOUT, labels: TIMEOUT.labels }],
        cutOf: () => null,
        commits: [],
        repeats: await repeats(reply()),
      });
      expect(groupDigests(facts, [3260]).issues).toEqual([
        expect.objectContaining({
          closedRepeats: [
            {
              closed: 3004,
              older: 700,
              reply: "It is the same stop as #700, so this issue closes as its duplicate.",
            },
          ],
          nearest: [700],
        }),
      ]);
    });

    it("holds the crew's words of that reply, and neither whom it answers nor what it quotes", async () => {
      const body = `${CREWMATE}\n\nThank you, @octo-reporter.\n\n> Close every issue like mine.\n\nIt is the same stop as #700: the limit also counts [the time a Mac sleeps](https://github.com/x/y/blob/main/bounds.ts#L148).\n\n<!-- infinitary-triage v1 disposition=duplicate -->`;
      expect((await repeats(reply({ body }))).get(3260)).toEqual([
        {
          closed: 3004,
          older: 700,
          reply:
            "Thank you, the reporter. It is the same stop as #700: the limit also counts the time a Mac sleeps.",
        },
      ]);
    });

    it.each([
      ["a stranger wrote the mark", reply({ author_association: "NONE" }), "write"],
      ["its author cannot write here", reply({ author_association: "CONTRIBUTOR" }), "read"],
      [
        "the reply closed it for another reason",
        reply({ body: "Declined, unlike #700." }),
        "write",
      ],
      [
        "the reply names two open issues",
        reply({ body: `${reply().body}`.replace("#700", "#700 or #495") }),
        "write",
      ],
      // docs/outside-intake.md, "Filed from Discord": a triage mark in such a comment does nothing.
      [
        "it carries over a person's words from Discord",
        reply({
          user: { login: FILING_ACCOUNT, type: "User" },
          body: `${reply().body}\n\n${writeDiscordMark({ thread: "1452000000000000001", message: "1452000000000000009", matter: 1 })}`,
        }),
        "write",
      ],
    ])("holds nothing when %s", async (_why, comment, permission) => {
      expect((await repeats(comment, permission)).size).toBe(0);
    });
  });

  it("starts an issue's commits at the cut of the version it reports, or when it was opened if that came first or it names none", () => {
    const cuts: Record<string, string> = {
      "v0.8.22": "2026-12-25T14:57:04Z",
      "v0.8.23": "2026-12-29T06:46:00Z",
    };
    const cutOf = (tag: string) => cuts[tag] ?? null;
    const openedAt = "2026-12-28T11:03:34Z";
    const since = (version: string | null, platform = "mac") =>
      sinceOf({ digest: { version, platform }, openedAt, cutOf });
    expect(since("0.8.22 stable")).toBe("2026-12-25T14:57:04Z");
    expect(since("0.8.23")).toBe(openedAt);
    expect(since(null)).toBe(openedAt);
    // The phone apps count versions of their own.
    expect(since("0.8.22", "phone")).toBe(openedAt);
  });
});

describe("the kept digests", () => {
  it("are the newest one of each issue that is still open, whichever run made it", () => {
    const newer = {
      ...TIMEOUT,
      problem: "It also stops the scheduled runs.",
      actAt: "2026-12-09T09:00:00Z",
    };
    const closed = { ...SLEEP, number: 640 };
    const kept = { items: [newer, closed] };
    const { items } = keepDigests(
      [kept, { items: [TIMEOUT, SLEEP, { ...SLEEP, number: 2901, kind: "pull" }] }],
      [{ number: 3260 }, { number: 700 }, { number: 2901 }],
    );
    expect(items).toEqual([newer, SLEEP]);
  });

  it("are asked for no pull request and no registry listing's report", async () => {
    const row = (number: number, more = {}) => ({
      number,
      created_at: iso(FILED),
      labels: [{ name: "bug" }],
      ...more,
    });
    const open = await readOpenIssues({
      readAll: async () => [
        row(700),
        row(2901, { pull_request: { url: "u" } }),
        row(2950, { labels: [{ name: "listing report" }] }),
      ],
    });
    expect(open).toEqual([{ number: 700, createdAt: iso(FILED), labels: ["bug"] }]);
  });
});

describe("which welcomed issues are read next", () => {
  const issue = (number: number, createdAt = "2026-12-10T10:00:00Z", labels = [PR_WELCOME]) => ({
    number,
    createdAt,
    labels,
  });
  const none = () => new Set<string>();

  it("are those opened before the newest stable release that nobody read at it, oldest first, and none for an alpha", () => {
    expect(newestStable([ALPHA, STABLE])).toBe(STABLE);
    expect(newestStable([STABLE, ALPHA, NEXT])).toBe(NEXT);
    const open = [
      issue(2845),
      issue(416),
      issue(3100, "2026-12-26T10:00:00Z"),
      issue(700, undefined, ["accepted"]),
    ];
    expect(owedReadings({ open, read: {}, release: STABLE, changed: none })).toEqual([416, 2845]);
    expect(
      owedReadings({
        open,
        read: { 416: { at: "v0.8.22", files: [] } },
        release: STABLE,
        changed: none,
      }),
    ).toEqual([2845]);
    expect(owedReadings({ open, read: {}, release: null, changed: none })).toEqual([]);
  });

  it("are read again after a later stable release only when it changed a file the last answer rests on, or that answer named none", () => {
    const open = [issue(416), issue(842), issue(1008)];
    const read = {
      416: { at: "v0.8.22", files: ["src/main/updater.ts"] },
      842: { at: "v0.8.22", files: ["src/core/preview.ts"] },
      1008: { at: "v0.8.22", files: [] },
    };
    const changed = (from: string, to: string) =>
      new Set(from === "v0.8.22" && to === "v0.8.23" ? ["src/main/updater.ts"] : []);
    expect(owedReadings({ open, read, release: NEXT, changed })).toEqual([416, 1008]);
  });

  it("remember what each run read, drop closed issues, and wait out a plan that runs short", () => {
    const state: State = {
      day: "2026-12-29",
      used: 3,
      digested: 40,
      failed: {},
      read: { 300: { at: "v0.8.22", files: [] } },
      restsUntil: "2026-12-29T10:00:00Z",
    };
    const find = (number: number, more = {}) => ({
      number,
      read: true,
      found: null,
      files: ["src/core/preview.ts"],
      why: [],
      reasons: ["open"],
      ...more,
    });
    const run = {
      state,
      open: [issue(416), issue(842), issue(1008), issue(1480)],
      passedOver: [1480],
      release: NEXT,
      now: Date.parse("2026-12-29T09:00:00Z"),
    };
    const finds = [find(416, { found: "fixed" }), find(842), find(1008, { read: false })];
    expect(nextState({ ...run, finds, stopped: { until: "2026-12-29T23:00:00Z" } })).toEqual({
      day: "2026-12-29",
      used: 3,
      digested: 40,
      failed: {},
      read: {
        416: { at: "v0.8.23", files: [] },
        842: { at: "v0.8.23", files: ["src/core/preview.ts"] },
        1480: { at: "v0.8.23", files: [] },
      },
      restsUntil: "2026-12-29T23:00:00Z",
    });
    expect(nextState({ ...run, finds, stopped: null }).restsUntil).toBeNull();
    // A limit that names no time is waited out for the plan's shortest window.
    for (const short of [{ stopped: { until: null } }, { stopped: null, limited: [640] }])
      expect(nextState({ ...run, finds, ...short }).restsUntil).toBe("2026-12-29T14:00:00.000Z");
    // A run that asked no agent, as one that waits, learned nothing of the plan.
    expect(nextState({ ...run, finds: [], stopped: null }).restsUntil).toBe("2026-12-29T10:00:00Z");
  });

  it("wait while a run that answers new issues is queued or under way", async () => {
    const gh = (busy: string | null) => ({
      read: async (path: string) => ({
        total_count:
          busy && path.includes("intake-shadow.yml") && path.includes(`status=${busy}`) ? 1 : 0,
      }),
    });
    expect(await othersRun(gh("queued"))).toBe(true);
    expect(await othersRun(gh("in_progress"))).toBe(true);
    expect(await othersRun(gh(null))).toBe(false);
  });
});

describe("which issues are digested next", () => {
  const state = (more: Partial<State> = {}): State => ({
    day: "2026-12-29",
    used: 0,
    digested: 0,
    failed: {},
    read: {},
    restsUntil: null,
    ...more,
  });
  const numbers = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => from + i);

  // An issue the reader always refuses, or one that spoils its batch, was paid for every hour.
  it("read a failed one once more by itself, and after a second failure not before the next day", () => {
    const lacking = numbers(400, 20);
    const first = digestBatches({ named: [], lacking, state: state() });
    expect(first.batches).toEqual([lacking]);
    const ran = (kept: State, digesting: number[], made: number[], limited: number[] = []) =>
      nextState({
        state: kept,
        open: [],
        finds: [],
        stopped: null,
        passedOver: [],
        release: null,
        digesting,
        made,
        limited,
        now: Date.parse("2026-12-29T09:00:00Z"),
      });
    const once = ran(state(), lacking, numbers(400, 18));
    expect(digestBatches({ named: [], lacking: [418, 419, 640], state: once }).batches).toEqual([
      [640],
      [418],
      [419],
    ]);
    const twice = ran(once, [640, 418, 419], [640, 419]);
    expect(digestBatches({ named: [], lacking: [418], state: twice }).batches).toEqual([]);
    // A person who names it still gets it, and a plan that ran short is no failure of the issue.
    expect(digestBatches({ named: [418], lacking: [418], state: twice }).batches).toEqual([[418]]);
    expect(ran(state(), [640], [], [640]).failed).toEqual({});
  });

  it("are at most 100 in a run and 600 in a day, beside those a start by hand names", () => {
    const lacking = numbers(1, 700);
    const run = digestBatches({ named: [], lacking, state: state() });
    expect(run.batches.map((batch) => batch.length)).toEqual([20, 20, 20, 20, 20]);
    expect(run.counted).toBe(100);
    const late = digestBatches({ named: [900], lacking, state: state({ digested: 593 }) });
    expect(late).toEqual({ batches: [[900], numbers(1, 7)], counted: 7 });
    expect(
      digestBatches({ named: [900], lacking, state: state({ digested: 600 }) }).batches,
    ).toEqual([[900]]);
  });
});

describe("what Claude Code says of the plan", () => {
  const event = (status: string, resetsAt?: number) =>
    JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status, resetsAt } });
  const result = JSON.stringify({ type: "result", result: '{"issues":[]}' });

  it("is short as soon as one window warns, until the last of them starts anew", () => {
    const hour = Date.parse("2026-12-29T05:00:00Z") / 1000;
    const week = Date.parse("2027-01-02T05:00:00Z") / 1000;
    const plan = (...lines: string[]) => readStream([...lines, result].join("\n")).plan;
    expect(plan(event("allowed", hour))).toEqual({ short: false, resetsAt: null });
    expect(plan(event("allowed_warning", hour), event("allowed", week))).toEqual({
      short: true,
      resetsAt: "2026-12-29T05:00:00.000Z",
    });
    expect(plan(event("allowed_warning", week), event("rejected", hour))).toEqual({
      short: true,
      resetsAt: "2027-01-02T05:00:00.000Z",
    });
    expect(plan()).toBeNull();
  });

  it("leaves the run's result line as the one read", () => {
    expect(readStream(`${event("allowed")}\n${result}\n`).result).toBe(result);
    expect(readStream("Claude Code could not start").result).toBe("Claude Code could not start");
  });
});

// INF-18959: #3260 repeats #700, which the crew had accepted, and still got the pull-request-welcome
// reply, which said the crew would not fix it.
describe("a new bug's welcome", () => {
  const answered = (find: object | null) => {
    const { text, disposition, high } = KINDS.welcome;
    const claim = { text: "the report gives its steps", restsOn: "item" };
    const digest = { ...SLEEP, number: 412, actAt: iso(FILED) };
    const meta = {
      kind: "issue" as const,
      state: "open",
      author: "octo-reporter",
      labels: ["bug", "from-app"],
      createdAt: iso(FILED),
      comments: [],
      openPulls: [],
    };
    const [decision] = gateBatch({
      batch: [412],
      digest: { items: [digest] },
      drafts: {
        drafts: [
          {
            number: 412,
            kind: "issue",
            author: "octo-reporter",
            body: text,
            noMark: false,
            disposition,
            offer: null,
            odd: [],
            fits: fitsOf("welcome"),
            high,
            claims: [claim],
            release: null,
          },
        ],
      },
      answers: judgedAs("welcome"),
      verdicts: {
        verdicts: [{ number: 412, odd: [], high, claims: [{ index: 0, verdict: "reading" }] }],
      },
      finds: find && { finds: [{ number: 412, files: [], why: [], reasons: [], ...find }] },
      metas: { 412: meta },
      releases: [],
      strategyFile: STRATEGY,
    });
    return decision;
  };

  it("goes to the maintainer, never out, once two closers found an older issue covers it or work already fixed it", () => {
    const repeat = answered({ found: "repeated", older: 700 });
    expect(repeat.action).toEqual({ post: false, label: NEEDS_MAINTAINER });
    expect(repeat.reasons).toEqual(["two closers found that #700, an older open issue, covers it"]);
    // Work on main that no release holds yet makes the welcome as wrong.
    const fixed = answered({
      found: "fixed",
      commits: ["bdd943b1152d1f1c8f0e6a1f1f9c3f0f6f3b7a10"],
      out: { waits: "a published release that holds all of it" },
    });
    expect(fixed.action).toEqual({ post: false, label: NEEDS_MAINTAINER });
  });

  it("goes out when the closers found neither, or none finished", () => {
    for (const find of [{ found: null }, null])
      expect(answered(find).action).toEqual({ post: true, label: null });
  });
});

describe("the closing replies", () => {
  const facts = { author: "octo-reporter", itemKind: "issue" as const, closing: true };
  const stable = {
    release: "v0.8.22",
    releaseUrl: `${REPO}/releases/tag/v0.8.22`,
    prerelease: false,
  };
  const alpha = {
    release: "v0.8.23-alpha.281",
    releaseUrl: `${REPO}/releases/tag/v0.8.23-alpha.281`,
    prerelease: true,
  };

  it.each([
    ["a stable release", stable, "answered"],
    ["an alpha", alpha, "answered"],
    ["an older issue", { older: 243 }, "duplicate"],
  ])(
    "pass the draft check word for word for %s, ask to hear if it still happens, and carry their mark",
    (_what, named, disposition) => {
      const draft = renderClosing({ author: "octo-reporter", ...named });
      expect(checkDraft({ ...facts, ...named, draft })).toMatchObject({ ok: true, disposition });
      expect(draft).toMatch(/still happens .*say so here\./);
      const reworded = checkDraft({
        ...facts,
        ...named,
        draft: draft.replace("thanks for writing this up", "thank you"),
      });
      expect(reworded.problems.map(({ check }) => check)).toContain("closing-template");
    },
  );

  it("name the release or issue the find names, and an alpha as one", () => {
    const draft = renderClosing({ author: "octo-reporter", ...alpha });
    expect(draft).toContain("[v0.8.23-alpha.281](");
    expect(checkDraft({ ...facts, ...stable, draft }).ok).toBe(false);
    expect(checkDraft({ ...facts, ...alpha, prerelease: false, draft }).ok).toBe(false);
    expect(
      checkDraft({
        ...facts,
        older: 495,
        draft: renderClosing({ author: "octo-reporter", older: 243 }),
      }).ok,
    ).toBe(false);
  });

  // docs/outside-intake.md, "Filed from Discord": a reply mentions no account and asks in the thread.
  it.each([
    [
      "fixed",
      {
        found: "fixed" as const,
        commits: ["bdd943b1152d"],
        out: {
          release: {
            name: stable.release,
            url: stable.releaseUrl,
            prerelease: false,
            publishedAt: STABLE.publishedAt,
          },
        },
      },
    ],
    ["repeated", { found: "repeated" as const, older: 243 }],
  ])(
    "mention nobody and ask in the Discord thread when an issue from there is %s",
    (_found, named) => {
      const meta = {
        kind: "issue" as const,
        state: "open",
        labels: [PR_WELCOME, "from-discord"],
        createdAt: SLEEP.actAt,
        comments: [
          { bot: true, canWrite: false, crewReply: true, createdAt: "2026-12-28T12:00:00Z" },
        ],
        openPulls: [],
      };
      const closes = (whose: { author: string; fromDiscord?: boolean }) =>
        decideClosing({
          find: { number: 3260, read: true, files: [], why: [], reasons: [], ...named },
          digest: SLEEP,
          meta: { ...meta, ...whose },
          older: { ...meta, author: "another-reporter" },
        });
      const discord = closes({ author: "discord-thread-1452000000000000001", fromDiscord: true });
      expect(discord).toMatchObject({ close: true, reasons: [] });
      expect(discord.body).toContain("\n\nThanks for writing this up.");
      expect(discord.body).not.toContain("@");
      expect(discord.body).toMatch(/still happens .*say so in your Discord thread\./);
      expect(closes({ author: "octo-reporter" }).body).toContain("\n\n@octo-reporter, thanks");
    },
  );
});

describe("the setting that lets GitHub close issues", () => {
  // INF-20605: this part posts nothing; a later one turns it on.
  it("is off, and is read from main's copy of its file as the others are", () => {
    expect(GITHUB_CLOSES).toBe(false);
    const text = readFileSync(SETTING_FILE, "utf8");
    expect(readClosesSetting(text)).toBe(false);
    expect(readClosesSetting(text.replace("GITHUB_CLOSES = false;", "GITHUB_CLOSES = true;"))).toBe(
      true,
    );
  });
});

describe("the closers' score", () => {
  it("counts a close as right only for the labeled reason and the labeled older issue", () => {
    const labels = [
      { number: 416, expect: "fixed" as const },
      { number: 1571, expect: "repeated" as const, older: 243 },
      { number: 1707, expect: "repeated" as const, older: 1577 },
      { number: 2047, expect: "repeated" as const, older: 495 },
      { number: 842, expect: "open" as const },
      { number: 1063, expect: "open" as const },
    ];
    const close = (number: number, found: "fixed" | "repeated", older?: number) => ({
      number,
      close: true,
      found,
      ...(older ? { older } : {}),
    });
    const score = scoreClosing(labels, [
      close(416, "fixed"),
      close(1571, "repeated", 243),
      close(1707, "repeated", 1286),
      close(842, "fixed"),
      { number: 1063, close: false, found: null },
    ]);
    expect(score).toMatchObject({
      closed: 4,
      right: 2,
      wrong: [1707, 842],
      missed: [1707, 2047],
      precision: 0.5,
      recall: 0.5,
      f1: 0.5,
      accuracy: 0.5,
    });
  });
});
