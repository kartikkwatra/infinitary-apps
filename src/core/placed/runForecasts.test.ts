import { describe, expect, it } from "vitest";
import {
  at,
  demandOf,
  journalOf,
  RECORDED,
  recordedLines,
  runLines,
  START,
} from "../../../tests/helpers/forecastJournal";
import { GaussianForecaster, type PastRun, survivalForecast } from "./runForecast";
import { RunForecasts } from "./runForecasts";

// The stated intent of each test: a forecast of each heavy run's minutes as 100
// quantiles, learned from recorded runs, running runs counted as censored, a run
// in progress read past its elapsed time, and the range and real time journaled.

/** A fixed sequence, so every case is the same on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

type Written = Parameters<ConstructorParameters<typeof RunForecasts>[1]>[0];

/** Forecasts on `lines`, writing back into themselves as the line does. */
function forecasts(lines: readonly object[]) {
  const written: Written[] = [];
  const made: RunForecasts = new RunForecasts(journalOf(lines), (entry) => {
    written.push(entry);
    made.observe(at(100_000), entry);
  });
  return { made, written };
}

const join = (made: RunForecasts, hold: string, minute: number, more: object = {}) =>
  made.observe(at(minute), {
    event: "wait",
    taskId: "task-9",
    hold,
    demand: demandOf(5500),
    ...more,
  });

const middle = (q: readonly number[] | undefined) => (q![49]! + q![50]!) / 2;

describe("a heavy run's forecast", () => {
  it("is 100 rising quantiles, each past what a running run has already run (seed 20261227)", async () => {
    const next = seeded(20261227);
    const { made } = forecasts(recordedLines());
    join(made, "now", 1000);
    made.observe(at(1000), { event: "admit", hold: "now" });
    // 0 and times past every recorded run, then times spread up to 20 minutes.
    const elapsed = [0, 8.13, 9, 60, ...Array.from({ length: 200 }, () => next() * 20)];
    for (const minutes of elapsed) {
      const q = (await made.forecast("now", START + (1000 + minutes) * 60_000))!;
      expect(q).toHaveLength(100);
      for (let i = 1; i < q.length; i++) expect(q[i]!).toBeGreaterThanOrEqual(q[i - 1]!);
      expect(q[0]!).toBeGreaterThan(minutes * (1 - 1e-9));
      expect(q[0]!).toBeGreaterThan(0);
    }
  });

  it("follows what the same command took before, from any task", async () => {
    // A command of about five minutes among the recorded runs, most under one.
    const slow = [4.6, 5.1, 4.9, 5.4, 4.8, 5.2, 5, 4.7].flatMap((minutes, i) =>
      runLines(`slow-${i}`, 600 + i * 10, minutes, { task: i % 3, command: "suite" }),
    );
    const { made, written } = forecasts([...recordedLines(), ...slow]);
    join(made, "same", 1000, { command: "suite" });
    join(made, "other", 1000, { command: "unseen" });
    await made.settled();
    const same = middle(await made.forecast("same", START + 1000 * 60_000));
    expect(same).toBeGreaterThan(3.5);
    expect(same).toBeLessThan(6);
    expect(middle(await made.forecast("other", START + 1000 * 60_000))).toBeLessThan(2.5);
    const range = written.find((entry) => entry.hold === "same")!;
    expect(range.from).toBe("history");
    expect(range.range[0]).toBeLessThan(5);
    expect(range.range[2]).toBeGreaterThan(4.5);
  });

  it("counts a run still going as at least that long", () => {
    const past: PastRun[] = RECORDED.map(([minutes, mib, task], i) => ({
      task: `task-${task}`,
      memoryBytes: demandOf(mib).memoryBytes,
      cpu: 4,
      steps: [],
      joined: i * 10,
      running: 0,
      minutes,
    }));
    const target = { ...past[0]!, task: "task-9", joined: 1000 };
    const open = Array.from({ length: 30 }, () => ({ ...target, minutes: 20 }));
    const q90 = (q: number[]) => Math.exp(q[89]!);
    // The recorded runs end by 8.13 minutes; thirty still going at 20 say longer happens.
    expect(q90(survivalForecast(target, past, []))).toBeLessThan(8.2);
    expect(q90(survivalForecast(target, past, open))).toBeGreaterThan(20);
  });

  it("gives the same answer from the Gaussian process for one history", async () => {
    const past: PastRun[] = RECORDED.map(([minutes, mib, task], i) => ({
      task: `task-${task}`,
      memoryBytes: demandOf(mib).memoryBytes,
      cpu: 4,
      steps: task === 4 ? ["emulator-check"] : [],
      joined: i * 10,
      running: 0,
      minutes,
    }));
    const forecast = () =>
      new GaussianForecaster(async () => {}).forecast(
        {
          ...past[0]!,
          steps: ["emulator-check"],
          memoryBytes: demandOf(6000).memoryBytes,
          task: "task-4",
        },
        past,
        past.length,
      );
    const q = (await forecast())!;
    expect(q).toEqual(await forecast());
    // Task 4's emulator runs took 6.28, 1.04 and 4.2 minutes; most others under one.
    expect(Math.exp(middle(q))).toBeGreaterThan(1);
  });
});

describe("what a run's journal lines gain", () => {
  const ended = (made: RunForecasts, hold: string, minute: number, more: object = {}) =>
    made.observe(at(minute), { event: "release", hold, why: "its process group ended", ...more });

  it("is its real time, its range and whether it could leave", async () => {
    const { made, written } = forecasts(recordedLines());
    join(made, "now", 1000, { canLeave: true });
    await made.settled();
    made.observe(at(1002), { event: "admit", hold: "now" });
    made.observe(at(1005), { event: "exited", hold: "now" });
    expect(written).toHaveLength(1);
    expect(ended(made, "now", 1008)).toEqual({
      ranMinutes: 3,
      range: written[0]!.range,
      canLeave: true,
    });
  });

  it("has no real time for a run that never ran", async () => {
    const { made } = forecasts(recordedLines());
    await made.settled();
    join(made, "waited", 1000);
    expect(ended(made, "waited", 1003)).not.toHaveProperty("ranMinutes");
    join(made, "unstarted", 1000);
    made.observe(at(1001), { event: "admit", hold: "unstarted" });
    expect(ended(made, "unstarted", 1003, { ran: false })).not.toHaveProperty("ranMinutes");
  });

  it("forecasts a run from the checks it is made of, and only what is left of a running one", async () => {
    // A suite of two checks, one minute and four, with a minute outside them.
    const lines = recordedLines();
    for (let i = 0; i < 4; i++) {
      const [wait, admit, release] = runLines(`checked-${i}`, 600 + i * 10, 6, {
        command: "phone",
      });
      const check = (name: string, seconds: number) => ({
        at: at(603 + i * 10),
        event: "check",
        hold: `checked-${i}`,
        check: name,
        seconds,
      });
      lines.push(wait!, admit!, check("install", 60), check("smoke", 240), release!);
    }
    const { made, written } = forecasts(lines);
    join(made, "now", 1000, { command: "phone" });
    await made.settled();
    expect(written[0]).toMatchObject({ from: "checks", range: [6, 6, 6] });
    made.observe(at(1000), { event: "admit", hold: "now" });
    made.observe(at(1003), { event: "check", hold: "now", check: "install", seconds: 180 });
    // Three minutes of install reported, then smoke's four and the minute outside.
    expect(await made.forecast("now", START + 1003 * 60_000)).toEqual(Array(100).fill(8));
  });
});
