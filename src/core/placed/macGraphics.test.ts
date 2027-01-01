import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { type DriverReading, graphicsProgramOver } from "../../../tests/helpers/graphicsDriver";
import { hostEnv } from "../hostEnv";
import type { GraphicsAnswer } from "./graphicsReader";
import { graphicsProgram } from "./macGraphics";

// INF-17878's approved plan: "A Mac that does not answer shows no graphics figure, never 0". Apple
// documents none of the driver's values, and the system's calls end the process when handed a value
// of another type, so a macOS update that reshapes one must read as no answer (independent review of
// INF-17900). Fixture: the driver's entries as `ioreg` printed them on a Mac mini, handed to the
// program the app ships (scripts/graphics-use.c) in place of the driver's own.
type Entry = Record<string, unknown>;

const chip = (): Entry => ({
  PerformanceStatistics: { "Device Utilization %": 21, "Renderer Utilization %": 20 },
});
const windowServer = (): Entry => ({
  AppUsage: [{ API: "Metal", accumulatedGPUTime: 803_802_990_375 }],
  IOUserClientCreator: "pid 199, WindowServer",
});
const idle = (): Entry => ({ AppUsage: [], IOUserClientCreator: "pid 228, runningboardd" });

/**
 * The program's answer to each of these readings. Rejects when it ends, as it does where a call
 * gets a value of another type, or when a reading leaves an entry or a value unreleased.
 */
function answers(readings: DriverReading[]): Promise<GraphicsAnswer[]> {
  const program = graphicsProgram(graphicsProgramOver(readings)).spawn();
  return new Promise<GraphicsAnswer[]>((resolve, reject) => {
    const heard: GraphicsAnswer[] = [];
    program.onExit(() => reject(new Error(`the program ended after ${heard.length} answers`)));
    program.onMessage((answer) => {
      // The one past the last finds no chip, and is where the last one's own releases are counted.
      if (heard.length === readings.length) resolve(heard);
      else heard.push(answer as GraphicsAnswer);
    });
    for (let asked = 0; asked <= readings.length; asked++) program.postMessage("read");
  }).finally(() => program.kill());
}

describe.skipIf(process.platform !== "darwin")("the graphics driver's values", () => {
  it("read as the chip's use and each program's time, 0 for a connection that has drawn nothing", async () => {
    const [reading] = await answers([
      { chip: chip(), connections: [windowServer(), idle(), windowServer()] },
    ]);
    expect(reading?.busy).toBe(0.21);
    const times = new Map(reading?.times);
    expect([...times.keys()]).toEqual([199, 228]);
    expect(times.get(199)).toBeCloseTo(1_607_605.98075);
    expect(times.get(228)).toBe(0);
  });

  it.each<[string, Entry]>([
    ["no statistics", {}],
    ["statistics that are text", { PerformanceStatistics: "21" }],
    ["statistics that are a list", { PerformanceStatistics: [21] }],
    ["statistics without the figure", { PerformanceStatistics: { "Renderer Utilization %": 20 } }],
    ["a figure that is text", { PerformanceStatistics: { "Device Utilization %": "21" } }],
  ])("are no answer, never 0, with %s", async (_name, statistics) => {
    expect(await answers([{ chip: statistics }])).toEqual([{ times: [] }]);
  });

  it.each<[string, Entry]>([
    ["no usage list", { AppUsage: undefined }],
    ["usage that is text", { AppUsage: "803802990375" }],
    ["usage that is one entry", { AppUsage: { accumulatedGPUTime: 803_802_990_375 } }],
    ["usage that lists numbers", { AppUsage: [803_802_990_375] }],
    ["usage without its time", { AppUsage: [{ API: "Metal" }] }],
    ["a time that is text", { AppUsage: [{ accumulatedGPUTime: "803802990375" }] }],
    ["no program", { IOUserClientCreator: undefined }],
    ["a program that is a number", { IOUserClientCreator: 199 }],
    ["a program written another way", { IOUserClientCreator: "WindowServer (199)" }],
  ])("are no answer, never 0, from a connection with %s", async (_name, reshaped) => {
    const connections = [idle(), { ...windowServer(), ...reshaped }];
    expect(await answers([{ chip: chip(), connections }])).toEqual([{ busy: 0.21 }]);
  });
});

/** A value as the driver may hand it over, and the figure it stands for; none where it stands for none. */
type Value<T> = { value: unknown; reads?: T };

const WRONG: Value<never>[] = [
  { value: undefined },
  { value: true },
  { value: "21" },
  { value: [21] },
  { value: { API: 21 } },
  { value: Buffer.from([21, 0, 0, 0, 0, 0, 0, 0]) },
  { value: new Date("2026-12-29T00:00:00Z") },
];
const BUSY: Value<number>[] = [
  ...WRONG,
  { value: 0, reads: 0 },
  { value: 21, reads: 0.21 },
  { value: 100, reads: 1 },
  { value: 101 },
  { value: -1 },
  { value: 21.5 },
];
const NANOSECONDS: Value<number>[] = [
  ...WRONG,
  { value: 0, reads: 0 },
  { value: 803_802_990_375, reads: 803_802_990_375 },
];
const PROGRAM: Value<number>[] = [
  ...WRONG,
  { value: 199 },
  { value: "WindowServer (199)" },
  { value: "pid , WindowServer" },
  { value: `pid 199, ${"W".repeat(256)}` },
  { value: "pid 199, WindowServer", reads: 199 },
  { value: "pid 228", reads: 228 },
];
const USED: Value<number>[] = [
  ...WRONG,
  ...NANOSECONDS.map(({ value, ...read }) => ({ value: { accumulatedGPUTime: value }, ...read })),
];
const listsUpTo = <T>(length: number, of: readonly T[]): T[][] =>
  length === 0
    ? [[]]
    : [[], ...listsUpTo(length - 1, of).flatMap((list) => of.map((one) => [one, ...list]))];
const USAGE: Value<number>[] = [
  // A list of a number is a list, whose one item is wrong; the lists below hold it too.
  ...WRONG,
  ...listsUpTo(2, USED).map((list) => ({
    // A plist list cannot hold nothing, so an absent item is an empty entry.
    value: list.map(({ value }) => value ?? {}),
    ...(list.every(({ reads }) => reads !== undefined)
      ? { reads: list.reduce((sum, { reads = 0 }) => sum + reads, 0) }
      : {}),
  })),
];

type Case = { driver: DriverReading; busy?: number; spent?: Map<number, number> };
type Connection = { entry: Entry; pid?: number; ns?: number; other?: boolean };

const connection = (program: Value<number>, usage: Value<number>): Connection => ({
  entry: { IOUserClientCreator: program.value, AppUsage: usage.value },
  ...(program.reads === undefined ? {} : { pid: program.reads }),
  ...(usage.reads === undefined ? {} : { ns: usage.reads }),
});

function reading(connections: Connection[], changes = 0): Case {
  const spent = new Map<number, number>();
  let known = changes < 3;
  for (const { pid, ns, other } of connections) {
    if (other) continue;
    if (pid === undefined || ns === undefined) known = false;
    else spent.set(pid, (spent.get(pid) ?? 0) + ns);
  }
  return {
    driver: { chip: chip(), connections: connections.map(({ entry }) => entry), changes },
    busy: 0.21,
    ...(known ? { spent } : {}),
  };
}

function* cases(): Generator<Case> {
  yield { driver: {} };
  for (const { value } of WRONG)
    yield { driver: { chip: { PerformanceStatistics: value } }, spent: new Map() };
  for (const { value, reads } of BUSY)
    yield {
      driver: { chip: { PerformanceStatistics: { "Device Utilization %": value } } },
      ...(reads === undefined ? {} : { busy: reads }),
      spent: new Map(),
    };
  for (const program of PROGRAM)
    for (const usage of USAGE) yield reading([connection(program, usage)]);
  const kinds: Connection[] = [
    { entry: windowServer(), pid: 199, ns: 803_802_990_375 },
    { entry: idle(), pid: 228, ns: 0 },
    { entry: { ...idle(), AppUsage: [{ accumulatedGPUTime: 1 }] }, pid: 228, ns: 1 },
    { entry: { ...windowServer(), IOUserClientCreator: "WindowServer" }, ns: 803_802_990_375 },
    { entry: { ...windowServer(), AppUsage: "803802990375" }, pid: 199 },
    { entry: { ...windowServer(), other: true }, other: true },
  ];
  for (const list of listsUpTo(4, kinds))
    for (const changes of [0, 1, 2, 3]) yield reading(list, changes);
}

function wrong({ driver, busy, spent }: Case, answer: GraphicsAnswer | undefined): string | false {
  const times = answer?.times && new Map(answer.times);
  const same =
    answer?.busy === busy &&
    times?.size === spent?.size &&
    times?.size === answer?.times?.length &&
    [...(spent ?? [])].every(
      // A millionth of a millisecond is the driver's own unit.
      ([pid, ns]) => Math.abs((times?.get(pid) ?? Number.NaN) - ns / 1e6) < 1e-6,
    );
  return !same && `${JSON.stringify(driver)} read as ${JSON.stringify(answer)}`;
}

// The rule, from INF-17878's plan and docs/helper/graphics-use.md: whatever values the driver hands
// over, each figure is what the driver counted or is absent, never 0 in its place, and the program
// goes on. Every type a property list holds at every place it reads, a connection with up to two
// uses, and up to four connections in every order while their list changes up to three times.
it.skipIf(process.platform !== "darwin")(
  "a figure is what the driver counted or absent, whatever types it hands over",
  async () => {
    const all = [...cases()];
    const heard = await answers(all.map(({ driver }) => driver));
    const failed = all.map((one, at) => wrong(one, heard[at])).filter(Boolean);
    expect(failed.slice(0, 5)).toEqual([]);
    expect(all.length).toBe(1 + 7 + 13 + 13 * 280 + 1_555 * 4);
  },
);

// This change's goal: the program "ends with the app", and a hung one must not outlive it either.
it.skipIf(process.platform !== "darwin")("ends with its input while a read hangs", async () => {
  const path = graphicsProgramOver([{ fault: "hangs" }]);
  const program = spawn(path, [], { env: hostEnv(), stdio: ["pipe", "ignore", "ignore"] });
  const ended = once(program, "exit");
  try {
    program.stdin.write("\n");
    await vi.waitFor(() => expect(existsSync(`${path}.hung`)).toBe(true), { timeout: 10_000 });
    program.stdin.end();
    expect(await ended).toEqual([0, null]);
  } finally {
    program.kill("SIGKILL");
  }
});
