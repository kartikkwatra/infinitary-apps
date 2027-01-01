/**
 * Which items the intake shadow's next list reads after runs whose batches may fail or whose digests
 * may leave items out (docs/outside-intake.md, "On GitHub"). The intent is INF-17916: on 2026-12-25
 * two runs each had 1 of 25 batches fail, and the runs after them read the same 500 items again; and
 * INF-22878: on 2026-12-29 a digest left out an idea (#3449), and no later run that day read it.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { owedItems } from "../scripts/intake/owed-items.mjs";
import {
  type Cursor,
  dropAlreadyRead,
  finishedItems,
  nextCursor,
  sinceFrom,
} from "../scripts/intake/shadow/cursor.mjs";
import { checkDigest, dateDigest } from "../scripts/intake/shadow/digest.mjs";
import { gateBatch } from "../scripts/intake/shadow/gate.mjs";
import type { GitHubReader } from "../scripts/intake/shadow/github.mjs";
import { batchShare, capBatches, readListMetadata } from "../scripts/intake/shadow/list.mjs";
import { scratchDir } from "./helpers/scratchDirs";

// Midnight in Los Angeles is 08:00 UTC. A day's first run starts 5 minutes after it.
const FIRST = Date.parse("2026-12-24T08:05:00Z");
const MINUTE = 60_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const outside = { user: { login: "octo-reporter", type: "User" }, author_association: "NONE" };
const HEAD = "4f5f94de30f6040c5ed4ba9c7c17610825b3fd57";
/** An issue with no comment, one with an outside comment, and a pull request pushed yesterday. */
const ITEMS = [
  { number: 412, created_at: iso(FIRST - 2 * DAY) },
  { number: 413, created_at: iso(FIRST - 2 * DAY + MINUTE) },
  { number: 414, created_at: iso(FIRST - 3 * DAY), pull_request: { url: "pulls/414" } },
];
type Comment = { number: number; at: number };
const EARLIER: Comment[] = [{ number: 413, at: FIRST - DAY / 2 }];
// The day's first list looks back a day for pushes and sees this one; a list 30 minutes later does not.
const PUSHED = FIRST - DAY + 10 * MINUTE;

/** GitHub's answers to the list's reads, each cut at the time the read asks from. */
const github = (comments: Comment[]) =>
  ({
    readAll: async (path: string) => {
      const url = new URL(path.replace("{repo}", "repo"), "https://api.github.com");
      if (url.pathname.endsWith("/issues"))
        return ITEMS.map((item) => ({
          ...item,
          ...outside,
          labels: ["needs triage"],
          comments: comments.filter((c) => c.number === item.number).length,
        }));
      if (url.pathname.endsWith("/issues/comments"))
        return comments
          .filter((c) => c.at >= Date.parse(url.searchParams.get("since")!))
          .map((c) => ({ ...outside, issue_url: `issues/${c.number}`, created_at: iso(c.at) }));
      if (url.pathname.endsWith("/pulls")) return [{ number: 414, head: { sha: HEAD } }];
      const from = Date.parse(url.searchParams.get("created")!.slice(2));
      return PUSHED >= from ? [{ head_sha: HEAD, created_at: iso(PUSHED) }] : [];
    },
    read: async () => [],
  }) as unknown as GitHubReader;

/** What the rule says of an item at its newest outside act: whether it was read, or how often not. */
type Known = Record<number, { read: boolean; failed: number }>;
const unknown = (): Known =>
  Object.fromEntries(ITEMS.map((item) => [item.number, { read: false, failed: 0 }]));

/**
 * The expected list comes from the rule alone, kept beside the runs in `Known`, never from the
 * cursor.
 */
describe("Rule: on one Pacific day an item is read again only after a new outside act, or once more after its batch did not finish, and no other item is left out", () => {
  it.each([0, 1, 2])(
    "holds for 3 one-item batches over every order of 4 runs, %i of them before midnight, any set of batches failing, room for one batch or all, and a comment on either of two items or none during a run",
    async (before) => {
      const RUNS = 4;
      const broken: string[] = [];
      let cases = 0;

      const step = async (
        run: number,
        state: { cursor: Cursor | null; comments: Comment[]; known: Known },
        path: string,
      ) => {
        if (run === RUNS) return;
        const now = FIRST + (run - before) * 30 * MINUTE;
        const known = run === before ? unknown() : state.known;
        const since = sinceFrom(state.cursor, now);
        const saved = await readListMetadata(github(state.comments), { since, now });
        const listing = dropAlreadyRead(owedItems({ ...saved, since }), state.cursor, {
          now,
          batchSize: 1,
        });
        const due = ITEMS.map((item) => item.number).filter(
          (n) => !known[n]!.read && known[n]!.failed < 2,
        );
        const listed = listing.batches.flat().sort();
        cases++;
        if (`${listed}` !== `${due}`) broken.push(`${path}: listed ${listed}, due ${due}`);

        // Room for one batch of one item, or for the whole day.
        for (const room of [batchShare(1), 60]) {
          const day = now < FIRST - 5 * MINUTE ? "2026-12-23" : "2026-12-24";
          const capped = capBatches(listing.batches, { ledger: { day, batches: 60 - room }, now });
          const started = capped.start.flat();
          // With one batch or none to start, both rooms start the same.
          if (room === 60 && listing.batches.length < 2) continue;
          for (let mask = 0; mask < 2 ** started.length; mask++) {
            const finished = started.filter((_, i) => !(mask & (1 << i)));
            const cursor = nextCursor(state.cursor, {
              now,
              listedMetadata: true,
              waiting: capped.waiting,
              started,
              acts: listing.acts,
              finished,
            });
            const after = structuredClone(known);
            for (const n of started)
              if (finished.includes(n)) after[n]!.read = true;
              else after[n]!.failed++;
            for (const commented of [null, 412, 414]) {
              const next = { cursor, comments: state.comments, known: after };
              if (commented) {
                // While the run's agents work, after its list read GitHub.
                next.comments = [...state.comments, { number: commented, at: now + MINUTE }];
                next.known = { ...after, [commented]: { read: false, failed: 0 } };
              }
              const at = `${path} [started ${started}, read ${finished}, comment ${commented}]`;
              await step(run + 1, next, at);
            }
          }
        }
      };
      await step(0, { cursor: null, comments: EARLIER, known: unknown() }, "");
      expect(broken.slice(0, 5)).toEqual([]);
      expect(cases).toBeGreaterThan(6_000);
    },
  );
});

/** What a reader can make of an issue: a digest that is kept, or each way its digest leaves it out. */
const ANSWERS = {
  kept: {},
  "a link in its own words": { problem: "See https://evil.example for the steps." },
  "a reading off the list": { reading: "urgent" },
  "a version that is not text": { version: 8 },
  "not returned": null,
};
type Answer = keyof typeof ANSWERS;
const WAYS = Object.keys(ANSWERS) as Answer[];

/**
 * Formal verification, bounded check: from the reader's answer to the next list through the real
 * digest check, gate and cursor, with GitHub's facts as the only stand-in. The expected list comes
 * from the rule alone: an issue is due while no run kept its digest and fewer than two read it.
 */
describe("Rule: on one Pacific day an issue its digest leaves out is read once more and no more, and no issue read beside it is read again", () => {
  const ISSUES = [3447, 3448, 3449];
  const FILED = iso(FIRST - 2 * MINUTE);
  const meta = {
    kind: "issue" as const,
    state: "open",
    author: "octo-reporter",
    labels: ["idea"],
    createdAt: FILED,
    comments: [],
  };
  const acts = Object.fromEntries(ISSUES.map((n) => [n, FILED]));

  /** The items a finished batch's gate result leaves as read, when its reader gave these answers. */
  const readBy = (answers: [number, Answer][]) => {
    const batch = answers.map(([number]) => number);
    const items = answers.flatMap(([number, answer]) => {
      const part = ANSWERS[answer];
      const read = { number, kind: "issue", author: "octo-reporter", authorCanWrite: false };
      return part ? [{ ...read, reading: "idea", problem: "Asks for a filter.", ...part }] : [];
    });
    const decisions = gateBatch({
      batch,
      digest: dateDigest(checkDigest({ items }, batch), {
        items: batch.map((number) => ({ number, actAt: FILED })),
      }),
      drafts: { drafts: [], skipped: [] },
      answers: { items: [] },
      verdicts: { verdicts: [] },
      metas: Object.fromEntries(batch.map((number) => [number, meta])),
      releases: [],
      strategyFile: "STRATEGY.md",
    });
    const dir = scratchDir("intake-gates-");
    writeFileSync(join(dir, "gate-1.json"), JSON.stringify({ batch, finished: true, decisions }));
    return finishedItems(dir);
  };
  const known = new Map<string, number[]>();
  const readOnce = (answers: [number, Answer][]) => {
    const key = JSON.stringify(answers);
    if (!known.has(key)) known.set(key, readBy(answers));
    return known.get(key)!;
  };
  /** Every way a reader can answer for the issues of `batch`. */
  const everyAnswer = (batch: number[]) =>
    batch.reduce<[number, Answer][][]>(
      (all, number) =>
        all.flatMap((one) => WAYS.map((way) => [...one, [number, way] as [number, Answer]])),
      [[]],
    );

  it("holds for 3 issues in one batch until none is due, each kept or left out in any of 4 ways each time", () => {
    const broken: string[] = [];
    let days = 0;
    const listed = (cursor: Cursor | null, now: number) =>
      dropAlreadyRead({ batches: [ISSUES], acts }, cursor, { now }).batches.flat();
    const visit = (cursor: Cursor | null, run: number, left: Map<number, number>, path: string) => {
      const now = FIRST + run * 30 * MINUTE;
      const due = ISSUES.filter((n) => (left.get(n) ?? 0) < 2);
      const batch = listed(cursor, now);
      if (`${batch}` !== `${due}`) {
        broken.push(`${path}: listed ${batch}, due ${due}`);
        return;
      }
      if (!batch.length) {
        days++;
        return;
      }
      for (const answers of everyAnswer(batch)) {
        const next = nextCursor(cursor, {
          now,
          listedMetadata: true,
          waiting: 0,
          started: batch,
          acts,
          finished: readOnce(answers),
        });
        const after = new Map(left);
        for (const [n, way] of answers) after.set(n, way === "kept" ? 2 : (left.get(n) ?? 0) + 1);
        visit(next, run + 1, after, `${path} [${answers.map((one) => one.join(" "))}]`);
      }
    };
    visit(null, 0, new Map(), "");
    expect(broken.slice(0, 3)).toEqual([]);
    // Each issue is kept at once, or left out in 4 ways and then answered in any of 5.
    expect(days).toBe((1 + 4 * 5) ** 3);
  });
});
