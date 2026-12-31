import { describe, expect, it } from "vitest";
import {
  advance,
  type Judgment,
  judge,
  type Look,
  type Question,
  readsNow,
  type Watch,
} from "../scripts/android-soak.ts";

// INF-23272's approved plan (docs/android/release-steps.md, "Pass and stop"): one full day with testers, 25 phones,
// one each on Android 16 and 17, and no new crash, freeze or blocking report; in public a new crash on two people, then
// 1.09% crashes or 0.47% freezes. Missing or stale readings never pass, and a stop after release halts the build.
const HOUR = 3_600_000;
const START = Date.parse("2026-12-30T18:00:00Z");
const NOON = START + 25 * HOUR;

const phones = (used: number, sixteen = 1, seventeen = 1, crashed = 0, frozen = 0) => ({
  at: NOON,
  value: { used, byApi: { "36": sixteen, "37": seventeen }, crashed, frozen },
});
const crash = (people: number, id = "c4f1") => ({ id, kind: "crash" as const, people });
const good: Question = {
  audience: "testers",
  since: START,
  hours: 24,
  known: [],
  now: NOON,
  readings: {
    play: { at: NOON - 20 * HOUR, value: [] },
    rates: null,
    phones: phones(25),
    reports: { at: NOON - HOUR / 2, value: "none" },
  },
};
const reading = (change: Partial<Question["readings"]>, more: Partial<Question> = {}): Judgment =>
  judge({ ...good, ...more, readings: { ...good.readings, ...change } });

describe("the verdict", () => {
  it("passes in the one case out of every mix of readings where each is fresh and over its bar", () => {
    const old = <T extends { at: number }>(value: T, hours: number) => ({
      ...value,
      at: NOON - hours * HOUR,
    });
    // The first of each list is the only one that may pass.
    const cases = {
      since: [START, null, NOON - 23.9 * HOUR],
      play: [
        good.readings.play,
        null,
        { at: NOON - 49 * HOUR, value: [] },
        { at: NOON + HOUR, value: [] },
        { at: NOON, value: [crash(1)] },
        { at: NOON, value: [{ ...crash(1), kind: "freeze" as const }] },
      ],
      phones: [
        phones(25),
        null,
        old(phones(40), 3),
        phones(24),
        phones(25, 0),
        phones(25, 1, 0),
        phones(25, 1, 1, 1),
        phones(25, 1, 1, 0, 1),
      ],
      reports: [
        good.readings.reports,
        null,
        { at: START + 23 * HOUR, value: "none" as const },
        { at: NOON, value: "blocking" as const },
      ],
    };
    const passed: string[] = [];
    let tried = 0;
    cases.since.forEach((since, a) => {
      cases.play.forEach((play, b) => {
        cases.phones.forEach((counted, c) => {
          cases.reports.forEach((reports, d) => {
            tried++;
            const { verdict } = reading({ play, phones: counted, reports }, { since });
            if (verdict === "pass") passed.push(`${a}${b}${c}${d}`);
            // The last kinds of each list are faults: they stop a build whatever else is missing.
            const fault = b >= 4 || c >= 6 || d === 3;
            expect(verdict === "stop", `${a}${b}${c}${d}`).toBe(fault);
          });
        });
      });
    });
    expect(tried).toBe(576);
    expect(passed).toEqual(["0000"]);
  });

  it("takes six hours for a fix alone", () => {
    const since = NOON - 6.5 * HOUR;
    expect(reading({}, { since, hours: 6 }).verdict).toBe("pass");
    expect(reading({}, { since }).missing).toEqual([
      "testers have not had it for 24 hours",
      "testers' reports are not read since their time ended",
    ]);
  });

  it("stops a public build for a crash on two people, and once Google shows rates only for the rates", () => {
    const verdict = (people: number, rates: [number | null, number | null], crashed = 0) =>
      reading(
        {
          play: { at: NOON, value: [crash(people)] },
          phones: phones(60, 1, 1, crashed),
          rates: { at: NOON - 30 * HOUR, value: { crash: rates[0], freeze: rates[1] } },
        },
        { audience: "everyone" },
      ).verdict;
    expect(verdict(1, [null, null])).toBe("wait");
    expect(verdict(2, [null, null])).toBe("stop");
    expect(verdict(1, [null, null], 2)).toBe("stop");
    expect(verdict(9, [0.0108, 0.0046])).toBe("wait");
    expect(verdict(1, [0.0109, 0])).toBe("stop");
    expect(verdict(1, [0, 0.0047])).toBe("stop");
  });
});

/** A build on its way, as Google Play and its people make it: each event changes it, then the check looks. */
type World = {
  now: number;
  testers: Look["testers"];
  everyone: Look["everyone"];
  stopped: boolean;
  confirmedAt: number | null;
  people: Record<string, number>;
  unread: boolean;
  watch: Watch | null;
  /** What the captain accepted by publishing or resuming over it, from what a look had shown. */
  accepted: string[];
  shown: string[];
};

const EVENTS: Record<string, (world: World) => boolean> = {
  "testers get it": (w) => {
    if (w.testers !== "none") return false;
    w.testers = "live";
    w.confirmedAt = w.now;
    return true;
  },
  "the captain publishes": (w) => {
    if (w.testers !== "live" || w.stopped || w.everyone === "live") return false;
    w.everyone = "live";
    w.accepted = [...w.accepted, ...w.shown];
    return true;
  },
  "crash A, one more person": (w) => {
    w.people.A = (w.people.A ?? 0) + 1;
    return w.testers !== "none";
  },
  "crash B, two people": (w) => {
    if (w.people.B || w.testers === "none") return false;
    w.people.B = 2;
    return true;
  },
  "a halt lands": (w) => {
    if (w.testers !== "live" || w.stopped) return false;
    w.stopped = true;
    if (w.everyone === "live") w.everyone = "halted";
    else w.testers = "halted";
    return true;
  },
  "Play refuses a halt": (w) => {
    if (w.testers !== "live" || w.stopped) return false;
    w.stopped = true;
    return true;
  },
  "the captain resumes it": (w) => {
    if (!w.stopped) return false;
    w.stopped = false;
    w.accepted = [...w.accepted, ...w.shown];
    if (w.everyone === "halted") w.everyone = "live";
    if (w.testers === "halted") w.testers = "live";
    return true;
  },
  "readings fail or come back": (w) => {
    w.unread = !w.unread;
    return true;
  },
  "a day passes": (w) => {
    w.now += 24 * HOUR;
    return true;
  },
};

function lookAt(w: World) {
  const live = w.everyone === "live" || w.everyone === "halted";
  const value = Object.entries(w.people).map(([id, people]) => crash(people, id));
  const seen = advance(w.watch, {
    now: w.now,
    build: "20",
    version: "0.3.1",
    first: false,
    testers: w.testers,
    everyone: w.everyone,
    stopped: w.stopped,
    confirmedAt: w.confirmedAt,
    replaces: null,
    over: "18",
    fixAlone: false,
    readings: w.unread
      ? { play: null, rates: null, phones: null }
      : { play: { at: w.now, value }, rates: null, phones: { ...phones(30), at: w.now } },
    reports: "none",
  });
  const bar = live ? 2 : 1;
  if (!w.unread && w.testers !== "none") {
    for (const [id, people] of Object.entries(w.people)) {
      if (people >= bar && !w.shown.includes(id)) w.shown = [...w.shown, id];
    }
  }
  w.watch = seen.watch;
  return seen;
}

describe("a build's watch", () => {
  it("halts a public build for every fault the captain has not accepted, in any order of seven events", () => {
    let looks = 0;
    let halts = 0;
    const walk = (world: World, order: string[]) => {
      for (const [name, happen] of Object.entries(EVENTS)) {
        const next: World = { ...world, now: world.now + HOUR, people: { ...world.people } };
        if (!happen(next)) continue;
        const { watch, wakes, halt } = lookAt(next);
        const at = [...order, name];
        looks++;
        const due =
          next.everyone === "live" &&
          !next.stopped &&
          watch.phase !== "over" &&
          next.shown.some((id) => !next.accepted.includes(id));
        if (halt !== due) throw new Error(`halt is ${halt} after ${at.join(", ")}`);
        if (halt) halts++;
        if (watch.verdict === "pass" && next.unread && watch.phase !== "over") {
          throw new Error(`passed unread after ${at.join(", ")}`);
        }
        const again = wakes.filter(
          (wake) => wake === "day-ended" && world.watch?.told.includes(wake),
        );
        if (again.length > 0) throw new Error(`woken twice after ${at.join(", ")}`);
        if (at.length < 7) walk(next, at);
      }
    };
    walk(
      {
        now: START,
        testers: "none",
        everyone: "none",
        stopped: false,
        confirmedAt: null,
        people: {},
        unread: false,
        watch: null,
        accepted: [],
        shown: [],
      },
      [],
    );
    expect(looks).toBeGreaterThan(50_000);
    expect(halts).toBeGreaterThan(1_000);
  });

  it("wakes the crew for the Publish card at the first look after 24 hours, passed or not", () => {
    const world: World = {
      now: START,
      testers: "live",
      everyone: "pending",
      stopped: false,
      confirmedAt: START,
      people: {},
      unread: true,
      watch: null,
      accepted: [],
      shown: [],
    };
    const woken: number[] = [];
    for (let hour = 0; hour <= 30; hour++) {
      world.now = START + hour * HOUR;
      if (lookAt(world).wakes.includes("day-ended")) woken.push(hour);
    }
    expect(woken).toEqual([24]);
  });

  it("reads every hour for a day after release, then in two hours of each Pacific morning", () => {
    const hours = Array.from({ length: 72 }, (_, hour) => hour);
    const read = hours.filter((hour) => readsNow("everyone", START, START + hour * HOUR));
    // START is 10:00 there, so a morning's 8:00 and 9:00 are 22 and 23 hours later.
    expect(read).toEqual([...hours.slice(0, 24), 46, 47, 70, 71]);
  });
});
