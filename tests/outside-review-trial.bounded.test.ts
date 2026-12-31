/**
 * What a trial of GitHub's review reads of a past version (docs/outside-intake.md, "A trial"). The
 * intent is INF-20364's approved plan, a review "scored on versions the crew already answered":
 * nothing said, labeled, closed, renamed, pushed or merged after a version's moment reaches a
 * reader, since that would show it the answer.
 */

import { describe, expect, it } from "vitest";
import { asItStood, openAt, owedThen, readVersions } from "../scripts/intake/review/trial";
import type { GitHubReader } from "../scripts/intake/shadow/github.mjs";
import { HEAD } from "./helpers/outsideReview";
import { AUTHOR, MAINTAINER } from "./helpers/turnWorld";

const MOMENT = Date.parse("2026-12-20T15:00:00Z");
/** GitHub's time `minutes` after the moment, before it when negative. */
const at = (minutes: number) => new Date(MOMENT + minutes * 60_000).toISOString();

type Text = { node_id: string; body: string; updated_at?: string };
type Event = {
  event: string;
  created_at: string;
  label?: object;
  rename?: object;
  dismissed_review?: object;
};

/** Pull request 50 and issue 40, which it closes, with GitHub's own fields and dates. */
function world() {
  const comment = (id: number, minutes: number, user: object, body: string) => ({
    id,
    node_id: `C${id}`,
    user,
    body,
    author_association: user === MAINTAINER ? "OWNER" : "NONE",
    created_at: at(minutes),
    updated_at: at(minutes),
    html_url: `https://github.com/infinitary-labs/infinitary-apps/pull/50#issuecomment-${id}`,
  });
  const state = {
    pull: {
      number: 50,
      node_id: "P50",
      user: AUTHOR,
      title: "fix: close an idle reader sooner",
      body: "Closes #40",
      state: "open",
      merged_at: null as string | null,
      created_at: at(-90),
      closed_at: null as string | null,
      head: { sha: HEAD },
    },
    issues: {
      40: {
        number: 40,
        node_id: "I40",
        title: "An idle reader stays open",
        body: "It stays for a minute.",
        state: "open",
        labels: [{ name: "bug" }],
        created_at: at(-100),
      },
    } as Record<number, Text & { created_at: string; [field: string]: unknown }>,
    comments: [comment(1, -60, AUTHOR, "Ready for a look.")],
    // GitHub's answer for a review holds no time of an edit.
    reviews: [
      {
        id: 5,
        node_id: "R5",
        user: MAINTAINER,
        author_association: "OWNER",
        body: "Please clear the timer first.",
        state: "CHANGES_REQUESTED",
        submitted_at: at(-70),
      },
    ] as (Text & { state: string; [field: string]: unknown })[],
    inline: [] as object[],
    events: {
      50: [{ event: "labeled", created_at: at(-80), label: { name: "waiting on author" } }],
      40: [{ event: "labeled", created_at: at(-95), label: { name: "bug" } }],
    } as Record<number, Event[]>,
    edits: {} as Record<string, { at: number; text: string }[]>,
    comment,
  };
  const paths = (): Record<string, unknown> => ({
    "/{repo}/pulls/50": state.pull,
    "/{repo}/issues/50/comments?per_page=100": state.comments,
    "/{repo}/pulls/50/reviews?per_page=100": state.reviews,
    "/{repo}/pulls/50/comments?per_page=100": state.inline,
    "/{repo}/issues/50/timeline?per_page=100": state.events[50],
    "/{repo}/issues/40/timeline?per_page=100": state.events[40],
    "/{repo}/issues/70/timeline?per_page=100": [],
    "/{repo}/issues/40": state.issues[40],
    "/{repo}/issues/70": state.issues[70],
    "/{repo}/pulls?state=all&per_page=100": [state.pull],
    [`/{repo}/commits/${HEAD}`]: { author: AUTHOR },
  });
  const read = async (path: string) => {
    const found = paths()[path];
    if (found) return structuredClone(found) as never;
    throw Object.assign(new Error(path), { status: 404 });
  };
  return {
    state,
    gh: { calls: 0, read, readAll: read } as GitHubReader,
    edits: async (id: string) => state.edits[id] ?? [],
  };
}
type State = ReturnType<typeof world>["state"];

/** GitHub's edit history dates a text's first words by when it was written. */
const edit = (state: State, text: Text & { created_at: string }, body: string) => {
  state.edits[text.node_id] = [
    { at: MOMENT + 5 * 60_000, text: body },
    { at: Date.parse(text.created_at), text: text.body },
  ];
  Object.assign(text, { body, updated_at: at(5) });
};

/** Everything that can happen to them after the moment, and what would give the answer away. */
const LATER: Record<string, (state: State) => void> = {
  "the crew's answer": (state) =>
    state.comments.push(state.comment(2, 1, MAINTAINER, "Accepted, thank you.")),
  "a comment's edit": (state) => edit(state, state.comments[0]!, "Ready, all asked is done."),
  "the description's edit": (state) => edit(state, state.pull, "Closes #40 and #70"),
  "a new title": (state) => {
    state.events[50]!.push({
      event: "renamed",
      created_at: at(6),
      rename: { from: state.pull.title, to: "fix: as the review asked" },
    });
    state.pull.title = "fix: as the review asked";
  },
  "a yes on the pull request": (state) =>
    state.events[50]!.push(
      { event: "unlabeled", created_at: at(7), label: { name: "waiting on author" } },
      { event: "labeled", created_at: at(7), label: { name: "accepted" } },
    ),
  "a push": (state) => {
    state.pull.head.sha = "c".repeat(40);
  },
  "its merge": (state) => {
    Object.assign(state.pull, { state: "closed", merged_at: at(20), closed_at: at(20) });
    state.events[50]!.push({ event: "closed", created_at: at(20) });
  },
  "an earlier review's edit": (state) => {
    const review = state.reviews[0]!;
    state.edits[review.node_id] = [
      { at: MOMENT + 5 * 60_000, text: "Withdrawn: the timer is cleared already." },
      { at: MOMENT - 70 * 60_000, text: review.body },
    ];
    review.body = "Withdrawn: the timer is cleared already.";
  },
  "an earlier review's dismissal": (state) => {
    state.reviews[0]!.state = "DISMISSED";
    state.events[50]!.push({
      event: "review_dismissed",
      created_at: at(9),
      dismissed_review: { review_id: 5, state: "changes_requested" },
    });
  },
  "a review": (state) =>
    state.reviews.push({
      id: 3,
      node_id: "R3",
      user: MAINTAINER,
      author_association: "OWNER",
      body: "One change, please.",
      state: "CHANGES_REQUESTED",
      submitted_at: at(8),
    }),
  // GitHub dates a line by its draft, which was private until its review was submitted.
  "a review's lines": (state) => {
    const line = { ...state.comment(4, -2, MAINTAINER, "Drafted."), pull_request_review_id: 6 };
    state.inline.push(line, state.comment(7, 8, MAINTAINER, "Clear the timer first."));
    state.reviews.push({
      id: 6,
      node_id: "R6",
      user: MAINTAINER,
      author_association: "OWNER",
      body: "",
      state: "COMMENTED",
      submitted_at: at(8),
    });
  },
  "a yes on its issue": (state) => {
    (state.issues[40]!.labels as object[]).push({ name: "accepted" });
    state.events[40]!.push({
      event: "labeled",
      created_at: at(3),
      label: { name: "accepted" },
    });
  },
  "its issue closed": (state) => {
    state.issues[40]!.state = "closed";
    state.events[40]!.push({ event: "closed", created_at: at(20) });
  },
  "its issue's edit": (state) => edit(state, state.issues[40]!, "Fixed by #50."),
  "a new issue": (state) => {
    state.issues[70] = { number: 70, node_id: "I70", title: "New", body: "", created_at: at(4) };
  },
};

const version = readVersions(`50@${HEAD}@first@${at(0).replace(".000", "")}`)[0]!;

/** All a trial's list step reads of GitHub for one version. */
async function seen({ gh, edits }: ReturnType<typeof world>) {
  const then = asItStood(gh, edits, version);
  const path = "?per_page=100";
  return {
    pull: await then.read("/{repo}/pulls/50"),
    comments: await then.readAll(`/{repo}/issues/50/comments${path}`),
    reviews: await then.readAll(`/{repo}/pulls/50/reviews${path}`),
    inline: await then.readAll(`/{repo}/pulls/50/comments${path}`),
    issue: await then.read("/{repo}/issues/40"),
    unfiled: await then.read("/{repo}/issues/70").catch(({ status }) => status),
    owed: await owedThen(gh, version),
    open: openAt((await gh.readAll("/{repo}/pulls?state=all&per_page=100")) as never, MOMENT),
  };
}

describe("a trial over past versions", () => {
  it("reads the same whatever happened after the version's moment, in every combination", async () => {
    const acts = Object.entries(LATER);
    const untouched = await seen(world());
    expect(untouched).toMatchObject({
      pull: { title: "fix: close an idle reader sooner", body: "Closes #40", head: { sha: HEAD } },
      comments: [{ body: "Ready for a look." }],
      reviews: [{ body: "Please clear the timer first.", state: "CHANGES_REQUESTED" }],
      inline: [],
      issue: { state: "open", labels: [{ name: "bug" }], body: "It stays for a minute." },
      unfiled: 404,
      owed: { item: { labels: ["waiting on author"] }, owed: { accepted: false, kind: "first" } },
      open: [{ number: 50 }],
    });
    for (let chosen = 1; chosen < 2 ** acts.length; chosen++) {
      const now = world();
      const happened = acts.filter((_, index) => chosen & (1 << index));
      for (const [, act] of happened) act(now.state);
      const got = await seen(now);
      // The other pull requests' titles are GitHub's newest, the one word a trial cannot date cheaply.
      got.open = got.open.map((each) => ({ ...each, title: untouched.open[0]!.title }));
      if (JSON.stringify(got) !== JSON.stringify(untouched))
        expect(got, happened.map(([name]) => name).join(", ")).toEqual(untouched);
    }
  }, 60_000);

  it("refuses a path nobody said how to date, and words GitHub no longer keeps", async () => {
    const { gh, state } = world();
    edit(state, state.pull, "Later words");
    const then = asItStood(gh, async () => [{ at: MOMENT - 1, text: null as never }], version);
    // GitHub never dates which account a commit is linked to; a branch's name would read today's main.
    expect(await then.read(`/{repo}/commits/${HEAD}`)).toEqual({ author: AUTHOR });
    await expect(then.read("/{repo}/commits/main")).rejects.toThrow("does not read");
    await expect(then.readAll("/{repo}/issues/50/events?per_page=100")).rejects.toThrow(
      "does not read",
    );
    await expect(then.read("/{repo}/pulls/50")).rejects.toThrow("does not say what a text held");
    for (const odd of [
      "50",
      `50@${HEAD}@first`,
      `50@abc@first@${at(0)}`,
      `50@${HEAD}@pass@${at(0)}`,
    ])
      expect(() => readVersions(odd)).toThrow("Not a past version");
  });
});
