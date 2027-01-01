import type { BatchChange } from "@shared/batches";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failed, METER_ORIGIN, REPO, running, setup } from "../../../tests/helpers/batchesHarness";
import {
  AT,
  answersInTurn,
  change,
  dropCalls,
  type Host,
  host,
  run,
} from "../../../tests/helpers/combineHost";
import { type CombineInput, combine } from "./combine";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): a held batch combined on real git against a bare host.
vi.setConfig({ testTimeout: 60_000 });

// Intent: the ask this file came with. A held batch of dozens of changes waited for its approved
// fix again and again: one fetch past its time limit threw away every change already combined, a
// change that joined the line meanwhile hid that from the log, and approvals that kept coming had
// the waiting line read again before the fix could start. So a failure is always logged with its
// change, its command and whether the limit ended it, the next try goes on from the last change
// carried, and a held batch reads its line after its combine.
// `combineResume.bounded.test.ts` owns when a combine goes on and what it makes.

const MEMBERS = 4;
const SOON = 700;

afterEach(() => vi.restoreAllMocks());

/** A project on real git, whose calls to its host the tests can drop. */
function project(
  options: Parameters<typeof setup>[1] = {},
  asked: CombineInput[] = [],
  before?: Before,
) {
  const at = host();
  // Git reaches the project's own address through the calls the tests drop.
  dropCalls(at, []);
  const address = run(at.home, "remote", "get-url", "origin");
  run(at.home, "config", `url.${address}.insteadOf`, METER_ORIGIN);
  const part = (n: number) =>
    change(at, {
      taskId: `task-part${n}`,
      title: `feat(meter): read gauge ${n}`,
      files: { [`src/gauge${n}.ts`]: `export const gauge = ${n};\n` },
      approvedAt: 1_000 + n,
    });
  const home = setup(undefined, {
    ...options,
    path: at.home,
    combine: async (input) => {
      asked.push(input);
      await before?.(input);
      // The stand-in's clock starts in 1970, which git reads as no date.
      return combine({ ...input, at: AT + input.at, timeoutMs: SOON });
    },
  });
  home.host.branches.set("main", run(at.bare, "rev-parse", "main"));
  return { at, home, part };
}

/** Runs ahead of each combine. */
type Before = (input: CombineInput) => Promise<void> | undefined;

/** What the app's log says from now on. */
function listen() {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  return () => warned.mock.calls.map(([line]) => String(line));
}

/** A held batch of `MEMBERS` changes on real git, and its fix, declared and not approved yet. */
async function heldBatch(reading?: (combines: number) => void) {
  /** What each combine was asked. */
  const asked: CombineInput[] = [];
  const unnamedBase = async () => {
    reading?.(asked.length);
    return undefined;
  };
  const { at, home, part } = project({ unnamedBase }, asked);
  const members = Array.from({ length: MEMBERS }, (_, n) => part(n));
  await Promise.all(members.map((member) => home.approve(member)));
  await home.pass();
  home.host.report([failed("build")]);
  await home.pass();
  const held = home.open();
  expect(held.members).toHaveLength(MEMBERS);
  expect(held.hold).toBeDefined();
  run(at.work, "fetch", "--quiet", at.home, `${held.head}:refs/heads/held`);
  const fix = change(at, {
    taskId: "task-fix",
    title: "fix(build): name each gauge once",
    files: { "src/names.ts": "export const names = true;\n" },
    from: "held",
    approvedAt: 5_000,
  });
  await home.batches.declareFix(REPO, fix.taskId, undefined, held.head);
  asked.length = 0;
  return { at, home, held, fix, asked, log: listen() };
}

/** A change approved while the fix goes up, whose own branch no combine here reads. */
const joining = (n: number): BatchChange => ({
  taskId: `task-joins${n}`,
  branch: `fm/task-joins${n}`,
  head: String(n + 1)
    .repeat(40)
    .slice(0, 40),
  title: `docs: gauge ${n}`,
  body: "",
  at: 9_000 + n,
});

/** The calls to the host whose turn passes `when` stay silent past the limit. */
const silent = (at: Host, when: string) =>
  answersInTurn(at, when, `sleep ${(SOON * 8) / 1000}; exit 1`);

/** The version the batch went up at holds every member and the fix, one commit each in order. */
function expectWhole(at: Host, home: Awaited<ReturnType<typeof heldBatch>>["home"]) {
  const { head, base } = home.open();
  expect(run(at.home, "log", "--reverse", "--format=%s", `${base}..${head}`).split("\n")).toEqual([
    ...Array.from({ length: MEMBERS }, (_, n) => `feat(meter): read gauge ${n}`),
    "fix(build): name each gauge once",
  ]);
}

describe("a held batch whose fix's combine meets a slow host", () => {
  // Calls: the default branch, then each member. The third member's fetch and its one retry.
  const THIRD = '[ "$n" -eq 3 ] || [ "$n" -eq 4 ]';
  const NAMED =
    /task-part2's branch fm\/task-part2: .*fetch .*\+refs\/heads\/fm\/task-part2:refs\/infinitary\/batch\/change: ended by its time limit$/;

  it("logs a fetch that timed out twice, and goes on after the last change carried", async () => {
    const { at, home, held, fix, asked, log } = await heldBatch();
    silent(at, THIRD);
    await home.approve(fix);
    await home.pass();
    expect(home.open().head).not.toBe(held.head);
    expect(asked.map(({ changes }) => changes.length)).toEqual([MEMBERS + 1, 3]);
    expect(log()).toEqual([expect.stringMatching(NAMED)]);
    expectWhole(at, home);
  });

  it("does the same when a change joined the line before the fetch failed", async () => {
    const { at, home, fix, asked, log } = await heldBatch();
    silent(at, THIRD);
    const combining = vi.waitFor(() => expect(asked).toHaveLength(1));
    const up = home.approve(fix);
    await combining;
    await home.approve(joining(0));
    await up;
    await home.pass();
    expect(asked.map(({ changes }) => changes.length)).toEqual([MEMBERS + 1, 3]);
    expect(log()).toEqual([expect.stringMatching(NAMED)]);
    expect(log()[0]).toContain("a read failed while the line changed, so the pass starts again");
    expect(home.record().line.map(({ taskId }) => taskId)).toEqual(["task-joins0"]);
    expectWhole(at, home);
  });

  it("gets there while every third call drops and changes keep joining", async () => {
    const { at, home, fix, asked, log } = await heldBatch();
    // Three calls in a row drop, so each try carries one or two changes more.
    answersInTurn(at, "[ $((n % 6)) -ge 3 ]", "exit 1");
    let joined = 0;
    const joins = (input: CombineInput[]) => {
      if (input.length + log().length > joined) void home.approve(joining(joined++));
    };
    void home.approve(fix);
    await vi.waitFor(
      () => {
        joins(asked);
        expect(home.members()).toContain("task-fix");
      },
      { timeout: 40_000, interval: 5 },
    );
    expect(log().length).toBeGreaterThanOrEqual(2);
    expect(joined).toBeGreaterThanOrEqual(3);
    // Each try has fewer changes left than the one before, or as many.
    const left = asked.map(({ changes }) => changes.length);
    expect(left).toEqual([...left].sort((one, other) => other - one));
    expectWhole(at, home);
  });

  it("combines from the first change after the app restarted between the tries", async () => {
    const { at, home, fix, asked } = await heldBatch();
    // Each try is answered its listing and dropped at the third member's two calls, so the
    // closing app has no pass left to run and still holds where to go on from.
    answersInTurn(at, '[ "$n" -ge 3 ] && [ $((n % 3)) -ne 2 ]', "exit 1");
    await home.approve(fix);
    await home.pass();
    await home.pass();
    expect(asked.map(({ changes }) => changes.length).slice(0, 2)).toEqual([MEMBERS + 1, 3]);
    dropCalls(at, []);
    asked.length = 0;
    await home.restart();
    await home.pass();
    expect(asked.map(({ changes }) => changes.length)).toEqual([MEMBERS + 1]);
    expectWhole(at, home);
  });
});

describe("a held batch's waiting line", () => {
  it("is read after the fix's combine, so approvals that keep coming cannot hold it back", async () => {
    let joined = 0;
    const reads: number[] = [];
    let approve: ((change: BatchChange) => Promise<void>) | undefined;
    // Each reading of a waiting change takes long enough for one more approval.
    const { home, fix } = await heldBatch((combines) => {
      reads.push(combines);
      if (approve && joined < 30) void approve(joining(joined++));
    });
    await home.approve(joining(joined++));
    await home.pass();
    approve = home.approve;
    reads.length = 0;
    await home.approve(fix);
    await home.pass();
    expect(home.members()).toContain("task-fix");
    home.host.report([running("build")]);
    // Every reading of the line came once the fix's combine had been asked.
    expect(reads.every((combines) => combines === 1)).toBe(true);
  });
});

// Intent: the ask after one failed practice of the waiting changes filled the log with 37 equal
// lines, one for each pass that had joined it, none naming the practice, the branch or the limit.
describe("a practice run on waiting changes that a slow host ends", () => {
  it("is logged once however many passes joined it, with its branch and the time limit", async () => {
    let go = () => {};
    let practice = 0;
    const joined = new Promise<void>((resolve) => {
      go = resolve;
    });
    let slow = false;
    const { at, home, part } = project({ rebuilding: true, practice: true }, [], () => {
      if (!slow) return undefined;
      practice += 1;
      return joined;
    });
    await home.approve(part(0));
    await vi.waitFor(() => expect(home.members()).toEqual(["task-part0"]), { timeout: 20_000 });
    await home.pass();
    const waiting = part(1);
    const log = listen();
    slow = true;
    await home.approve(waiting);
    await vi.waitFor(() => expect(practice).toBe(1), { timeout: 20_000 });
    for (let pass = 0; pass < 3; pass++) await home.pass();
    silent(at, "true");
    go();
    await vi.waitFor(() => expect(log()).not.toEqual([]), { timeout: 20_000 });
    expect(log()).toEqual([
      expect.stringMatching(
        /the practice run on the waiting changes: combining task-part1's branch fm\/task-part1: .*fetch .*\+refs\/heads\/fm\/task-part1:\S+: ended by its time limit$/,
      ),
    ]);
  });
});
