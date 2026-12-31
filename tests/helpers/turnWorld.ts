/**
 * One open outside item on GitHub, in memory, for tests/whose-turn.test.ts: the parts of GitHub's
 * REST and GraphQL answers the intake label scripts read, built from what happened on the item.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILING_ACCOUNT } from "../../scripts/intake/discord-mark.mjs";
import { readMethodTemplates } from "../../scripts/intake/draft-check.mjs";
import { SETTING_FILE } from "../../scripts/intake/sending.mjs";
import { REQUIRED } from "../../scripts/intake-labels.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MINUTE = 60_000;
const START = Date.parse("2026-12-20T15:00:00Z");
const PROJECT = { owner: "infinitary-labs", repo: "infinitary-apps" };
export const NUMBER = 50;
export const AUTHOR = { login: "octo-contributor", id: 98765432, type: "User" };
export const MAINTAINER = { login: "infinitary-maintainer", id: 1001, type: "User" };
/** The maintainer's account the crew files Discord posts under. */
export const FILER = { login: FILING_ACCOUNT, id: 1002, type: "User" };
export const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
export const CREWMATE_LINE = readMethodTemplates().crewmateLine;

/** main's setting file with GitHub's reviews turned on. */
export const REVIEWS_ON = {
  [SETTING_FILE]: readFileSync(join(root, SETTING_FILE), "utf8").replace(
    "GITHUB_REVIEWS = false;",
    "GITHUB_REVIEWS = true;",
  ),
};

type User = typeof AUTHOR;
type Comment = {
  id: number;
  user: User;
  body: string;
  created_at: string;
  edits: Edit[];
  /** The workflow account's own reactions, by REST's names. */
  reactions?: string[];
};
type Edit = { at: string; by: User };
type Run = { id: number; name: string; conclusion: string; jobs: Record<string, unknown>[] };
type Params = Record<string, never> & { sha?: string; ref?: string; body?: string };
/** GitHub gives every group of a comment, a used one or not; these are the two REST names here. */
const REACTIONS: Record<string, string> = { THUMBS_UP: "+1", EYES: "eyes" };
/** GitHub's REST timeline dates a commit by its committer and every other event by itself. */
type RestEvent = {
  event: string;
  created_at?: string;
  committer?: { date: string };
  actor?: User;
  label?: { name: string };
  body?: string;
};
/** Writes a run left for later, so the runs of two events overlap. */
type LabelWrite = () => void;

/** The events the timer reads, by the names GitHub's GraphQL and REST APIs give each. */
const REST_EVENTS: Record<string, string> = {
  ConvertToDraftEvent: "convert_to_draft",
  ReadyForReviewEvent: "ready_for_review",
  ReopenedEvent: "reopened",
};
/** GraphQL names a bot without the suffix REST gives its login. */
const actor = (user: User) => ({
  __typename: user.type,
  login: user.login.replace(/\[bot\]$/, ""),
});

export const commentUrl = (id: number) =>
  `https://github.com/infinitary-labs/infinitary-apps/pull/${NUMBER}#issuecomment-${id}`;
export const STATUS_URL = "https://github.com/infinitary-labs/infinitary-apps/actions/runs/7";

/** Whether a query asks for a kind of timeline event on this kind of item; one for a single item names both kinds' fields. */
function asksFor(query: string, kind: "issue" | "pull", type: string) {
  const [first = "", pull = first] = query.split("... on PullRequest {");
  const fields = kind === "pull" ? pull : first;
  const constant = type.replace(/(?!^)[A-Z]/g, "_$&").toUpperCase();
  return (
    fields.includes(`... on ${type} {`) &&
    (/itemTypes: \[(.*?)\]/.exec(fields)?.[1] ?? "").split(", ").includes(constant)
  );
}

/** GitHub names a text's newest edit and editor alone. */
const newestEdit = (edits: readonly Edit[]) => {
  const last = edits.at(-1);
  return { lastEditedAt: last?.at ?? null, editor: last ? actor(last.by) : null };
};

export class TurnWorld {
  readonly labels: Set<string>;
  readonly comments: Comment[] = [];
  /** What the author or a maintainer did that GitHub keeps on the item's timeline, by its GraphQL type. */
  readonly timeline: { type: string; at: string; by: User }[] = [];
  /** Each version's required statuses, its checks' runs and when it arrived. */
  readonly versions: { sha: string; arrived: string; states: string[]; runs: Run[] }[] = [];
  /** Who approved it, each on the version that was newest then. */
  readonly approvals: { by: User; sha: string }[] = [];
  /** Edits of the description, oldest first. */
  readonly edits: Edit[] = [];
  /** Whether its author marks it as a draft, which its timeline dates. */
  draft = false;
  /** Whose account opened it, and its description. */
  author = AUTHOR;
  body = "";
  state: "open" | "closed" = "open";
  /** Whoever closed it last. */
  closedBy: User | null = null;
  /** Whether GitHub can open it again: not once its branch is gone. */
  reopens = true;
  /** Each label a run put on, as GitHub's timeline dates it. */
  readonly labeled: { name: string; at: string }[] = [];
  /** The commits GitHub links to no account. */
  unlinked: string[] = [];
  /** Files of main whose text differs from this checkout's, by path. */
  files: Readonly<Record<string, string>> = {};
  labelWrites = 0;
  private minute = 0;
  private ids = 100;

  readonly kind: "issue" | "pull";

  constructor(kind: "issue" | "pull") {
    this.kind = kind;
    this.labels = new Set(["needs triage"]);
    if (kind === "pull") this.push("success");
  }

  /** The time now; `tick` moves it on, so no two events share one. */
  get now() {
    return new Date(START + this.minute * MINUTE).toISOString();
  }
  tick(minutes = 1) {
    this.minute += minutes;
  }
  get head() {
    return this.versions.at(-1)!;
  }
  nextSha() {
    return String(this.versions.length + 1).padStart(40, "a");
  }
  push(careful: "success" | "failure") {
    this.versions.push({
      sha: this.nextSha(),
      arrived: this.now,
      states: ["success", careful],
      runs: [],
    });
  }
  /** Someone marks it as a draft, or as ready for a review. */
  draftedBy(by: User, draft: boolean) {
    this.draft = draft;
    const type = draft ? "ConvertToDraftEvent" : "ReadyForReviewEvent";
    this.timeline.push({ type, at: this.now, by });
  }
  approvedBy(by: User) {
    this.approvals.push({ by, sha: this.head.sha });
  }
  comment(user: User, body: string) {
    const made = { id: this.ids++, user, body, created_at: this.now, edits: [] as Edit[] };
    this.comments.push(made);
    return made;
  }
  /** `ci` finishes on the newest version: a new run, or a rerun of the one it has. */
  finishCi(conclusion: "success" | "failure") {
    const run = this.head.runs[0] ?? { id: this.ids++, name: "ci", conclusion, jobs: [] };
    run.conclusion = conclusion;
    run.jobs = [
      {
        id: this.ids++,
        run_id: run.id,
        name: "Pull request · Unit tests",
        status: "completed",
        conclusion,
      },
    ];
    this.head.runs = [run];
    return run;
  }

  /** The item as a webhook or a list names it, its labels as they are now. */
  item() {
    return {
      number: NUMBER,
      state: this.state,
      user: this.author,
      body: this.body,
      labels: [...this.labels].map((name) => ({ name })),
      ...(this.kind === "pull" ? { pull_request: { url: "pulls/50" }, draft: this.draft } : {}),
    };
  }
  private pull() {
    return {
      ...this.item(),
      head: { sha: this.head.sha, repo: { full_name: `${AUTHOR.login}/${PROJECT.repo}` } },
      base: { ref: "main" },
    };
  }

  /** The item as GraphQL answers the fields scripts/intake/turn-facts.mjs asks for, with the timeline events `query` names. */
  node(query = "") {
    const { head } = this.kind === "pull" ? this : { head: null };
    return {
      __typename: this.kind === "pull" ? "PullRequest" : "Issue",
      id: "item",
      closed: this.state === "closed",
      number: NUMBER,
      createdAt: new Date(START).toISOString(),
      authorAssociation: this.author === FILER ? "MEMBER" : "NONE",
      author: actor(this.author),
      body: this.body,
      ...newestEdit(this.edits),
      labels: { nodes: [...this.labels].map((name) => ({ name })) },
      comments: {
        pageInfo: { hasPreviousPage: false, startCursor: null },
        nodes: this.comments.map((each) => ({
          id: `comment-${each.id}`,
          url: commentUrl(each.id),
          createdAt: each.created_at,
          ...newestEdit(each.edits),
          body: each.body,
          reactionGroups: Object.entries(REACTIONS).map(([content, name]) => ({
            content,
            viewerHasReacted: each.reactions?.includes(name) ?? false,
          })),
          author: actor(each.user),
        })),
      },
      timelineItems: {
        nodes: this.timeline
          .filter(({ type }) => asksFor(query, this.kind, type))
          .map(({ type, at, by }) => ({ __typename: type, createdAt: at, actor: actor(by) })),
      },
      ...(head && {
        isCrossRepository: true,
        isDraft: this.draft,
        maintainerCanModify: true,
        headRepository: { owner: { __typename: "User" } },
        reviews: {
          nodes: this.approvals.map(({ by, sha }) => ({
            author: actor(by),
            commit: { oid: sha },
          })),
        },
        baseRefName: "main",
        headRefOid: head.sha,
        commits: {
          nodes: [
            {
              commit: {
                oid: head.sha,
                committedDate: head.arrived,
                status: {
                  contexts: REQUIRED.map((context, at) => ({
                    context,
                    state: head.states[at]!.toUpperCase(),
                    targetUrl: STATUS_URL,
                  })),
                },
                checkSuites: { nodes: [{ createdAt: head.arrived }] },
              },
            },
          ],
        },
      }),
    };
  }

  /** The item's timeline as GitHub's REST API lists the events the timer reads. */
  private restTimeline() {
    const events: RestEvent[] = [
      ...this.labeled.map(({ name, at }) => ({
        event: "labeled",
        label: { name },
        created_at: at,
        actor: BOT,
      })),
      ...this.versions.map(({ arrived }) => ({ event: "committed", committer: { date: arrived } })),
      ...this.timeline.flatMap(({ type, at, by }) =>
        REST_EVENTS[type] ? [{ event: REST_EVENTS[type], actor: by, created_at: at }] : [],
      ),
      ...this.comments.map(({ user, body, created_at }) => ({
        event: "commented",
        actor: user,
        body,
        created_at,
      })),
    ];
    return events.toSorted((a, b) =>
      (a.created_at ?? a.committer!.date).localeCompare(b.created_at ?? b.committer!.date),
    );
  }

  /** Every edit of a comment, or of the description, newest first and with the text as it was written, as GitHub keeps them. */
  private history(comment?: string) {
    const text = this.comments.find((each) => String(each.id) === comment);
    const written = text
      ? { at: text.created_at, by: text.user }
      : { at: new Date(START).toISOString(), by: AUTHOR };
    return {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [written, ...(text ?? this).edits]
        .reverse()
        .map(({ at, by }) => ({ editedAt: at, editor: actor(by) })),
    };
  }

  /** actions/github-script's `github` for one run; `held` keeps the run's label writes instead of making them. */
  client(held?: LabelWrite[]) {
    const label = (write: LabelWrite) => {
      if (held) held.push(write);
      else write();
      return { data: {} };
    };
    const graphql = async (query: string) => {
      const text = query.match(/node\(id: "(?:comment-(\d+)|item)"\)/);
      if (text) return { node: { userContentEdits: this.history(text[1]) } };
      // The list of missing basics asks for its pull requests' commits, each under a name of its own.
      if (query.includes(`p${NUMBER}: pullRequest`)) {
        const nodes = this.versions.map(({ sha }) => ({
          commit: {
            oid: sha,
            author: { user: this.unlinked.includes(sha) ? null : { login: AUTHOR.login } },
          },
        }));
        const counts = { number: NUMBER, additions: 8, deletions: 2 };
        return { repository: { [`p${NUMBER}`]: { ...counts, commits: { nodes } } } };
      }
      const found = {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [this.node(query)],
      };
      const none = { ...found, nodes: [] };
      const pull = this.kind === "pull";
      return {
        rateLimit: { cost: 1, remaining: 900 },
        repository: query.includes("issueOrPullRequest")
          ? { issueOrPullRequest: this.node(query) }
          : { issues: pull ? none : found, pullRequests: pull ? found : none },
      };
    };
    return {
      graphql,
      paginate: async (list: (params: Params) => Promise<{ data: unknown }>, params: Params) =>
        (await list(params)).data,
      rest: {
        repos: {
          // main's file as it stands in this checkout, unless the test gives it another text.
          getContent: async ({ path }: { path: string }) => ({
            data: {
              content: Buffer.from(
                this.files[path] ?? readFileSync(join(root, path), "utf8"),
              ).toString("base64"),
            },
          }),
          getCollaboratorPermissionLevel: async ({ username }: { username: string }) => ({
            data: {
              permission: [MAINTAINER.login, FILER.login].includes(username) ? "admin" : "read",
            },
          }),
          listCommitStatusesForRef: async ({ ref }: Params) => ({
            data: REQUIRED.map((context, at) => ({
              context,
              state: this.versions.find((each) => each.sha === ref)?.states[at],
            })),
          }),
        },
        pulls: {
          get: async () => ({ data: this.pull() }),
          list: async () => ({
            data: this.kind === "pull" && this.state === "open" ? [this.pull()] : [],
          }),
          listReviews: async () => ({ data: [] }),
          listReviewComments: async () => ({ data: [] }),
        },
        reactions: {
          createForIssueComment: async ({
            comment_id,
            content,
          }: {
            comment_id: number;
            content: string;
          }) => {
            const comment = this.comments.find((each) => each.id === comment_id)!;
            comment.reactions = [...(comment.reactions ?? []), content];
            return { data: {} };
          },
        },
        actions: {
          listWorkflowRunsForRepo: async ({ head_sha }: { head_sha: string }) => ({
            data: this.versions
              .find((each) => each.sha === head_sha)!
              .runs.map((run) => ({ ...run, status: "completed" })),
          }),
          listJobsForWorkflowRun: async ({ run_id }: { run_id: number }) => ({
            data:
              this.versions.flatMap((each) => each.runs).find((run) => run.id === run_id)?.jobs ??
              [],
          }),
          // Main passes: every failed check is the pull request's own.
          listWorkflowRuns: async () => ({
            data: { workflow_runs: [{ id: 1, conclusion: "success" }] },
          }),
        },
        issues: {
          get: async () => ({ data: { ...this.item(), closed_by: this.closedBy } }),
          listForRepo: async ({ labels }: { labels?: string }) => ({
            data:
              this.state === "open" && (!labels || this.labels.has(labels)) ? [this.item()] : [],
          }),
          listEventsForTimeline: async () => ({ data: this.restTimeline() }),
          update: async ({ state }: { state: "open" | "closed" }) => {
            if (state === "open" && !this.reopens)
              throw Object.assign(new Error("Validation Failed"), { status: 422 });
            this.state = state;
            if (state === "closed") this.closedBy = BOT;
            return { data: {} };
          },
          listComments: async () => ({ data: this.comments.map((each) => ({ ...each })) }),
          createComment: async ({ body }: Params) => ({ data: this.comment(BOT, body!) }),
          updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) => {
            Object.assign(this.comments.find((each) => each.id === comment_id)!, {
              body,
              edits: [{ at: this.now, by: BOT }],
            });
            return { data: {} };
          },
          addLabels: async ({ labels }: { labels: string[] }) =>
            label(() => {
              this.labelWrites++;
              for (const name of labels) {
                this.labels.add(name);
                this.labeled.push({ name, at: this.now });
              }
            }),
          removeLabel: async ({ name }: { name: string }) =>
            label(() => {
              this.labelWrites++;
              this.labels.delete(name);
            }),
        },
      },
    };
  }

  context(eventName: string, payload: Record<string, unknown>) {
    return { repo: PROJECT, eventName, serverUrl: "https://github.com", payload };
  }
  pullEvent(sender: User) {
    return this.context("pull_request_target", { pull_request: { number: NUMBER }, sender });
  }
  commentEvent(comment: Comment) {
    return this.context("issue_comment", { issue: this.item(), comment, sender: comment.user });
  }
  runEvent(run: Run) {
    return this.context("workflow_run", {
      workflow_run: {
        ...run,
        event: "pull_request",
        head_sha: this.head.sha,
        head_repository: { full_name: `${AUTHOR.login}/${PROJECT.repo}` },
      },
    });
  }
}
