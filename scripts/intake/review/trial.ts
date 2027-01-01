/**
 * Past versions of outside pull requests as they stood at a moment, for a trial of GitHub's review
 * against answers people already gave (docs/outside-intake.md, "Reviewed on GitHub", "A trial"). What
 * was said, labeled, closed or merged after the moment would show the reader the answer, so
 * every read here leaves it out or refuses the version. Two things are today's: the titles of the other
 * open pull requests (`openAt`), and the account GitHub links each commit to. It decides nothing and writes nothing.
 */

import { ACCEPTED } from "../../intake-labels.mjs";
import type { Objects } from "../basics.ts";
import { apiHeaders, type GitHubReader } from "../shadow/github.mjs";
import type { TurnItem } from "../turn-facts.mjs";
import type { Kind, Owed } from "./queue.ts";

/** The most past versions one run reads: about an hour and a half at three at once. */
export const TRIAL_AT_ONCE = 15;

export type Version = { number: number; head: string; kind: Kind; at: number };

const VERSION = /^([1-9]\d{0,6})@([0-9a-f]{40})@(first|update|reply)@(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/;

/** The versions a run was started with, as `number@commit@kind@moment`, spaces or commas between them. */
export function readVersions(text: string): Version[] {
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((each) => {
      const [, number, head, kind, moment] = VERSION.exec(each) ?? [];
      if (!number || !Number.isFinite(Date.parse(moment as string))) throw new Error(`Not a past version: ${each}`);
      return { number: Number(number), head: head as string, kind: kind as Kind, at: Date.parse(moment as string) };
    });
}

type Event = { event: string; created_at?: string; label?: { name: string }; rename?: { from: string }; dismissed_review?: { review_id: number; state: string } };
type Dated = { id: number; node_id: string; body?: string | null; created_at?: string; updated_at?: string };
type Review = Omit<Dated, "created_at" | "updated_at"> & { submitted_at?: string | null; state?: string };
type Line = Dated & { pull_request_review_id?: number | null };

/** Labels, title and whether it is open at `at`, from GitHub's own dated events. */
export function stoodAt(events: readonly Event[], now: { title: string }, at: number): { labels: string[]; title: string; open: boolean } {
  const labels = new Set<string>();
  let open = true;
  let title: string | null = null;
  for (const each of events) {
    const later = Date.parse(each.created_at ?? "") > at;
    if (each.event === "renamed" && later) title ??= each.rename?.from ?? null;
    if (later) continue;
    if (each.event === "labeled" && each.label) labels.add(each.label.name);
    if (each.event === "unlabeled" && each.label) labels.delete(each.label.name);
    if (each.event === "closed") open = false;
    if (each.event === "reopened") open = true;
  }
  return { labels: [...labels], title: title ?? now.title, open };
}

/** Every version of one text's words, newest first, the original included; empty when nobody edited it. */
export type Edits = (id: string) => Promise<{ at: number; text: string | null }[]>;

const EDITS = `query($id: ID!) { node(id: $id) { ... on Comment { userContentEdits(first: 100) { pageInfo { hasNextPage } nodes { editedAt diff } } } } }`;

/** Reads those versions from GitHub's GraphQL API, the one place that keeps them: each edit's `diff` is the whole text after it. */
export function editsReader(token: string | undefined): Edits {
  return async (id) => {
    const response = await fetch("https://api.github.com/graphql", { method: "POST", headers: apiHeaders(token), body: JSON.stringify({ query: EDITS, variables: { id } }) });
    const edits = response.ok ? (await response.json()).data?.node?.userContentEdits : null;
    if (!edits) throw new Error(`GitHub did not say how a text was edited (${response.status})`);
    if (edits.pageInfo.hasNextPage) throw new Error("a text was edited more than 100 times");
    return edits.nodes.map((each: { editedAt: string; diff: string | null }) => ({ at: Date.parse(each.editedAt), text: each.diff }));
  };
}

/** A text's words at `at` and when they were last changed; one whose words then GitHub no longer keeps is refused. */
async function wordsAt(edits: Edits, { node_id: id, body }: { node_id: string; body?: string | null }, at: number): Promise<{ body: string; edited: number | null }> {
  const versions = await edits(id);
  if (versions.length === 0) return { body: body ?? "", edited: null };
  const then = versions.filter((each) => each.at <= at).toSorted((a, b) => b.at - a.at)[0];
  if (typeof then?.text !== "string") throw new Error("GitHub does not say what a text held then");
  return { body: then.text, edited: then.at };
}

const missing = (path: string) => Object.assign(new Error(`${path} was not there yet`), { status: 404 });

/**
 * A reader that answers what `prepare` in ./list.ts asks as GitHub would have at `at`. Any other path
 * is refused, since nobody has said what it held then.
 */
export function asItStood(gh: GitHubReader, edits: Edits, { number, head, at }: Version): GitHubReader {
  const events = (item: string) => gh.readAll(`/{repo}/issues/${item}/timeline?per_page=100`) as Promise<Event[]>;
  const paths = { comments: `/{repo}/issues/${number}/comments?per_page=100`, reviews: `/{repo}/pulls/${number}/reviews?per_page=100`, lines: `/{repo}/pulls/${number}/comments?per_page=100` };
  const isThen = (iso: string | null | undefined) => Date.parse(iso ?? "") <= at;
  /** A review tells no time of an edit, so each one's history is read; one dismissed since had another state then. */
  const reviewsThen = async () => {
    const [reviews, dated] = await Promise.all([gh.readAll(paths.reviews) as Promise<Review[]>, events(String(number))]);
    const dismissed = new Map(dated.flatMap(({ event, created_at: when, dismissed_review: review }) => (event === "review_dismissed" && review && !isThen(when) ? [[review.review_id, review.state.toUpperCase()] as const] : [])));
    return Promise.all(reviews.filter((each) => isThen(each.submitted_at)).map(async (each) => ({ ...each, state: dismissed.get(each.id) ?? each.state, body: (await wordsAt(edits, each, at)).body })));
  };
  return {
    get calls() {
      return gh.calls;
    },
    async read(path) {
      if (/^\/\{repo\}\/collaborators\/[^/]+\/permission$/.test(path) || /^\/\{repo\}\/commits\/[0-9a-f]{40}$/.test(path)) return gh.read(path);
      if (path === `/{repo}/pulls/${number}`) {
        const pull = await gh.read(path);
        // Named one by one: GitHub's other fields say what the pull request is now.
        return { number, user: pull.user, title: stoodAt(await events(String(number)), pull, at).title, body: (await wordsAt(edits, pull, at)).body, head: { sha: head } };
      }
      const [, item] = /^\/\{repo\}\/issues\/(\d+)$/.exec(path) ?? [];
      if (!item) throw new Error(`A trial does not read ${path}`);
      const issue = await gh.read(path);
      if (Date.parse(issue.created_at) > at) throw missing(path);
      const then = stoodAt(await events(item), issue, at);
      return { number: issue.number, pull_request: issue.pull_request, title: then.title, body: (await wordsAt(edits, issue, at)).body, state: then.open ? "open" : "closed", labels: then.labels.map((name) => ({ name })) };
    },
    async readAll(path) {
      if (path === paths.reviews) return reviewsThen();
      if (path !== paths.comments && path !== paths.lines) throw new Error(`A trial does not read ${path}`);
      // A line comment keeps the time it was drafted, and nobody else sees it until its review is submitted.
      const unseen = new Set(path === paths.lines ? ((await gh.readAll(paths.reviews)) as Review[]).filter((each) => !isThen(each.submitted_at)).map((each) => each.id) : []);
      const rows = ((await gh.readAll(path)) as Line[]).filter((each) => isThen(each.created_at) && !unseen.has(each.pull_request_review_id ?? 0));
      return Promise.all(
        rows.map(async (each) => {
          if (isThen(each.updated_at)) return each;
          const { body, edited } = await wordsAt(edits, each, at);
          return { ...each, body, updated_at: edited === null ? each.created_at : new Date(edited).toISOString() };
        }),
      );
    },
  };
}

/** The commit `main` was at, on its own line of merges. */
export async function mainAt(objects: Objects, at: number): Promise<string> {
  const found = (await objects.read("rev-list", "-1", "--first-parent", `--before=${new Date(at).toISOString()}`, "HEAD")).trim();
  if (!found) throw new Error("main had no commit then");
  return found;
}

/** The other pull requests open at `at`, from every pull request's own dates. */
export const openAt = (pulls: readonly { number: number; title: string; created_at: string; closed_at: string | null }[], at: number) =>
  pulls.filter((each) => Date.parse(each.created_at) <= at && (each.closed_at === null || Date.parse(each.closed_at) > at)).map(({ number, title }) => ({ number, title }));

/** What the list would have said of the version, with nothing a posting step could take for the pull request's state now. */
export async function owedThen(gh: GitHubReader, { number, head, kind, at }: Version): Promise<{ item: TurnItem; owed: Owed }> {
  const { labels } = stoodAt((await gh.readAll(`/{repo}/issues/${number}/timeline?per_page=100`)) as Event[], { title: "" }, at);
  const owed: Owed = { number, head, key: `trial:${head}:${kind}:${at}`, kind, accepted: labels.includes(ACCEPTED), versionAt: at };
  return { item: { number, head, labels, facts: {} } as unknown as TurnItem, owed };
}
