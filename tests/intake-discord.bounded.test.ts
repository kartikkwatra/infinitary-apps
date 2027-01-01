import { expect, it } from "vitest";
import {
  discordAuthor,
  FILING_ACCOUNT,
  relayedFor,
  writeDiscordMark,
} from "../scripts/intake/discord-mark.mjs";
import { readMethodTemplates } from "../scripts/intake/draft-check.mjs";
import { markDiscord, owedItems } from "../scripts/intake/owed-items.mjs";
import { fetchItems } from "../scripts/intake/shadow/fetch-items.mjs";
import { readMetas } from "../scripts/intake/shadow/gate.mjs";
import type { GitHubReader } from "../scripts/intake/shadow/github.mjs";
import { readItem } from "../scripts/intake/thank-yous.mjs";
import { turnReader } from "../scripts/intake/turn-facts.mjs";
import { whoseTurn } from "../scripts/intake/whose-turn.mjs";
import { applyMark } from "../scripts/triage-mark.mjs";
import { closeComment, reminderComment, waitingSince } from "../scripts/waiting-on-author.mjs";

/**
 * Formal verification, bounded check (INF-20737's approved plan, "Machine-checked rules" and part 3):
 * every reader of whose an issue or a comment is, over every account, label, mark and kind of an
 * item, each with every account, mark and text of the one comment that follows the crew's question.
 *
 * - A Discord label or mark on anyone else's issue or comment, or on a pull request, changes nothing
 *   about whose it is.
 * - An issue the filing account made with the label and one whole mark is that thread's person's.
 * - Only a comment of that account with one whole mark carries a person's words, on any item: the
 *   note a post leaves on someone's own issue is never the first reply they are owed
 *   (docs/outside-intake.md, "Filed from Discord").
 * - Carried words are never the crew's reply, and only those of the issue's own thread are its author's.
 */

const WRITER = { login: "maintainer-1", id: 1, type: "User" };
const FILER = { login: FILING_ACCOUNT, id: 2, type: "User" };
const REPORTER = { login: "octo-reporter", id: 3, type: "User" };
const VISITOR = { login: "octo-visitor", id: 4, type: "User" };
const CAN_WRITE = [WRITER.login, FILER.login];

const OWN = "1452000000000000001";
const OTHER = "1452000000000000002";
const PERSON = "discord-thread-1452000000000000001";
const markIn = (thread: string) =>
  writeDiscordMark({ thread, message: "1452000000000000009", matter: 1 });
/** Each way a text can carry a mark, by name; only the first two hold one a reader may trust. */
const MARKS = {
  own: markIn(OWN),
  other: markIn(OTHER),
  none: "",
  two: `${markIn(OWN)}\n${markIn(OWN)}`,
  malformed: markIn(OWN).replace("v1", "v2"),
};
type Mark = keyof typeof MARKS;

const ISSUE_MARKS: Mark[] = ["own", "none", "two", "malformed"];
const COMMENT_MARKS: Mark[] = ["own", "other", "none", "two", "malformed"];
const WORDS = {
  plain: "It is version 0.8.21.",
  // Anyone can type a triage mark too; one in carried words is a person's text, never the crew's act.
  triage: "It is version 0.8.21.\n\n<!-- infinitary-triage v1 disposition=accepted -->",
};

const { crewmateLine } = readMethodTemplates();
const FILED = "2026-12-20T10:00:00Z";
const ASKED = "2026-12-21T10:00:00Z";
const SAID = "2026-12-22T10:00:00Z";
const NUMBER = 412;
const repository = "https://api.github.com/repos/example-org/infinitary";
const project = { owner: "example-org", repo: "infinitary" };
const association = (login: string) => (CAN_WRITE.includes(login) ? "OWNER" : "NONE");

type Account = typeof WRITER;
type Case = {
  by: Account;
  labeled: boolean;
  mark: Mark;
  pull: boolean;
  comment: { by: Account; mark: Mark; words: keyof typeof WORDS };
};

function* cases(): Generator<Case> {
  for (const by of [FILER, WRITER, REPORTER])
    for (const labeled of [true, false])
      for (const mark of ISSUE_MARKS)
        for (const pull of [false, true])
          for (const commenter of [FILER, WRITER, REPORTER, VISITOR])
            for (const commentMark of COMMENT_MARKS)
              for (const words of ["plain", "triage"] as const)
                yield {
                  by,
                  labeled,
                  mark,
                  pull,
                  comment: { by: commenter, mark: commentMark, words },
                };
}

/** The rule, typed from the page's words over the case's own parts, with nothing of the scripts'. */
function expected({ by, labeled, mark, pull, comment }: Case) {
  const discord = by === FILER && labeled && mark === "own" && !pull;
  const carried = comment.by === FILER && (comment.mark === "own" || comment.mark === "other");
  const outside = discord || by === REPORTER;
  const commentIsCrews = !carried && (comment.by === FILER || comment.by === WRITER);
  const byAuthor = discord ? carried && comment.mark === "own" : !carried && comment.by === by;
  // A crew comment with a triage mark is the crew's act; in anyone else's words the mark is text.
  const acts = commentIsCrews && comment.words === "triage";
  return { discord, carried, outside, commentIsCrews, byAuthor, acts };
}

/** The item with the crew's question on it, then the case's comment, in each shape the readers are given. */
function worldOf({ by, labeled, mark, pull, comment }: Case) {
  const labels = new Set(["waiting on author", ...(labeled ? ["from-discord"] : [])]);
  const item = () => ({
    number: NUMBER,
    state: "open",
    title: "The board stays empty after an update",
    user: by,
    author_association: association(by.login),
    body: `The board stays empty.\n\n${MARKS[mark]}`,
    labels: [...labels].map((name) => ({ name })),
    created_at: FILED,
    comments: 2,
    repository_url: repository,
    ...(pull ? { pull_request: { url: `${repository}/pulls/${NUMBER}` } } : {}),
  });
  const comments = [
    {
      id: 1,
      user: WRITER,
      body: `${crewmateLine}\n\nWhich version?\n\n<!-- infinitary-triage v1 disposition=needs-info -->`,
      created_at: ASKED,
    },
    {
      id: 2,
      user: comment.by,
      body: `${WORDS[comment.words]}\n\n${MARKS[comment.mark]}`,
      created_at: SAID,
    },
  ].map((each) => ({
    ...each,
    issue_url: `${repository}/issues/${NUMBER}`,
    author_association: association(each.user.login),
  }));
  const permission = (login: string) => (CAN_WRITE.includes(login) ? "admin" : "read");
  const gh = {
    calls: 0,
    read: async (path: string) => {
      const login = /collaborators\/([^/]+)\/permission/.exec(path)?.[1];
      if (login) return { permission: permission(login) };
      return path.includes("/pulls/") ? { ...item(), merged: false } : item();
    },
    readAll: async (path: string) => (path.includes("/comments") ? comments : []),
  } as unknown as GitHubReader;
  const actor = (user: Account) => ({ __typename: user.type, login: user.login });
  const node = () => ({
    __typename: pull ? "PullRequest" : "Issue",
    id: "item",
    closed: false,
    number: NUMBER,
    createdAt: FILED,
    authorAssociation: association(by.login),
    author: actor(by),
    body: item().body,
    lastEditedAt: null,
    editor: null,
    labels: { nodes: item().labels },
    comments: {
      pageInfo: { hasPreviousPage: false, startCursor: null },
      nodes: comments.map((each) => ({
        id: `comment-${each.id}`,
        createdAt: each.created_at,
        lastEditedAt: null,
        editor: null,
        body: each.body,
        author: actor(each.user),
      })),
    },
    timelineItems: { nodes: [] },
    ...(pull && {
      isCrossRepository: true,
      baseRefName: "main",
      headRefOid: "a".repeat(40),
      commits: {
        nodes: [
          {
            commit: {
              committedDate: FILED,
              status: { contexts: [] },
              checkSuites: { nodes: [{ createdAt: FILED }] },
            },
          },
        ],
      },
    }),
  });
  const github = {
    graphql: async () => ({ repository: { issueOrPullRequest: node() } }),
    rest: {
      repos: {
        getCollaboratorPermissionLevel: async ({ username }: { username: string }) => ({
          data: { permission: permission(username) },
        }),
      },
      issues: {
        addLabels: async (added: { labels: string[] }) => {
          for (const name of added.labels) labels.add(name);
        },
        removeLabel: async ({ name }: { name: string }) => void labels.delete(name),
      },
    },
  };
  return { item, comments, gh, github, labels };
}

const permissions = Object.fromEntries(CAN_WRITE.map((login) => [login, "admin"]));
const core = { info: () => undefined, warning: () => undefined, setFailed: () => undefined };

async function readersSay(one: Case) {
  const { item, comments, gh, github, labels } = worldOf(one);
  const person = discordAuthor(item());
  // The list, with the label the crew's question set gone, so only accounts and marks decide.
  const listed = { ...item(), labels: item().labels.filter(({ name }) => name === "from-discord") };
  const saved = markDiscord(
    { open: [listed], closed: [], comments },
    {
      item: (each) => (each as typeof listed).body,
      comment: (each) => (each as (typeof comments)[number]).body,
    },
  );
  const [read] = (await fetchItems(gh, [NUMBER])).items;
  const meta = (await readMetas(gh, [NUMBER]))[NUMBER]!;
  const thanked = await readItem(gh, NUMBER, async (login) => CAN_WRITE.includes(login));
  const turn = await turnReader({ github, ...project }).one(NUMBER);
  const timeline = [
    { event: "labeled", label: { name: "waiting on author" }, actor: WRITER, created_at: ASKED },
    { event: "commented", actor: comments[1]!.user, body: comments[1]!.body, created_at: SAID },
  ];
  const since = waitingSince(item(), timeline);
  const reminded = [reminderComment(item()), closeComment(item())].join("\n");
  await applyMark({
    github,
    context: { repo: project, payload: { issue: item(), comment: comments[1] } },
    core,
  });
  return {
    person,
    carried: relayedFor(comments[1]!),
    listed: owedItems({ ...saved, permissions })
      .batches.flat()
      .includes(NUMBER),
    read: {
      author: read.author,
      authorCanWrite: read.authorCanWrite,
      fromDiscord: read.fromDiscord ?? false,
      commentBy: read.comments[1].author,
      commentCanWrite: read.comments[1].canWrite,
      actAt: read.actAt,
    },
    gate: {
      author: meta.author,
      fromDiscord: meta.fromDiscord ?? false,
      commentCanWrite: meta.comments[1]!.canWrite,
    },
    thanked: {
      author: thanked.author,
      outside: thanked.outside,
      commentIsCrews: thanked.comments[1]!.crew,
      mark: thanked.comments[1]!.mark,
    },
    turn: turn && whoseTurn(turn.facts).turn,
    since,
    mentions: reminded.match(/@[\w-]+/g) ?? [],
    labels: [...labels].filter((name) => name !== "from-discord").sort(),
  };
}

function rulesSay(one: Case): Awaited<ReturnType<typeof readersSay>> {
  const { by, comment } = one;
  const { discord, carried, outside, commentIsCrews, byAuthor, acts } = expected(one);
  const author = discord ? PERSON : by.login;
  const speaker = !carried
    ? comment.by.login
    : comment.mark === "own"
      ? PERSON
      : "discord-thread-1452000000000000002";
  return {
    person: discord ? PERSON : null,
    carried: carried ? speaker : null,
    listed: outside && !commentIsCrews,
    read: {
      author,
      authorCanWrite: !outside,
      fromDiscord: discord,
      commentBy: speaker,
      commentCanWrite: commentIsCrews,
      actAt: commentIsCrews ? FILED : SAID,
    },
    gate: { author, fromDiscord: discord, commentCanWrite: commentIsCrews },
    thanked: {
      author: discord ? null : by.login,
      outside,
      commentIsCrews,
      mark: acts ? "accepted" : null,
    },
    // The question waits on the author until they answer it or the crew takes the item on.
    turn: !outside ? null : byAuthor || acts ? "us" : "author",
    since: Date.parse(byAuthor ? SAID : ASKED),
    // The reminder alone addresses someone, and nobody on Discord has an account to address.
    mentions: discord ? [] : [`@${by.login}`],
    labels: acts ? ["accepted"] : byAuthor ? ["needs triage"] : ["waiting on author"],
  };
}

it("reads a Discord mark only on the filing account's own labeled issue, at every step alike", async () => {
  let count = 0;
  const met = { discord: 0, own: 0, other: 0 };
  for (const one of cases()) {
    const { discord, carried } = expected(one);
    if (discord) met.discord++;
    if (carried) met[one.comment.mark as "own" | "other"]++;
    const named = `${one.pull ? "pull request" : "issue"} by ${one.by.login}, ${one.labeled ? "" : "un"}labeled, mark ${one.mark}; comment by ${one.comment.by.login}, mark ${one.comment.mark}, ${one.comment.words}`;
    expect(await readersSay(one), named).toEqual(rulesSay(one));
    count++;
  }
  // 3 accounts x 2 labels x 4 marks x 2 kinds, each with 4 accounts x 5 marks x 2 texts of a comment.
  expect(count).toBe(1920);
  // Carried words: the filing account's two marks and two texts, on each of the 48 items.
  expect(met).toEqual({ discord: 40, own: 96, other: 96 });
});
