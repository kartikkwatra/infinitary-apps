/**
 * Which outside pull requests GitHub's review reads next, and how many (docs/outside-intake.md,
 * "Reviewed on GitHub"). It decides from facts alone, with no model and no network.
 */

import { ACCEPTED } from "../../intake-labels.mjs";
import type { Finding } from "../basics-post.mjs";
import { DAY_ZONE, dayOf } from "../shadow/day.mjs";
import type { TurnItem } from "../turn-facts.mjs";
import { whoseTurn } from "../whose-turn.mjs";

/** The most reviews one Pacific day starts, a second look at the same pull request included; about $4 of the plan each. */
export const REVIEWS_PER_DAY = 60;
/** The most that run at once, since only one run of the workflow goes at a time. A run on the timer starts no more in all. */
export const AT_ONCE = 3;
/** How long a version goes without a push before it is read, so an author still pushing is read once. */
export const SETTLED_AFTER = 30 * 60_000;
/** Times one version and its newest words are tried before a reading that never finished goes to the crew. */
export const MOST_TRIES = 2;
export { DAY_ZONE, dayOf };

export type Kind = "first" | "update" | "reply";
/** What the last run made of a pull request, under its number. `key` names the version and its author's newest act. */
export type Read = Record<string, { key: string; tries: number; done: boolean }>;
export type Owed = { number: number; head: string; key: string; kind: Kind; accepted: boolean; versionAt: number };

/** A pull request no review reads in this run, and why. */
export type Left = { number: number; why: string };

const newest = (times: readonly number[]) => times.reduce((most, at) => Math.max(most, at), Number.NEGATIVE_INFINITY);

/** The version and the author's newest act on it: a review answers each such pair once. */
export const keyOf = (item: TurnItem) => `${item.head}:${newest([item.facts.versionAt ?? 0, ...(item.facts.authorActs ?? [])])}`;

/** Whether a version answers no request, is an answer to one, or is read again for its author's words alone. */
export function kindOf(item: TurnItem): Kind {
  const asked = item.pull?.askedAt ?? null;
  if (asked === null) return "first";
  return (item.facts.versionAt ?? 0) > asked ? "update" : "reply";
}

/** Why a pull request is not read now, or null when it is. `lacks` is what the missing-basics run found on it. */
export function whyNot({ item, lacks, read, now }: { item: TurnItem; lacks: Finding | undefined; read: Read; now: number }): string | null {
  const { pull, facts } = item;
  if (!pull || pull.base !== "main") return "it does not target main";
  if (pull.forkOwner === null) return "the copy it comes from is gone";
  if ((facts.draftedAt ?? null) !== null) return "it is a draft";
  if (!pull.requiredPass) return "a required check has not passed";
  if (pull.passed || pull.passedByGitHub) return "a review passed this version";
  if (pull.approved) return "a maintainer approved this version";
  if (pull.givenBack) return "a review gave this version back to the maintainers";
  if (whoseTurn(facts, now).turn !== "us") return "it is its author's turn";
  if (!lacks || lacks.head !== item.head) return "its missing basics are not read yet";
  if (Object.keys(lacks.missing).length > 0) return "it lacks a basic";
  const last = read[String(item.number)];
  if (last?.key === keyOf(item) && (last.done || last.tries >= MOST_TRIES)) return "it was read as it stands";
  if (kindOf(item) !== "reply" && now - (facts.versionAt ?? 0) < SETTLED_AFTER) return "its newest push is under 30 minutes old";
  return null;
}

/** The pull requests a review owes a reading, answers to a request first, then accepted ones, then those nobody said yes to, oldest first. */
export function owedReviews({ items, findings, read, now }: { items: readonly TurnItem[]; findings: readonly Finding[]; read: Read; now: number }): Owed[] {
  const lacking = new Map(findings.map((row) => [row.number, row]));
  const rank = (owed: Owed) => (owed.kind !== "first" ? 0 : owed.accepted ? 1 : 2);
  return items
    .filter((item) => whyNot({ item, lacks: lacking.get(item.number), read, now }) === null)
    .map((item) => ({
      number: item.number,
      head: item.head as string,
      key: keyOf(item),
      kind: kindOf(item),
      accepted: item.labels.includes(ACCEPTED),
      versionAt: item.facts.versionAt ?? 0,
    }))
    .toSorted((a, b) => rank(a) - rank(b) || a.versionAt - b.versionAt || a.number - b.number);
}

/** Why each of the others is left, in their numbers' order. */
export function leftOut({ items, findings, read, now }: { items: readonly TurnItem[]; findings: readonly Finding[]; read: Read; now: number }): Left[] {
  const lacking = new Map(findings.map((row) => [row.number, row]));
  return items
    .flatMap((item) => {
      const why = whyNot({ item, lacks: lacking.get(item.number), read, now });
      return why === null ? [] : [{ number: item.number, why }];
    })
    .toSorted((a, b) => a.number - b.number);
}

/** How many reviews one run may start, `used` being those the day already started and `most` the run's own limit. */
export const roomFor = (used: number, most = AT_ONCE) => Math.max(0, Math.min(most, REVIEWS_PER_DAY - Math.ceil(used)));

/** The kept record after a run: what it started and what became of it, without pull requests that closed. */
export function keepRead(read: Read, { started, finished, open }: { started: readonly { number: number; key: string }[]; finished: ReadonlySet<number>; open: ReadonlySet<number> }): Read {
  const kept: Read = Object.fromEntries(Object.entries(read).filter(([number]) => open.has(Number(number))));
  for (const { number, key } of started) {
    const last = read[String(number)];
    kept[String(number)] = { key, tries: (last?.key === key ? last.tries : 0) + 1, done: finished.has(number) };
  }
  return kept;
}
