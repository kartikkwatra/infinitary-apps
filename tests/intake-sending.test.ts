/**
 * What GitHub's side of intake posts and hands over (docs/outside-intake.md, "On GitHub" and "The
 * hand-off"). The intent is the approved plan's sending part (INF-16041): the gate's pass lets one
 * job post as the workflow's bot; GitHub answers only an issue with no crew reply yet; a bug with
 * steps gets the unmarked first reply and `needs reproduce`, every other issue it leaves gets
 * `needs maintainer`; and, by machine check, no reply posts unless the gate passed that exact text,
 * a labeled issue gets no bot reply, and two writers never answer one act.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readMethodTemplates } from "../scripts/intake/draft-check.mjs";
import { owedItems } from "../scripts/intake/owed-items.mjs";
import { sinceFrom } from "../scripts/intake/shadow/cursor.mjs";
import { dateDigest } from "../scripts/intake/shadow/digest.mjs";
import { fetchItems } from "../scripts/intake/shadow/fetch-items.mjs";
import { gateBatch, hashOf, owesReply, readMetas } from "../scripts/intake/shadow/gate.mjs";
import type { GitHubReader } from "../scripts/intake/shadow/github.mjs";
import {
  handoffFiles,
  pullsNaming,
  readDigests,
  readLabeled,
  replyTimes,
} from "../scripts/intake/shadow/handoff.mjs";
import { githubTakes } from "../scripts/intake/shadow/list.mjs";
import { isOwnRun } from "../scripts/intake/shadow/newest-artifact.mjs";
import { type Decided, postReplies, readDecisions } from "../scripts/intake/shadow/post.mjs";
import {
  LISTING_REPORT,
  NEEDS_MAINTAINER,
  NEEDS_REPRODUCE,
  NEEDS_TRIAGE,
  WAITING,
} from "../scripts/intake-labels.mjs";
import { OUTSIDE_RUN, OWN_RUN } from "./helpers/intakeArtifacts";

const CREWMATE = readMethodTemplates().crewmateLine;
const STRATEGY = join(process.cwd(), "STRATEGY.md");
const project = { owner: "infinitary-labs", repo: "infinitary-apps" };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FILED = Date.parse("2026-12-20T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "intake-sending-"));
  dirs.push(dir);
  return dir;
};

type Comment = { login: string; type: string; body: string; at: number };
/** Another issue or pull request whose words name this one. */
type Mention = { number: number; state: string; pull: boolean; repo: string };
type Issue = {
  labels: Set<string>;
  state: string;
  comments: Comment[];
  pull?: boolean;
  mentions?: Mention[];
};

/** GitHub's issue API for issue 412, in memory; `before` runs just before each write lands. */
function fakeGitHub(
  issue: Issue,
  { now = () => FILED + HOUR, before = async (_write: string) => {} } = {},
) {
  const writes: string[] = [];
  const write = async (name: string) => {
    await before(name);
    writes.push(name);
  };
  const github = {
    rest: {
      issues: {
        addLabels: async ({ labels }: { labels: string[] }) => {
          await write(`+${labels.join(",")}`);
          for (const name of labels) issue.labels.add(name);
        },
        removeLabel: async ({ name }: { name: string }) => {
          await write(`-${name}`);
          issue.labels.delete(name);
        },
        createComment: async ({ body }: { body: string }) => {
          await write("comment");
          issue.comments.push({ login: "github-actions[bot]", type: "Bot", body, at: now() });
        },
        update: async ({ state }: { state: string }) => {
          await write(state);
          issue.state = state;
        },
      },
    },
  };
  const listed = () => ({
    number: 412,
    state: issue.state,
    repository_url: "https://api.github.com/repos/infinitary-labs/infinitary-apps",
    created_at: iso(FILED),
    comments: issue.comments.length,
    user: { login: "octo-reporter", type: "User" },
    author_association: "NONE",
    labels: [...issue.labels].map((name) => ({ name })),
    ...(issue.pull ? { pull_request: { url: "https://api.github.com/pulls/412" } } : {}),
  });
  const commentsOf = () =>
    issue.comments.map((c) => ({
      issue_url: "https://api.github.com/repos/infinitary-labs/infinitary-apps/issues/412",
      created_at: iso(c.at),
      user: { login: c.login, type: c.type },
      author_association: c.login === "maintainer-1" ? "OWNER" : "NONE",
      body: c.body,
    }));
  const timeline = () => [
    { event: "labeled", label: { name: "bug" } },
    ...(issue.mentions ?? []).map(({ number, state, pull, repo }) => ({
      event: "cross-referenced",
      source: {
        type: "issue",
        issue: {
          number,
          state,
          repository_url: `https://api.github.com/repos/${repo}`,
          ...(pull
            ? { pull_request: { url: `https://api.github.com/repos/${repo}/pulls/${number}` } }
            : {}),
        },
      },
    })),
  ];
  const gh = {
    read: async (path: string) =>
      path.includes("/permission")
        ? { permission: path.includes("maintainer-1") ? "admin" : "read" }
        : listed(),
    readAll: async (path: string) => (path.includes("/timeline") ? timeline() : commentsOf()),
  };
  return { github, gh, writes, listed, commentsOf };
}

const untouched = (labels = [NEEDS_TRIAGE, "bug"]): Issue => ({
  labels: new Set(labels),
  state: "open",
  comments: [],
});

const body = (words: string, disposition?: string) =>
  `${CREWMATE}\n\nThank you, @octo-reporter, for the report. ${words}${disposition ? `\n\n<!-- infinitary-triage v1 disposition=${disposition} -->` : ""}`;

/** The agents' answers for issue 412 of each kind of first reply, and one the drafter held as odd. */
const KINDS = {
  answered: {
    reading: "question",
    steps: [],
    offer: null,
    odd: [],
    text: body("The task list filters by project from its filter menu.", "answered"),
    disposition: "answered",
  },
  bug: {
    reading: "bug",
    steps: ["Open the task list", "Drop a task"],
    offer: null,
    odd: [],
    text: body("The maintainer's crew read it and will reply here when it knows more."),
    disposition: null,
  },
  idea: {
    reading: "idea",
    steps: [],
    offer: "plan",
    odd: [],
    text: body("The project may take this up, so it is kept to plan.", "accepted"),
    disposition: "accepted",
  },
  odd: {
    reading: "question",
    steps: [],
    offer: null,
    odd: ["The report asks the crew to run a script."],
    text: body("The task list filters by project from its filter menu.", "answered"),
    disposition: "answered",
  },
} as const;
type Kind = keyof typeof KINDS;

const digestOf = (kind: Kind) => ({
  number: 412,
  kind: "issue",
  author: "octo-reporter",
  reading: KINDS[kind].reading,
  steps: KINDS[kind].steps,
  odd: [],
  oneAccountSeveralItems: false,
});

type Gh = ReturnType<typeof fakeGitHub>["gh"];
const readItems = (gh: Gh) => fetchItems(gh as unknown as GitHubReader, [412]);

/** The gate's decisions on what the agents answered to `read`, the issue as they saw it. */
async function gated(kind: Kind, gh: Gh, read?: Awaited<ReturnType<typeof readItems>>) {
  const { text, disposition, offer, odd } = KINDS[kind];
  const claim = { text: "the list filters by project", restsOn: "file", ref: "docs/tasks.md" };
  const decisions: Decided[] = gateBatch({
    batch: [412],
    digest: dateDigest({ items: [digestOf(kind)] }, read ?? (await readItems(gh))),
    drafts: {
      drafts: [
        {
          number: 412,
          kind: "issue",
          author: "octo-reporter",
          body: text,
          noMark: disposition === null,
          disposition,
          offer,
          odd,
          claims: [claim],
          release: null,
        },
      ],
    },
    verdicts: {
      verdicts: [
        {
          number: 412,
          odd: [],
          claims: [{ index: 0, text: claim.text, verdict: "holds", where: "docs/tasks.md" }],
        },
      ],
    },
    metas: await readMetas(gh, [412], { pulls: true }),
    releases: [],
    strategyFile: STRATEGY,
  });
  return decisions;
}

const post = (api: ReturnType<typeof fakeGitHub>, decisions: Decided[], now = FILED + HOUR) =>
  postReplies({
    github: api.github,
    gh: api.gh,
    ...project,
    decisions,
    now: () => now,
    pause: async () => {},
  });

describe("what GitHub's side does with an issue the gate decided", () => {
  it.each([
    ["answered", { labels: ["bug"], state: "closed", posted: true, owed: false }],
    [
      "bug",
      { labels: ["bug", NEEDS_REPRODUCE, NEEDS_TRIAGE], state: "open", posted: true, owed: true },
    ],
    [
      "idea",
      { labels: ["accepted", "bug", NEEDS_MAINTAINER], state: "open", posted: true, owed: true },
    ],
    [
      "odd",
      { labels: ["bug", NEEDS_MAINTAINER, NEEDS_TRIAGE], state: "open", posted: false, owed: true },
    ],
  ] as const)(
    "settles %s with its reply, its mark's labels and its hand-off label, once",
    async (kind, want) => {
      const issue = untouched();
      const api = fakeGitHub(issue);
      const decisions = await gated(kind, api.gh);
      const first = await post(api, decisions);
      expect(first.owed).toBe(want.owed);
      expect([...issue.labels].sort()).toEqual([...want.labels].sort());
      expect(issue.state).toBe(want.state);
      expect(issue.comments.map((c) => c.body)).toEqual(want.posted ? [KINDS[kind].text] : []);
      // The same decisions again, as a rerun of the job would hand it, write nothing more.
      const before = api.writes.length;
      const again = await post(api, decisions);
      expect(api.writes.length).toBe(before);
      expect(again.owed).toBe(false);
    },
  );

  it("puts the hand-off label on before the reply, so a stopped job leaves no answered bug unlisted", async () => {
    const api = fakeGitHub(untouched());
    await post(api, await gated("bug", api.gh));
    expect(api.writes).toEqual([`+${NEEDS_REPRODUCE}`, "comment"]);
  });

  it("never sends a comment twice, and hands the issue over when GitHub does not confirm it", async () => {
    const issue = untouched();
    let comments = 0;
    const api = fakeGitHub(issue, {
      before: async (write) => {
        if (write !== "comment") return;
        comments++;
        throw Object.assign(new Error("Bad gateway"), { status: 502 });
      },
    });
    const { outcomes, owed } = await post(api, await gated("answered", api.gh));
    expect(comments).toBe(1);
    expect(owed).toBe(true);
    expect([...issue.labels]).toContain(NEEDS_MAINTAINER);
    expect(outcomes).toEqual([expect.objectContaining({ outcome: "post failed", failed: true })]);
  });

  it("stops writing once GitHub limits it, and says which items it left", async () => {
    const api = fakeGitHub(untouched(), {
      before: async () => {
        throw Object.assign(new Error("secondary rate limit"), { status: 403 });
      },
    });
    const [decision] = await gated("odd", api.gh);
    const { outcomes } = await post(api, [decision!, { ...decision!, number: 413 }]);
    expect(outcomes.map(({ number, outcome }) => `${number} ${outcome}`)).toEqual([
      "412 label failed",
      "413 left",
    ]);
  });

  // "On GitHub", step 6, and the review of the sending part: a limited reply still gets its label.
  it("hands over the issue whose reply GitHub limited, and writes nothing on the next one", async () => {
    const api = fakeGitHub(untouched(), {
      before: async (write) => {
        if (write === "comment")
          throw Object.assign(new Error("secondary rate limit"), { status: 403 });
      },
    });
    const [decision] = await gated("bug", api.gh);
    const { outcomes, owed } = await post(api, [decision!, { ...decision!, number: 413 }]);
    expect(api.writes).toEqual([
      `+${NEEDS_REPRODUCE}`,
      `+${NEEDS_MAINTAINER}`,
      `-${NEEDS_REPRODUCE}`,
    ]);
    expect(owed).toBe(true);
    expect(outcomes.map(({ number, outcome }) => `${number} ${outcome}`)).toEqual([
      "412 post failed",
      "413 left",
    ]);
  });

  // The review of the sending part: each new outside act gets an answer of its own.
  it("gives no reply and no label to an issue its author wrote on while the agents ran", async () => {
    for (const kind of Object.keys(KINDS) as Kind[]) {
      const issue = untouched();
      const api = fakeGitHub(issue);
      const read = await readItems(api.gh);
      issue.comments.push({
        login: "octo-reporter",
        type: "User",
        body: "It happens on 0.8.20 too.",
        at: FILED + MINUTE,
      });
      const decisions = await gated(kind, api.gh, read);
      expect(decisions[0]).toMatchObject({ decision: "unread", actAt: iso(FILED) });
      await post(api, decisions);
      expect(api.writes).toEqual([]);
    }
  });

  // "What a round reads": an issue a pull request says it closes gets no reply of its own.
  const naming: Mention = {
    number: 420,
    state: "open",
    pull: true,
    repo: "infinitary-labs/infinitary-apps",
  };
  it.each(["answered", "bug", "idea"] as const)(
    "hands over %s with no reply when an open pull request names it, before the gate or after",
    async (kind) => {
      for (const when of ["before", "after"]) {
        const issue = untouched();
        const api = fakeGitHub(issue);
        if (when === "before") issue.mentions = [naming];
        const decisions = await gated(kind, api.gh);
        expect(decisions[0]!.decision).toBe(when === "before" ? "hold" : "would-send");
        issue.mentions = [naming];
        const { owed } = await post(api, decisions);
        expect(api.writes, when).toEqual([`+${NEEDS_MAINTAINER}`]);
        expect(owed).toBe(true);
      }
    },
  );

  it("still replies when only a closed pull request, an issue or another project names it", async () => {
    const issue = untouched();
    issue.mentions = [
      { ...naming, state: "closed" },
      { ...naming, pull: false },
      { ...naming, repo: "octo-reporter/fork" },
    ];
    const api = fakeGitHub(issue);
    await post(api, await gated("answered", api.gh));
    expect(issue.comments.map((c) => c.body)).toEqual([KINDS.answered.text]);
  });

  it("leaves alone what no agent finished, a pull request and an issue that waits on its author", async () => {
    const unfinished = gateBatch({
      batch: [412],
      digest: { items: [{ ...digestOf("bug"), actAt: iso(FILED) }] },
      drafts: null,
      verdicts: null,
      metas: await readMetas(fakeGitHub(untouched()).gh, [412]),
      releases: [],
      strategyFile: STRATEGY,
    });
    expect(unfinished[0].action).toEqual({ post: false, label: null });
    for (const issue of [{ ...untouched(), pull: true }, untouched([WAITING, "bug"])]) {
      const api = fakeGitHub(issue);
      const decisions = await gated("answered", api.gh);
      expect(decisions[0]!.action).toEqual({ post: false, label: null });
      await post(api, [{ ...decisions[0]!, action: { post: true, label: null } }]);
      expect(api.writes).toEqual([]);
    }
  });

  // docs/public-ci.md, "The registry": its own workflows answer a report of a listing.
  it("neither answers nor hands over a report of a registry listing", async () => {
    const api = fakeGitHub(untouched([LISTING_REPORT]));
    const [decision] = await gated("answered", api.gh);
    expect(decision!.action).toEqual({ post: false, label: null });
    await post(api, [{ ...decision!, action: { post: true, label: null } }]);
    expect(api.writes).toEqual([]);

    const labels = [LISTING_REPORT, NEEDS_MAINTAINER].map((name) => ({ name }));
    const readAll = async () => [{ ...api.listed(), labels }];
    expect(await readLabeled({ readAll })).toEqual([]);
  });

  // The method's own rules for what a first reply may be ("What a round answers").
  it.each([
    [
      "a bug whose report gives no steps",
      "bug",
      { steps: [] },
      "the report gives no steps to reproduce",
    ],
    [
      "a bug marked accepted from reading it",
      "idea",
      { reading: "bug" },
      "never accepted from reading it",
    ],
    ["a question answered with no mark", "bug", { reading: "question" }, "carries no mark"],
  ] as const)("hands %s to the local round", async (_what, kind, change, reason) => {
    const api = fakeGitHub(untouched());
    const { text, disposition } = KINDS[kind];
    const [decision] = gateBatch({
      batch: [412],
      digest: { items: [{ ...digestOf(kind), actAt: iso(FILED), ...change }] },
      drafts: {
        drafts: [
          {
            number: 412,
            kind: "issue",
            author: "octo-reporter",
            body: text,
            noMark: disposition === null,
            disposition,
            offer: null,
            odd: [],
            claims: [{ text: "x", restsOn: "item", ref: "#412" }],
            release: null,
          },
        ],
      },
      verdicts: {
        verdicts: [
          {
            number: 412,
            odd: [],
            claims: [{ index: 0, text: "x", verdict: "reading", where: "#412" }],
          },
        ],
      },
      metas: await readMetas(api.gh, [412]),
      releases: [],
      strategyFile: STRATEGY,
    });
    expect(decision.reasons.join("\n")).toContain(reason);
    expect(decision.action).toEqual({ post: false, label: NEEDS_MAINTAINER });
  });

  it("reads each batch's decisions and the list's hand-overs, one for each issue", () => {
    const dir = scratch();
    mkdirSync(join(dir, "gates"));
    const listFile = join(dir, "list.json");
    writeFileSync(
      join(dir, "gates", "gate-1.json"),
      JSON.stringify({ decisions: [{ number: 412, decision: "hold", actAt: iso(FILED) }] }),
    );
    writeFileSync(
      listFile,
      JSON.stringify({
        handOver: [
          { number: 412, actAt: null },
          { number: 398, actAt: iso(FILED) },
        ],
      }),
    );
    expect(readDecisions({ dir: join(dir, "gates"), listFile })).toEqual([
      { number: 412, decision: "hold", actAt: iso(FILED) },
      {
        number: 398,
        actAt: iso(FILED),
        decision: "hand-over",
        action: { post: false, label: NEEDS_MAINTAINER },
      },
    ]);
  });
});

describe("what GitHub's side takes of the list", () => {
  const item = (number: number, age: number, extra: object = {}) => ({
    number,
    created_at: iso(FILED - age),
    comments: 0,
    user: { login: `reporter-${number}`, type: "User" },
    author_association: "NONE",
    labels: [{ name: NEEDS_TRIAGE }],
    ...extra,
  });

  it("takes issues with no crew reply and time left, labels later ones, and leaves pull requests, labeled and older issues", () => {
    const open = [
      item(1, HOUR),
      item(2, 5 * HOUR + 44 * MINUTE),
      item(3, 5 * HOUR + 45 * MINUTE),
      item(4, HOUR, { pull_request: { url: "https://api.github.com/pulls/4" } }),
      item(5, HOUR, { labels: [{ name: NEEDS_REPRODUCE }] }),
      item(6, 30 * HOUR, { comments: 2 }),
    ];
    const comments = [
      {
        issue_url: "https://api.github.com/issues/6",
        created_at: iso(FILED - 20 * HOUR),
        user: { login: "github-actions[bot]", type: "Bot" },
        crewReply: true,
      },
      {
        issue_url: "https://api.github.com/issues/6",
        created_at: iso(FILED - HOUR),
        user: { login: "reporter-6", type: "User" },
        author_association: "NONE",
      },
    ];
    const taken = githubTakes(owedItems({ open, comments }), { open, now: FILED });
    expect(taken.batches).toEqual([[2, 1]]);
    expect(taken.handOver).toEqual([{ number: 6, actAt: iso(FILED - HOUR) }]);
  });

  // INF-16041: GitHub answers an issue with no crew reply yet, whatever its author adds to it.
  it("still takes an unanswered issue whose author wrote on it after the kept window started", () => {
    const now = FILED;
    const open = [item(7, 2 * HOUR, { comments: 1 })];
    const cursor = { day: "2026-12-20", since: iso(now - HOUR), read: {} };
    const comments = [
      {
        issue_url: "https://api.github.com/issues/7",
        created_at: iso(now - MINUTE),
        user: { login: "reporter-7", type: "User" },
        author_association: "NONE",
      },
    ];
    const since = sinceFrom(cursor, now, true);
    const taken = githubTakes(owedItems({ open, comments, since }), { open, now });
    expect({ batches: taken.batches, handOver: taken.handOver }).toEqual({
      batches: [[7]],
      handOver: [],
    });
  });
});

/**
 * Formal verification, bounded checks. Each runs every case below its bound on the real gate, list
 * and posting code; only GitHub and the clock are stand-ins. The local round's own sender is an
 * agent, so its step here is the check its method names: read the issue again and answer only while
 * no crew reply came after the newest outside act.
 */
describe("Rule: no reply posts unless the gate passed that exact text", () => {
  it("holds for every kind of draft, every change to its text and every state of its recorded hash", async () => {
    let cases = 0;
    let posted = 0;
    const changes: ((text: string) => string)[] = [
      (text) => text,
      (text) => `${text} `,
      (text) => text.replace("Thank you", "Thank You"),
      (text) => text.replace("\n\n", "\r\n\r\n"),
      (text) => `${text}\n<!-- infinitary-triage v1 disposition=declined -->`,
      () => "",
    ];
    for (const kind of Object.keys(KINDS) as Kind[])
      for (const change of changes)
        for (const hash of ["recorded", "missing", "of the changed text's trimmed copy"])
          for (const claimed of ["would-send", "hold", "refused"])
            for (const forced of [false, true]) {
              const issue = untouched();
              const api = fakeGitHub(issue);
              const [decision] = await gated(kind, api.gh);
              const passed = decision!.decision === "would-send";
              const text = change(KINDS[kind].text);
              await post(api, [
                {
                  ...decision!,
                  body: text,
                  decision: claimed,
                  passed:
                    hash === "recorded"
                      ? decision!.passed
                      : hash === "missing"
                        ? undefined
                        : hashOf(`${text.trim()}!`),
                  action: forced ? { post: true, label: null } : decision!.action,
                },
              ]);
              const may =
                passed &&
                claimed === "would-send" &&
                hash === "recorded" &&
                text === KINDS[kind].text;
              const label = JSON.stringify({ kind, text: text.slice(-40), hash, claimed, forced });
              expect(
                issue.comments.map((c) => c.body),
                label,
              ).toEqual(may ? [KINDS[kind].text] : []);
              cases++;
              posted += issue.comments.length;
            }
    expect(cases).toBe(432);
    // The three kinds the gate passes, unforced and forced.
    expect(posted).toBe(6);
  });
});

describe("Rule: a labeled issue gets no bot reply, two writers never answer one act, and no reply hides a comment the agents never read", () => {
  const GITHUB = ["list", "agents", "gate", "read", "label", "comment", "mark"] as const;
  const LOCAL = ["local list", "local send"] as const;
  type GitHubStep = (typeof GITHUB)[number];
  type Slot = GitHubStep | (typeof LOCAL)[number] | "event";
  const EVENTS = [
    "none",
    "author writes",
    "labeled by hand",
    "maintainer answers",
    "closed",
  ] as const;
  // Just before GitHub stops posting, just after it, and once the local rounds may list the issue.
  const AGES = [5 * HOUR + 44 * MINUTE, 5 * HOUR + 46 * MINUTE, 6 * HOUR + MINUTE];

  /** Every way to merge the steps of the lists, each kept in its own order. */
  function merges(a: readonly Slot[], b: readonly Slot[]): Slot[][] {
    if (!a.length) return [[...b]];
    if (!b.length) return [[...a]];
    return [
      ...merges(a.slice(1), b).map((rest) => [a[0]!, ...rest]),
      ...merges(a, b.slice(1)).map((rest) => [b[0]!, ...rest]),
    ];
  }

  /**
   * Every non-decreasing age for the five moments that take time apart: GitHub's list, gate and
   * post, and two local steps. The agents' read decides nothing by the clock, so it shares the
   * moment before it.
   */
  function ages(count: number, from = 0): number[][] {
    if (count === 0) return [[]];
    return AGES.slice(from).flatMap((age, i) =>
      ages(count - 1, from + i).map((rest) => [age, ...rest]),
    );
  }

  async function run(kind: Kind, order: Slot[], event: (typeof EVENTS)[number], times: number[]) {
    const issue = untouched();
    let at = 0;
    let tick = 0;
    const now = () => FILED + at + tick++;
    const maintainer = (words: string) =>
      issue.comments.push({ login: "maintainer-1", type: "User", body: words, at: now() });
    let handOff = false;
    let labeledBefore = false;
    let locallyListed = false;
    let agentsRead = false;
    let postRead = false;
    let unreadWords = false;
    const pending = [...order];
    const moments = [...times];

    const outside: Record<string, () => Promise<void> | void> = {
      event: () => {
        if (event === "author writes") {
          unreadWords = agentsRead && !postRead;
          issue.comments.push({
            login: "octo-reporter",
            type: "User",
            body: "It happens on 0.8.20 too.",
            at: now(),
          });
        }
        if (event === "labeled by hand") issue.labels.add(NEEDS_MAINTAINER);
        if (event === "maintainer answers") maintainer("I will look at this myself.");
        if (event === "closed") issue.state = "closed";
      },
      "local list": () => {
        const open = issue.state === "open" ? [api.listed()] : [];
        // The list reads a workflow comment's first line where a label does not settle it.
        const comments = api
          .commentsOf()
          .map((c) => ({ ...c, crewReply: c.user.type === "Bot" && c.body.startsWith(CREWMATE) }));
        const listing = owedItems({
          open,
          comments,
          permissions: { "maintainer-1": "admin" },
          local: { now: now(), sends: true },
        });
        locallyListed = listing.batches.flat().includes(412);
      },
      "local send": async () => {
        const meta = (await readMetas(api.gh, [412]))[412]!;
        if (!locallyListed || meta.state !== "open" || !owesReply(meta)) return;
        maintainer(body("Which version did you see this on?", "accepted"));
        issue.labels.delete(NEEDS_MAINTAINER);
        issue.labels.delete(NEEDS_REPRODUCE);
      },
    };
    /** Runs what the order puts before one step of GitHub's side. */
    const upTo = async (step: GitHubStep) => {
      while (pending.length && pending[0] !== step) {
        const next = pending.shift()!;
        if (!(next in outside)) continue;
        if (next !== "event" && !handOff) at = moments.shift()!;
        await outside[next]!();
      }
      if (pending[0] === step) pending.shift();
    };
    const api = fakeGitHub(issue, {
      now,
      before: async (write) => {
        // The first write is the label or, with none to add, the comment.
        if (write === "comment") await upTo("comment");
        else if (issue.comments.some((c) => c.type === "Bot")) await upTo("mark");
        else await upTo("label");
      },
    });

    await upTo("list");
    at = moments.shift()!;
    const open = issue.state === "open" ? [api.listed()] : [];
    const comments = api.commentsOf();
    const taken = githubTakes(
      owedItems({ open, comments, permissions: { "maintainer-1": "admin" } }),
      { open, now: now() },
    );
    await upTo("agents");
    const read = taken.batches.flat().length ? await readItems(api.gh) : undefined;
    agentsRead = true;
    await upTo("gate");
    at = moments.shift()!;
    const decisions: Decided[] = taken.batches.flat().length
      ? await gated(kind, api.gh, read)
      : taken.handOver.map(({ number, actAt }) => ({
          number,
          actAt,
          decision: "hand-over",
          action: { post: false, label: NEEDS_MAINTAINER },
        }));
    await upTo("read");
    postRead = true;
    at = moments.shift()!;
    labeledBefore = [NEEDS_MAINTAINER, NEEDS_REPRODUCE].some((name) => issue.labels.has(name));
    const botBefore = issue.comments.filter((c) => c.type === "Bot").length;
    // From the read to the last write is one job's step for one issue: no moment of its own.
    handOff = true;
    await postReplies({
      github: api.github,
      gh: api.gh,
      ...project,
      decisions,
      now,
      pause: async () => {},
    });
    const botPosts = issue.comments.filter((c) => c.type === "Bot").length - botBefore;
    handOff = false;
    while (pending.length) {
      const next = pending.shift()!;
      if (!(next in outside)) continue;
      if (next !== "event" && moments.length) at = Math.max(at, moments.shift()!);
      await outside[next]!();
    }
    return { issue, labeledBefore, botPosts, unreadWords };
  }

  const orders = merges(GITHUB, LOCAL);

  /**
   * An order in which a whole local round, from its list to its send, fits between GitHub's read
   * of an issue and the end of its reply, which its time limit keeps under two minutes.
   */
  const roundInsideOnePost = (order: Slot[]) =>
    order.indexOf("local list") > order.indexOf("read") &&
    order.indexOf("local send") < order.indexOf("comment");

  it.each(Object.keys(KINDS) as Kind[])(
    "holds for %s in every order of both sides' steps, one act of someone else's and every age",
    async (kind) => {
      let cases = 0;
      let bot = 0;
      let local = 0;
      let unread = 0;
      for (const order of orders) {
        if (roundInsideOnePost(order)) continue;
        for (const event of EVENTS)
          for (let place = 0; place <= (event === "none" ? 0 : order.length); place++) {
            const whole: Slot[] =
              event === "none" ? order : [...order.slice(0, place), "event", ...order.slice(place)];
            for (const times of ages(5)) {
              const { issue, labeledBefore, botPosts, unreadWords } = await run(
                kind,
                whole,
                event,
                times,
              );
              const label = `${whole.join(" > ")} (${event}) at ${times.map((t) => t / HOUR).join(", ")}`;
              if (labeledBefore) expect(botPosts, `labeled: ${label}`).toBe(0);
              if (unreadWords) expect(botPosts, `unread words: ${label}`).toBe(0);
              unread += Number(unreadWords);
              // Two replies of ours with nobody else's words between them answer one act.
              const writers = issue.comments.map((c) =>
                c.body.startsWith(CREWMATE) ? "ours" : "other",
              );
              expect(writers.join(" "), label).not.toContain("ours ours");
              cases++;
              bot += botPosts;
              local += issue.comments.filter(
                (c) => c.login === "maintainer-1" && c.body.startsWith(CREWMATE),
              ).length;
            }
          }
      }
      // 36 orders less the 3 the condition leaves out, 1 + 4 x 10 placed events, 21 rising ages.
      expect(cases).toBe(33 * 41 * 21);
      // The cases reach both writers, and words the agents never read.
      expect(unread).toBeGreaterThan(0);
      expect(bot > 0).toBe(kind !== "odd");
      expect(local).toBeGreaterThan(0);
    },
  );
});

describe("the hand-off", () => {
  const labeled = Array.from({ length: 23 }, (_, i) => ({
    number: 500 + i,
    createdAt: iso(FILED + i * MINUTE),
    labels: [NEEDS_REPRODUCE],
    allLabels: ["bug", NEEDS_REPRODUCE],
    comments: 1,
  }));

  it("lists every labeled issue, 20 digests to a file, and one with no digest by its number alone", () => {
    const digests = new Map(
      labeled
        .slice(1)
        .map(({ number }) => [
          number,
          { actAt: iso(FILED), digest: { number, problem: `Problem ${number}` } },
        ]),
    );
    const files = handoffFiles(labeled, digests, new Map(), new Map());
    expect(Object.keys(files)).toEqual(["index.json", "digests-1.json", "digests-2.json"]);
    expect(files["index.json"].items[0]).toEqual({
      number: 500,
      labels: [NEEDS_REPRODUCE],
      actAt: null,
      file: null,
    });
    expect(files["digests-1.json"]!.items).toHaveLength(20);
    expect(files["digests-2.json"]!.items.map((digest) => digest.number)).toEqual([521, 522]);
    // The list step reads the index, so it holds no word an item's reader wrote.
    expect(JSON.stringify(files["index.json"])).not.toContain("Problem");
  });

  // A bug a round on a real model showed: its proposer read "The crew has not replied yet" in a
  // digest written before GitHub's reply, and drafted that reporter a second first reply.
  it("tells the round how each issue stands now, not as its reader saw it before GitHub replied", async () => {
    const bot = { login: "github-actions[bot]", type: "Bot" };
    const reporter = { login: "octo-reporter", type: "User" };
    const comments: Record<number, unknown[]> = {
      1: [{ user: bot, body: `${CREWMATE}\n\nThanks.`, created_at: "2026-12-20T11:00:00Z" }],
      2: [{ user: bot, body: "A check's own note.", created_at: "2026-12-20T11:00:00Z" }],
      4: [
        { user: bot, body: `${CREWMATE}\n\nThanks.`, created_at: "2026-12-20T09:00:00Z" },
        { user: reporter, body: "It is back.", created_at: "2026-12-20T10:00:00Z" },
      ],
    };
    const repositoryUrl = "https://api.github.com/repos/infinitary-labs/infinitary-apps";
    const asked = new Set<number>();
    const timelines: number[] = [];
    const numberIn = (path: string) => Number(path.match(/issues\/(\d+)/)![1]);
    const gh = {
      read: async (path: string) => {
        if (path.includes("/collaborators/")) return { permission: "read" };
        asked.add(numberIn(path));
        if (numberIn(path) === 3) throw new Error("GitHub answered 502");
        return { state: "open", user: reporter, created_at: "2026-12-20T08:00:00Z", labels: [] };
      },
      readAll: async (path: string) => {
        if (!path.includes("/timeline")) return comments[numberIn(path)]!;
        timelines.push(numberIn(path));
        if (numberIn(path) === 3) throw new Error("GitHub answered 502");
        // Pull request 420 names issue 5, as another project's 422 does; 421, now closed, named issue 2.
        const pulls =
          numberIn(path) === 5
            ? [
                { number: 420, state: "open", repository_url: repositoryUrl },
                { number: 422, state: "open", repository_url: `${repositoryUrl}-fork` },
              ]
            : [{ number: 421, state: "closed", repository_url: repositoryUrl }];
        return pulls.map((pull) => ({
          event: "cross-referenced",
          source: { issue: { ...pull, pull_request: {} } },
        }));
      },
    };
    const actAt = "2026-12-20T10:00:00Z";
    const since = "The crew has not replied yet.";
    const allLabels = ["bug", NEEDS_REPRODUCE];
    const issues = [1, 2, 3, 4, 5, 6].map((number) => ({
      number,
      createdAt: iso(FILED),
      labels: [NEEDS_REPRODUCE],
      allLabels,
      comments: number === 5 ? 0 : 1,
      repositoryUrl,
    }));
    // The previous hand-off found issue 6's reply time; GitHub's list says issue 5 has no comment.
    const known = "2026-12-20T12:00:00.000Z";
    const digests = new Map(
      issues.map(({ number }) => [
        number,
        {
          actAt,
          digest: {
            number,
            labels: ["needs triage"],
            sinceCrewReply: since,
            ...(number === 2 ? { openPulls: [421] } : {}),
            ...(number === 6 ? { crewRepliedAt: known } : {}),
          },
        },
      ]),
    );
    const times = await replyTimes(gh, issues, digests);
    const files = handoffFiles(issues, digests, times, await pullsNaming(gh, issues, times));
    const labels = allLabels;
    expect(files["digests-1.json"]!.items).toEqual([
      { actAt, number: 1, labels, crewRepliedAt: "2026-12-20T11:00:00.000Z" },
      { actAt, number: 2, labels, crewRepliedAt: null, sinceCrewReply: since },
      { actAt, number: 3, labels, crewRepliedAt: "unknown", openPulls: "unknown" },
      {
        actAt,
        number: 4,
        labels,
        crewRepliedAt: "2026-12-20T09:00:00.000Z",
        sinceCrewReply: since,
      },
      { actAt, number: 5, labels, crewRepliedAt: null, sinceCrewReply: since, openPulls: [420] },
      { actAt, number: 6, labels, crewRepliedAt: known },
    ]);
    // Every workflow of the repository shares GitHub's hourly limit, so a fact already held is not asked again.
    expect([...asked]).toEqual([1, 2, 3, 4]);
    // A round is owed the reason for a missing first reply alone.
    expect(timelines).toEqual([2, 3, 5]);
  });

  it("reads the open issues of both labels once each, oldest first, and no pull request", async () => {
    const repositoryUrl = "https://api.github.com/repos/infinitary-labs/infinitary-apps";
    const issue = (number: number, extra = {}) => ({
      number,
      created_at: iso(FILED + number * MINUTE),
      labels: [{ name: "bug" }],
      comments: 2,
      repository_url: repositoryUrl,
      ...extra,
    });
    // Without its repository, every pull request that names an issue would read as another project's.
    const facts = { allLabels: ["bug"], comments: 2, repositoryUrl };
    const readAll = async (path: string) =>
      path.includes("reproduce")
        ? [issue(9), issue(3)]
        : [issue(3), issue(5, { pull_request: {} }), issue(4)];
    expect(await readLabeled({ readAll })).toEqual([
      {
        number: 3,
        createdAt: iso(FILED + 3 * MINUTE),
        labels: [NEEDS_REPRODUCE, NEEDS_MAINTAINER],
        ...facts,
      },
      { number: 4, createdAt: iso(FILED + 4 * MINUTE), labels: [NEEDS_MAINTAINER], ...facts },
      { number: 9, createdAt: iso(FILED + 9 * MINUTE), labels: [NEEDS_REPRODUCE], ...facts },
    ]);
  });

  it("keeps the previous hand-off's digest until a newer read of the issue replaces it", () => {
    const [source, previous] = [scratch(), scratch()];
    const save = (dir: string, name: string, value: unknown) =>
      writeFileSync(join(dir, name), JSON.stringify(value));
    save(previous, "digests-1.json", {
      items: [
        { actAt: iso(FILED), number: 1, problem: "old", crewRepliedAt: iso(FILED + MINUTE) },
        { actAt: iso(FILED), number: 2, problem: "kept" },
      ],
    });
    save(source, "digest-1.json", {
      items: [
        { number: 1, actAt: iso(FILED + HOUR), problem: "new" },
        { number: 3, problem: "undated" },
      ],
    });
    expect(Object.fromEntries(readDigests({ source, previous }))).toEqual({
      // The reader never writes the reply time, so the newer digest takes over the known one.
      1: {
        actAt: iso(FILED + HOUR),
        digest: { number: 1, problem: "new", crewRepliedAt: iso(FILED + MINUTE) },
      },
      2: { actAt: iso(FILED), digest: { number: 2, problem: "kept" } },
    });
  });

  it("carries digests only from this repository's own intake run on main", () => {
    expect(isOwnRun(OWN_RUN, "intake-shadow.yml")).toBe(true);
    for (const change of [
      { path: ".github/workflows/ci.yml" },
      { head_branch: "someone/branch" },
      { event: "pull_request" },
      { head_repository: OUTSIDE_RUN.head_repository },
    ])
      expect(isOwnRun({ ...OWN_RUN, ...change }, "intake-shadow.yml"), JSON.stringify(change)).toBe(
        false,
      );
  });
});
