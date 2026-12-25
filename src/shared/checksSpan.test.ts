import { describe, expect, it } from "vitest";
import { checkQueuedWords, checkSnapshotState } from "./checkSnapshot";
import {
  checksDuration,
  checksFinishedAgo,
  checksRestWords,
  checksSpanOf,
  checksSpanWords,
} from "./checksSpan";

// The captain's ask (INF-587): the checks cell says how long the checks have
// been running, or took, rather than when the app last read them. The times
// are main's own checks on a0cf68a2, as GitHub gave them.
const started = Date.parse("2026-10-20T03:30:47Z");
const finished = Date.parse("2026-10-20T03:34:25Z");
const read = Date.parse("2026-10-20T03:40:02Z");

describe("the checks cell's time", () => {
  it("counts running checks from the first start, and finished ones to their finish", () => {
    const running = checksSpanOf({ ci: "pending", ciStartedAt: started });
    expect(running && checksSpanWords("running", running, started + 15 * 60_000)).toBe(
      "running for 15m",
    );
    const passed = checksSpanOf({ ci: "green", ciStartedAt: started, ciFinishedAt: finished });
    // Long after they finished, they still took what they took.
    expect(passed && checksSpanWords("passed", passed, read)).toBe("passed in 3m");
    const failed = checksSpanOf({ ci: "red", ciStartedAt: started, ciFinishedAt: finished });
    expect(failed && checksSpanWords("failed", failed, read)).toBe("failed after 3m");
  });

  // The approved plan for a CI that takes few runs at once: checks their CI holds back say they
  // wait in its queue, timed from when the host created them, never that they run.
  it("says checks waiting in their CI's queue wait there, for as long as they have waited", () => {
    const checks = {
      headSha: "0b91d32",
      items: [
        { name: "test (a)", state: "pending" as const, queued: true as const, queuedAt: started },
        {
          name: "test (b)",
          state: "pending" as const,
          queued: true as const,
          queuedAt: started + 60_000,
        },
      ],
      complete: true,
      absenceDeclared: false,
    };
    const word = checkSnapshotState(checks);
    expect(word).toBe(checkQueuedWords());
    const span = checksSpanOf({ ci: "pending", headSha: "0b91d32", checks });
    expect(span && checksSpanWords(word, span, started + 40 * 60_000)).toBe(
      `${checkQueuedWords()} for 40m`,
    );
    // Once one of them runs, the checks run, counted from that one's start.
    const running = {
      ...checks,
      items: [{ name: "test (a)", state: "pending" as const, startedAt: started + 5 * 60_000 }],
    };
    expect(checkSnapshotState(running)).not.toBe(checkQueuedWords());
  });

  it("shows no time where none stands", () => {
    expect(checksSpanOf({ ci: "pending" })).toBeNull();
    expect(checksSpanOf({ ci: "green", ciStartedAt: started })).toBeNull();
    expect(checksSpanOf({ ci: "merged", ciStartedAt: started, ciFinishedAt: finished })).toBeNull();
    expect(checksSpanOf({})).toBeNull();
  });

  // INF-1555 F21: a refused list is unknown, not a check continuing from the last reported start.
  it("does not attach a growing duration to an unreadable reading", () => {
    expect(
      checksSpanOf({
        ci: "pending",
        ciStartedAt: started,
        ciFinishedAt: finished,
        checks: {
          headSha: "a0cf68a2",
          items: [{ name: "linux-checks", state: "success" }],
          complete: false,
          absenceDeclared: false,
          problem: "GitHub refused access to the remaining checks.",
        },
      }),
    ).toBeNull();
  });

  it("says how long ago finished checks finished", () => {
    expect(checksFinishedAgo(finished, finished + 5 * 60_000)).toBe("5m ago");
    expect(checksFinishedAgo(finished, finished + 20_000)).toBe("just now");
  });

  it("says whole minutes", () => {
    expect(checksDuration(40_000)).toBe("under 1m");
    expect(checksDuration(15 * 60_000 + 59_000)).toBe("15m");
    expect(checksDuration(65 * 60_000)).toBe("1h 05m");
  });

  it("puts the start and the last reading on rest, either part only where it is known", () => {
    const span = checksSpanOf({ ci: "pending", ciStartedAt: started });
    expect(checksRestWords(span, read)).toMatch(
      /^Started \d{1,2}:\d{2}\S* ?\S* · read \d{1,2}:\d{2}/,
    );
    expect(checksRestWords(null, read)).toMatch(/^Read \d{1,2}:\d{2}/);
    expect(checksRestWords(null, null)).toBe("");
  });
});
