/**
 * The rule a reworked merge card keeps while its change is at a newer
 * version than the card shows (docs/card-threads.md, "A reworked merge
 * card"; the captain's ask that it comes back once its merge is theirs to
 * decide): it stays away exactly while its crewmate's work, the version's
 * checks, a wake it can take, a task the change cannot merge before or a
 * review of that version is still ahead, or one of the last two ended within
 * the handoff's bound and the card is not revised yet; and it comes back in
 * every other case, among them when the crewmate needs the captain.
 *
 * A bounded check: every case of those facts below, run on the real
 * `reworkHold`, with the expected answer worked out from the rule.
 */

import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import type { CompletionOffer, TaskDelivery } from "../storage/taskRecordTypes";
import { HANDOFF_MS, type ReworkHold, type ReworkHoldHost, reworkHold } from "./reworkHold";

const TASK = "8e6a308a";
const CARD = "card-8e6a308a-merge-meter";
const LIFECYCLE = "lifecycle-1";
const SHOWN = "1f0c2a7be4d95c3b8e6f7a0d9c1b2e3f4a5b6c7d";
const NEWER = "6a3e9d1c0b7f8e2d4c5a6b7e8f9d0c1b2a3e4f5d";
const SHOWN_AT = 1_796_949_000_000;
const REPLY_AT = SHOWN_AT + 60_000;
const NOW = REPLY_AT + 10 * 60_000;

const YES_NO = [false, true];
/** The wait on the captain its crewmate declared: none, one naming this card or no card, one naming another. */
const captainWaits = ["none", "this card", "no card", "another card"] as const;
/** When a task or review was last read holding the card: never, inside the bound, its last millisecond, at it. */
const waitedAgo = [undefined, 0, HANDOFF_MS - 1, HANDOFF_MS];
/** The change where it is pushed, or a local-only one, whose newer version is its committed tip. */
const places = ["same version", "newer version", "newer local commit"] as const;

type Facts = {
  place: (typeof places)[number];
  work: "none" | "job" | "turn" | "read";
  checks: boolean;
  wake: boolean;
  blocker: boolean;
  review: boolean;
  closes: boolean;
  revised: boolean;
  captainWait: (typeof captainWaits)[number];
  backlog: boolean;
  ago: number | undefined;
};

function offer(offerId: string, headSha: string, at: number): CompletionOffer {
  return { cardId: CARD, offerId, headSha, at };
}

function verdict(facts: Facts) {
  const local = facts.place === "newer local commit";
  const wait = {
    none: undefined,
    "this card": { at: NOW, reason: "pick one", cardId: CARD },
    "no card": { at: NOW, reason: "pick one" },
    "another card": { at: NOW, reason: "pick one", cardId: "card-8e6a308a-colors" },
  }[facts.captainWait];
  const delivery = {
    mode: local ? "local-only" : "queue-pr",
    completionOffers: [
      offer("offer-1", SHOWN, SHOWN_AT),
      ...(facts.revised ? [offer("offer-2", NEWER, REPLY_AT + 2)] : []),
    ],
    ...(local
      ? { localTip: { head: NEWER, at: REPLY_AT + 1 } }
      : { headSha: facts.place === "same version" ? SHOWN : NEWER }),
    ...(facts.checks ? { ciWatch: { since: REPLY_AT, readAt: NOW } } : {}),
    ...(wait ? { captainWait: wait } : {}),
  } as unknown as TaskDelivery;
  const record = {
    id: TASK,
    status: "active",
    activity: facts.work === "turn" ? "running" : "idle",
    idleSince: facts.work === "turn" ? null : REPLY_AT,
    branch: "inf/fix-the-meter",
    backlogSince: facts.backlog ? NOW : null,
    delivery,
  } as unknown as TaskRecord;
  const card = {
    id: CARD,
    author: "crewmate",
    taskId: TASK,
    lifecycleId: LIFECYCLE,
    offerId: facts.revised ? "offer-2" : "offer-1",
    sentBackAt: REPLY_AT,
    awaiting: "close-out",
    title: "The meter reads true",
    body: "<p>The meter reads true.</p>",
    actions: [
      {
        id: "merge",
        label: "Merge",
        default: true,
        effect: { kind: "merge", after: facts.closes ? "close" : "keep" },
      },
    ],
  } as unknown as Card;
  const host: ReworkHoldHost = {
    now: () => NOW,
    tasks: { get: (id) => (id === TASK ? record : undefined) },
    cardStore: { lastAvailableOffer: () => "offer-1" },
    readOwed: () => facts.work === "read",
    jobRunning: () => facts.work === "job",
    witnesses: () => ({ deliverable: facts.wake, accountHeld: false, outOfReach: false }),
    stuck: () => false,
    waitsForUpdate: () => false,
    blockerAhead: () => facts.blocker,
    reviewAhead: (_record, head) => facts.review && head === NEWER,
  };
  return reworkHold(card, host, facts.ago === undefined ? undefined : NOW - facts.ago);
}

/** What the rule says holds the card, worked out from the facts alone. */
function expected(facts: Facts): ReworkHold | undefined {
  if (facts.work !== "none") return facts.work;
  if (facts.place === "same version") return undefined;
  // A local commit the card does not offer yet, two hours at most from the reply (#483).
  if (facts.place === "newer local commit" && !facts.revised) return "tip";
  if (facts.place === "newer version" && facts.checks) return "checks";
  if (facts.place === "newer version" && facts.wake) return "wake";
  if (facts.backlog || facts.captainWait === "this card" || facts.captainWait === "no card")
    return undefined;
  if (facts.blocker && facts.closes) return "blocker";
  if (facts.review) return "review";
  const justEnded = facts.ago !== undefined && facts.ago < HANDOFF_MS;
  return justEnded && !facts.revised ? "handoff" : undefined;
}

describe("what keeps a reworked merge card away while its change is newer", () => {
  it("holds it exactly while something the app or crew still moves stands before its merge", () => {
    let cases = 0;
    const wrong: string[] = [];
    for (const place of places)
      for (const work of ["none", "job", "turn", "read"] as const)
        for (const checks of YES_NO)
          for (const wake of YES_NO)
            for (const blocker of YES_NO)
              for (const review of YES_NO)
                for (const closes of YES_NO)
                  for (const revised of YES_NO)
                    for (const captainWait of captainWaits)
                      for (const backlog of YES_NO)
                        for (const ago of waitedAgo) {
                          const facts: Facts = {
                            place,
                            work,
                            checks,
                            wake,
                            blocker,
                            review,
                            closes,
                            revised,
                            captainWait,
                            backlog,
                            ago,
                          };
                          const got = verdict(facts)?.hold;
                          const want = expected(facts);
                          if (got !== want)
                            wrong.push(
                              `${JSON.stringify(facts)}: held for ${got}, expected ${want}`,
                            );
                          cases += 1;
                        }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(cases).toBe(3 * 4 * 2 ** 6 * 4 * 2 * 4);
  });
});
