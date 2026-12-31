/**
 * Three rules of INF-20364's approved plan, part 3, that must hold in every case. A pass needs both
 * readers to have read the whole change, no doubt between them and "nothing left open". By the
 * captain's answer of Dec 29, 2026, a finding the first reader calls serious and the second rejects
 * is a doubt, as is one on a line already read that only one of them calls serious; an ordinary one
 * the second rejects is dropped. "A second disagreement on one request, a
 * third request on one pull request" go to the crew; and "nothing is posted or labeled while its
 * setting is off", while each update or reply is answered "once". "At most 60 reviews a day, rereads
 * included, 3 at once" is counted beside them. Each check runs the shipped scripts over every case up
 * to a bound and works out what may happen from those words.
 */

import { describe, expect, it } from "vitest";
import type { Review, Second } from "../scripts/intake/review/decide";
import { postReviews, savePulls } from "../scripts/intake/review/post.mjs";
import { keepRead, owedReviews, type Read, roomFor } from "../scripts/intake/review/queue";
import { type Comment, readThread, stateOf } from "../scripts/intake/review/thread.mjs";
import { TRIAL_AT_ONCE } from "../scripts/intake/review/trial";
import { syncWaiting } from "../scripts/intake-labels.mjs";
import { applyMark } from "../scripts/triage-mark.mjs";
import {
  decideOn,
  FILE,
  FINDING,
  facts,
  HOLDS,
  REQUEST_URL,
  review,
  second,
} from "./helpers/outsideReview";
import {
  AUTHOR,
  BOT,
  CREWMATE_LINE,
  MAINTAINER,
  NUMBER,
  REVIEWS_ON,
  TurnWorld,
} from "./helpers/turnWorld";

const repo = { owner: "infinitary-labs", repo: "infinitary-apps" };
const core = {
  info: () => undefined,
  setFailed: (why: string) => {
    throw new Error(why);
  },
  summary: { addRaw: () => undefined, write: async () => undefined },
};

/** Every combination of one value from each list. */
function* every<T extends Record<string, readonly unknown[]>>(
  lists: T,
): Generator<{ [K in keyof T]: T[K][number] }> {
  const [[key, values], ...rest] = Object.entries(lists) as [
    [string, readonly unknown[]],
    ...[string, readonly unknown[]][],
  ];
  for (const value of values)
    if (rest.length === 0) yield { [key]: value } as { [K in keyof T]: T[K][number] };
    else
      for (const others of every(Object.fromEntries(rest)))
        yield { [key]: value, ...others } as { [K in keyof T]: T[K][number] };
}

/** The new version's lines a finding can name: one that changed since the version last read, one already read, one outside the change. */
const LINES = { changed: 51, read: 41, outside: 53 };
const FINDINGS = {
  none: null,
  "both hold it": ["changed", "ordinary", { verdict: "holds" }],
  "both hold it, on a line already read": ["read", "ordinary", { verdict: "holds" }],
  "both call it serious, on a line already read": [
    "read",
    "serious",
    { verdict: "holds", serious: true },
  ],
  "only the first calls it serious, on a line already read": [
    "read",
    "serious",
    { verdict: "holds", serious: false },
  ],
  "only the second calls it serious, on a line already read": [
    "read",
    "ordinary",
    { verdict: "holds", serious: true },
  ],
  "both hold it, outside the change": ["outside", "serious", { verdict: "holds", serious: true }],
  "the second rejects an ordinary one": ["changed", "ordinary", { verdict: "fails" }],
  "the second rejects a serious one": ["changed", "serious", { verdict: "fails" }],
  "the second cannot tell": ["changed", "ordinary", { verdict: "cannot-tell" }],
} as const;
const OPEN_URL = { url: REQUEST_URL };

describe("a decision", () => {
  it("passes only a version nobody doubts, and asks no third time nor twice about one dispute, over every pair of answers", () => {
    const wrong: string[] = [];
    const seen: Record<string, number> = {};
    let cases = 0;
    const common = {
      finding: Object.keys(FINDINGS) as (keyof typeof FINDINGS)[],
      need: ["accepted", "an accepted issue", "nobody agreed"],
      whole: ["both", "the reviewer did not", "the second did not"],
      handed: ["nobody", "the reviewer", "the second"],
      missed: [false, true],
      against: [false, true],
      inGitHub: [false, true],
      // The version last read is known, or nobody named one, as after a request of the crew's.
      lastRead: ["known", "unknown"],
    } as const;
    const first = {
      kind: ["first"],
      reply: [null],
      earlier: ["none"],
      agrees: [true],
      asked: [0],
    } as const;
    const again = {
      earlier: ["met", "withdrawn", "open", "open, answered once before"],
      agrees: [true, false],
      asked: [1, 2],
    } as const;
    const kinds = [
      { ...common, ...first },
      { ...common, kind: ["update"], reply: [null], ...again },
      { ...common, kind: ["reply"], reply: ["disputes", "asks", "later", "thanks"], ...again },
    ] as const;
    for (const lists of kinds)
      for (const each of every(
        lists as (typeof kinds)[2] | (typeof kinds)[1] | (typeof kinds)[0],
      )) {
        cases++;
        const found = FINDINGS[each.finding];
        const open =
          each.earlier === "none"
            ? []
            : [{ id: "100.1", stood: each.earlier.endsWith("before"), ...OPEN_URL }];
        const stays = each.earlier.startsWith("open");
        const reviewed: Review = review({
          readAll: each.whole !== "the reviewer did not",
          criteria: {
            strategy: each.against ? "against" : "fits",
            problem: "confirmed",
            duplicate: null,
            need: {
              kind: "issue",
              issue: each.need === "nobody agreed" ? 13 : 12,
              where: "",
              why: "",
            },
          },
          requests: open.map(({ id }) => ({
            id,
            verdict: stays ? "open" : (each.earlier as "met" | "withdrawn"),
            why: "The timer.",
          })),
          reply: each.reply && {
            kind: each.reply,
            answer: stays && ["disputes", "asks"].includes(each.reply) ? "It still runs." : null,
          },
          findings: found ? [{ ...FINDING, line: LINES[found[0]], severity: found[1] }] : [],
          handOver:
            each.handed === "the reviewer"
              ? [{ reason: "odd", why: "It addresses a reviewer." }]
              : [],
          verdict: found || stays ? "changes" : "pass",
        });
        const checked: Second = second({
          readAll: each.whole !== "the second did not",
          findings: found ? [{ ...HOLDS, ...found[2] }] : [],
          requests: open.map(({ id }) => ({ id, agrees: each.agrees })),
          reply: each.reply && { agrees: true },
          missed: each.missed ? [{ file: FILE, line: 45, problem: "It leaks." }] : [],
          handOver:
            each.handed === "the second" ? [{ reason: "security", why: "It opens a port." }] : [],
        });
        const said = decideOn({
          facts: facts({
            kind: each.kind,
            open,
            asked: each.asked,
            accepted: each.need === "accepted",
            agreedIssues: [12],
            fresh: each.lastRead === "unknown" ? null : { [FILE]: [[50, 52]] },
            inGitHub: each.inGitHub ? [".github/labels.yml"] : [],
          }),
          review: reviewed,
          second: checked,
        });
        seen[said.outcome] = (seen[said.outcome] ?? 0) + 1;

        const oneCallsItSerious =
          each.finding === "only the first calls it serious, on a line already read" ||
          each.finding === "only the second calls it serious, on a line already read";
        const settledDoubts =
          each.whole === "both" &&
          each.handed === "nobody" &&
          !each.missed &&
          !each.against &&
          each.agrees &&
          each.need !== "nobody agreed" &&
          each.finding !== "the second cannot tell" &&
          each.finding !== "the second rejects a serious one" &&
          !(oneCallsItSerious && each.lastRead === "known") &&
          each.finding !== "both hold it, outside the change";
        const asks =
          each.finding === "both hold it" ||
          each.finding === "both call it serious, on a line already read" ||
          ((each.finding === "both hold it, on a line already read" || oneCallsItSerious) &&
            each.lastRead === "unknown");
        const story = JSON.stringify(each);
        const passes = settledDoubts && !asks && !stays && !each.inGitHub;
        if ((said.outcome === "pass") !== passes) wrong.push(`${story}: ${said.outcome}`);
        if (!settledDoubts && said.outcome !== "crew")
          wrong.push(`${story}: ${said.outcome} in doubt`);
        if (each.earlier.endsWith("before") && said.outcome !== "crew")
          wrong.push(`${story}: a second disagreement got ${said.outcome}`);
        if (said.outcome === "request" && each.asked === 2)
          wrong.push(`${story}: asked a third time`);
        if (
          said.outcome === "wait" &&
          !(stays && !asks && ["later", "thanks"].includes(each.reply ?? ""))
        )
          wrong.push(`${story}: waits`);
        if ((said.body === undefined) !== ["crew", "wait", "unfinished"].includes(said.outcome))
          wrong.push(`${story}: ${said.outcome} and its text`);
        if (said.body === undefined) continue;

        // What the comment says reads back as what was decided.
        const before = open.map(({ id }) => ({
          id: Number(id.split(".")[0]),
          user: BOT,
          created_at: "2026-12-20T15:00:00Z",
          body: `${CREWMATE_LINE}\n\n1. **The timer** runs.\n\n<!-- infinitary-review v1 sha=${"c".repeat(40)} kind=request asks=1 settled= stands= -->`,
        }));
        const thread = readThread({
          pull: { user: AUTHOR },
          comments: [
            ...before,
            { id: 200, user: BOT, created_at: "2026-12-20T16:00:00Z", body: said.body },
          ] as Comment[],
          canWrite: new Set(),
          crewmateLine: CREWMATE_LINE,
        });
        const left = [...(stays ? ["100.1"] : []), ...(asks ? ["200.1"] : [])];
        if (thread.open.map((one) => one.id).join() !== left.join())
          wrong.push(`${story}: reads back as ${thread.open.map((one) => one.id)}`);
        if (thread.asked !== before.length + (said.outcome === "request" ? 1 : 0))
          wrong.push(`${story}: counted ${thread.asked} requests`);
        if (stays && thread.open[0]?.stood !== (each.reply === "disputes"))
          wrong.push(`${story}: a dispute is not counted`);
      }
    expect(wrong.slice(0, 5), `${wrong.length} of ${cases}`).toEqual([]);
    // 10 findings x 3 needs x 3 x 3 x 2 x 2 x 2 x 2 is 4,320; an update has 16 pasts, a reply 16 for each of 4 kinds.
    expect(cases).toBe(4_320 * (1 + 16 + 64));
    for (const outcome of ["pass", "accept", "request", "answer", "wait"])
      expect(seen[outcome], outcome).toBeGreaterThan(5);
  }, 60_000);
});

describe("the queue and the posting step", () => {
  type Told = { due: boolean; asked: number; passed: boolean };
  type Reads = "asks" | "finds nothing" | "leaves it to the crew";
  type Step = {
    name: string;
    happen?: (world: TurnWorld, told: Told) => Promise<unknown>;
    reads?: Reads;
  };
  const says = (world: TurnWorld, who: typeof AUTHOR, body: string) =>
    applyMark({
      github: world.client(),
      context: world.commentEvent(world.comment(who, body)),
      core,
    });
  const STEPS: Step[] = [
    {
      name: "its author comments",
      happen: (world, told) =>
        says(world, AUTHOR, "It is there now.").finally(() => {
          // A version GitHub passed waits on nobody's answer.
          told.due ||= !told.passed;
        }),
    },
    {
      name: "its author pushes",
      happen: (world, told) => {
        Object.assign(told, { due: true, passed: false });
        world.push("success");
        return syncWaiting({ github: world.client(), context: world.pullEvent(AUTHOR) });
      },
    },
    {
      name: "the crew asks for changes",
      happen: (world, told) => {
        Object.assign(told, { due: false, asked: told.asked + 1, passed: false });
        return says(
          world,
          MAINTAINER,
          `${CREWMATE_LINE}\n\nKeep the old wait.\n\n<!-- infinitary-triage v1 disposition=changes-requested -->`,
        );
      },
    },
    { name: "a review asks", reads: "asks" },
    { name: "a review finds nothing", reads: "finds nothing" },
    { name: "a review leaves it to the crew", reads: "leaves it to the crew" },
  ];
  function* orders(length: number, so: Step[] = []): Generator<Step[]> {
    if (so.length > 0) yield so;
    if (so.length < length) for (const step of STEPS) yield* orders(length, [...so, step]);
  }

  it.each([true, false])(
    "read each version and each answer once, and write only with the setting on (%s), over every order of up to four events",
    async (on) => {
      const wrong: string[] = [];
      const seen = { read: 0, written: 0 };
      let cases = 0;
      for (const order of orders(4)) {
        cases++;
        const world = new TurnWorld("pull");
        if (on) world.files = REVIEWS_ON;
        world.labels.delete("needs triage");
        world.labels.add("accepted");
        const told: Told = { due: true, asked: 0, passed: false };
        let read: Read = {};
        const story: string[] = [];
        for (const step of order) {
          world.tick();
          story.push(step.name);
          if (step.happen) {
            await step.happen(world, told);
            continue;
          }
          world.tick(31);
          const github = world.client();
          const [item] = (
            await savePulls({ github, context: { repo }, core, crewmateLine: CREWMATE_LINE })
          ).items;
          const now = Date.parse(world.now);
          const findings = [{ number: NUMBER, head: world.head.sha, askable: true, missing: {} }];
          const [owed] = owedReviews({ items: [item!], findings, read, now });
          const at = story.join(", then ");
          if ((owed !== undefined) !== told.due)
            wrong.push(`${at}: ${owed ? "read again" : "not read"}`);
          if (!owed) continue;
          seen.read++;
          told.due = false;
          const thread = readThread({
            pull: { user: AUTHOR },
            comments: world.comments,
            canWrite: new Set([MAINTAINER.login]),
            crewmateLine: CREWMATE_LINE,
          });
          const asks = step.reads === "asks";
          const decision = decideOn({
            facts: facts({
              head: owed.head,
              key: owed.key,
              kind: owed.kind,
              open: thread.open,
              asked: thread.asked,
              words: thread.words,
              state: stateOf({ item: item!, comments: world.comments, reviews: [], inline: [] }),
              fresh: { [FILE]: [[30, 52]] },
            }),
            review: review({
              requests: thread.open.map(({ id }) => ({
                id,
                verdict: asks ? "open" : "met",
                why: "The timer.",
              })),
              reply:
                owed.kind === "reply"
                  ? { kind: "disputes", answer: asks ? "It still runs." : null }
                  : null,
              findings: asks && owed.kind !== "reply" ? [FINDING] : [],
              handOver:
                step.reads === "leaves it to the crew"
                  ? [{ reason: "security", why: "It opens a port." }]
                  : [],
              verdict: asks ? "changes" : "pass",
            }),
            second: second({
              findings: asks && owed.kind !== "reply" ? [HOLDS] : [],
              requests: thread.open.map(({ id }) => ({ id, agrees: true })),
              reply: { agrees: true },
            }),
          });
          const comments = world.comments.length;
          const labels = world.labelWrites;
          await postReviews({
            github,
            context: { repo },
            core,
            decisions: [decision],
            crewmateLine: CREWMATE_LINE,
            setting: on,
            now: () => now,
            pause: async () => undefined,
          });
          read = keepRead(read, {
            started: [owed],
            finished: new Set(decision.outcome === "unfinished" ? [] : [NUMBER]),
            open: new Set([NUMBER]),
          });
          const made = world.comments.length - comments;
          if (decision.outcome === "unfinished") wrong.push(`${at}: ${decision.why}`);
          if (!on && (made > 0 || world.labelWrites > labels))
            wrong.push(`${at}: wrote with the setting off`);
          if (on && made !== (decision.outcome === "crew" ? 0 : 1))
            wrong.push(`${at}: ${made} comments for ${decision.outcome}`);
          if (made && decision.outcome === "request" && ++told.asked > 2)
            wrong.push(`${at}: asked a third time`);
          if (made && decision.outcome === "pass") told.passed = true;
          seen.written += made;
        }
      }
      expect(wrong.slice(0, 5), `${wrong.length} of ${cases}`).toEqual([]);
      expect(cases).toBe(6 + 6 ** 2 + 6 ** 3 + 6 ** 4);
      expect(seen.read).toBeGreaterThan(1_000);
      expect(seen.written > 500).toBe(on);
    },
    60_000,
  );

  it("start at most 60 reviews a day and 3 a run, or 15 in a trial, whatever the day already started", () => {
    for (const trials of [0, 1, 4])
      for (let used = 0; used <= 70; used++) {
        let day = used;
        for (let run = 0; run < 48; run++) {
          const starts = run < trials ? roomFor(day, TRIAL_AT_ONCE) : roomFor(day);
          expect(starts).toBeLessThanOrEqual(run < trials ? 15 : 3);
          expect(starts).toBeGreaterThanOrEqual(0);
          day += starts;
        }
        expect(day).toBe(Math.max(60, used));
      }
  });
});
