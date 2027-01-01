import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import {
  AT,
  answersInTurn,
  change,
  dropCalls,
  type Host,
  host,
  outsidePull,
  PARSER,
  run,
} from "../../../tests/helpers/combineHost";
import { type CombineInput, combine, LEFT_OUT_WORDS } from "./combine";
import { resumed } from "./combineResume";
import { combineKey } from "./turnOptions";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): each test runs several combines of six changes for
// every call a combine makes, on real git against a bare host.
vi.setConfig({ testTimeout: 120_000 });

// Intent: the ask this file came with, after one failed read near the end of a batch of fifty
// threw away what it had combined. The rules, in plain words:
// 1. A combine that goes on after a failed read makes the very commit one combine makes in one go.
// 2. It goes on only for the same changes in the same order, at the same approved versions, on
//    the same version of the default branch, once one listing shows that no branch moved. Anything
//    else starts at the first change.
//
// Bounded check: the connection drops at every call a combine makes and stays down, against each
// thing that can move before the next try, over changes that are carried, left out for a clash,
// built on another, waiting for another, and from an outside pull request. The expected answer is
// one combine in one go over the project as the next try finds it.

/** When the try after the failed one begins. */
const LATER = AT + 95_000;

/** Every call from the `from`th, counted from 0, drops. */
const downFrom = (at: Host, from: number) => answersInTurn(at, `[ "$n" -ge ${from} ]`, "exit 1");
const up = (at: Host) => dropCalls(at, []);

type Scene = { at: Host; input: Omit<CombineInput, "at">; late: BatchChange };

function scene(): Scene {
  const at = host();
  const parser = change(at, PARSER);
  const zones = change(at, {
    taskId: "task-zones",
    title: "feat(parser): name the time zone",
    files: { "src/zones.ts": "export const zone = 'UTC';\n" },
    from: parser.head,
    approvedAt: 2_000,
  });
  const clash = change(at, {
    taskId: "task-clash",
    title: "fix(parser): read dates in local time",
    files: { "src/parser.ts": "export const parse = (text: string) => local(text);\n" },
    approvedAt: 2_500,
  });
  const orphan = change(at, {
    taskId: "task-orphan",
    title: "feat(chart): draw a legend",
    files: { "src/legend.ts": "export const legend = true;\n" },
    approvedAt: 2_600,
  });
  const { change: outside } = outsidePull(at);
  const axis = change(at, {
    taskId: "task-axis",
    title: "feat(chart): label the axis",
    files: { "src/axis.ts": "export const axis = 'time';\n" },
    approvedAt: 4_000,
  });
  const late = change(at, {
    taskId: "task-late",
    title: "docs: say how dates are read",
    files: { "README.md": "Dates carry a zone.\n" },
    approvedAt: 5_000,
  });
  return {
    at,
    late,
    input: {
      repoDir: at.home,
      defaultBranch: "main",
      changes: [
        parser,
        { ...zones, after: parser.taskId },
        clash,
        { ...orphan, after: "task-unmerged" },
        outside,
        axis,
      ],
    },
  };
}

/** What moves between the failed try and the next one, as the next one is asked. */
type Move = (scene: Scene) => Omit<CombineInput, "at">;
const moveRef = (at: Host, ref: string, to: string) => run(at.bare, "update-ref", ref, to);
const replaced = (input: Scene["input"], index: number, by: Partial<BatchChange>) => ({
  ...input,
  changes: input.changes.map((each, place) => (place === index ? { ...each, ...by } : each)),
});
const MOVES: Record<string, Move> = {
  "a carried change's branch": ({ at, input, late }) => {
    moveRef(at, `refs/heads/${input.changes[0]?.branch}`, late.head);
    return input;
  },
  "a branch still to read": ({ at, input, late }) => {
    moveRef(at, `refs/heads/${input.changes[5]?.branch}`, late.head);
    return input;
  },
  "a carried change's branch, deleted": ({ at, input }) => {
    run(at.bare, "update-ref", "-d", `refs/heads/${input.changes[0]?.branch}`);
    return input;
  },
  "the outside pull request": ({ at, input, late }) => {
    moveRef(at, "refs/pull/7/head", late.head);
    return input;
  },
  "the default branch": ({ at, input, late }) => {
    moveRef(at, "refs/heads/main", late.head);
    return input;
  },
  "an approved version": ({ at, input, late }) => {
    moveRef(at, `refs/heads/${input.changes[0]?.branch}`, late.head);
    return replaced(input, 0, { head: late.head });
  },
  "a change's words": ({ input }) => replaced(input, 0, { title: "fix(parser): read time zones" }),
  "the order": ({ input }) => ({
    ...input,
    changes: [5, 0, 1, 2, 3, 4].map((place) => input.changes[place] as BatchChange),
  }),
  "a change that joined": ({ input, late }) => ({ ...input, changes: [...input.changes, late] }),
  "a change that left": ({ input }) => ({ ...input, changes: input.changes.slice(0, 5) }),
  "a task that merged": ({ input }) => ({
    ...input,
    merged: (taskId) =>
      taskId === "task-unmerged" ? (input.changes[0] as BatchChange).head : undefined,
  }),
};

/** How many calls one combine of `input` makes where the project lives. */
async function callsOf({ at, input }: Scene): Promise<number> {
  for (let calls = 1; ; calls++) {
    downFrom(at, calls);
    const ended = await combine({ ...input, at: AT }).then(
      () => true,
      () => false,
    );
    if (ended) return calls;
  }
}

describe("a combine that goes on after a failed read", () => {
  it("makes the commit of one combine in one go, wherever the read failed", async () => {
    const told = scene();
    const { at, input } = told;
    up(at);
    const first = await combine({ ...input, at: AT });
    // A version a retry must not reuse, so the end of the combine writes its last commit again.
    for (const given of [input, { ...input, excludeHeads: [first.head] }]) {
      const inOneGo = await combine({ ...given, at: AT });
      const begunLater = await combine({ ...given, at: LATER });
      expect(inOneGo.members.map(({ taskId }) => taskId)).toEqual([
        "task-parser",
        "task-zones",
        "task-review",
        "task-axis",
      ]);
      expect(inOneGo.leftOut.map(({ reason }) => reason)).toEqual([
        LEFT_OUT_WORDS.ahead(PARSER.title),
      ]);
      expect(inOneGo.waiting?.map(({ taskId }) => taskId)).toEqual(["task-orphan"]);
      const calls = await callsOf(told);
      // The default branch and each change it reads.
      expect(calls).toBe(6);
      for (let from = 0; from < calls; from++) {
        const combining = resumed(combine, combineKey);
        downFrom(at, from);
        await expect(combining({ ...given, at: AT })).rejects.toMatchObject({ code: 128 });
        up(at);
        // Nothing was carried before the third call, so the next try is a combine of its own.
        expect(await combining({ ...given, at: LATER })).toEqual(from < 2 ? begunLater : inOneGo);
      }
    }
  });

  it("reads only the listing and the changes still to read, however often it fails", async () => {
    const { at, input } = scene();
    up(at);
    const inOneGo = await combine({ ...input, at: AT });
    const combining = resumed(combine, combineKey);
    // Answered: the default branch and the two changes carried.
    downFrom(at, 3);
    await expect(combining({ ...input, at: AT })).rejects.toThrow();
    // Answered: the listing, the clash, and the outside pull request, carried.
    downFrom(at, 3);
    await expect(combining({ ...input, at: LATER })).rejects.toThrow();
    // Answered: the listing and the last change. A third call would drop.
    downFrom(at, 2);
    expect(await combining({ ...input, at: LATER + 1_000 })).toEqual(inOneGo);
  });

  it.each(Object.entries(MOVES))("starts at the first change once %s moved", async (_, move) => {
    const told = scene();
    const { at, input } = told;
    const refs = run(at.bare, "for-each-ref", "--format=%(refname) %(objectname)").split("\n");
    const back = () => {
      for (const line of refs) run(at.bare, "update-ref", ...line.split(" "));
    };
    up(at);
    const next = { ...move(told), at: LATER };
    const begunLater = await combine(next);
    // Each call after the first change was carried. Then a second try that went on, whose listing
    // and next three calls were answered, so what moved was read by the first try or by it.
    for (const downs of [[2], [3], [4], [5], [2, 4]]) {
      back();
      const combining = resumed(combine, combineKey);
      for (const from of downs) {
        downFrom(at, from);
        await expect(combining({ ...input, at: AT })).rejects.toThrow();
      }
      up(at);
      move(told);
      expect(await combining(next)).toEqual(begunLater);
    }
  });

  it("starts at the first change after the app restarts", async () => {
    const { at, input } = scene();
    downFrom(at, 5);
    await expect(resumed(combine, combineKey)({ ...input, at: AT })).rejects.toThrow();
    up(at);
    const next = { ...input, at: LATER };
    expect(await resumed(combine, combineKey)(next)).toEqual(await combine(next));
  });

  it("keeps its place through an outage of any length", async () => {
    const { at, input } = scene();
    up(at);
    const inOneGo = await combine({ ...input, at: AT });
    for (const tries of [1, 2, 3, 4]) {
      const combining = resumed(combine, combineKey);
      downFrom(at, 5);
      await expect(combining({ ...input, at: AT })).rejects.toThrow();
      downFrom(at, 0);
      for (let tried = 0; tried < tries; tried++)
        await expect(combining({ ...input, at: LATER + tried })).rejects.toThrow();
      // The listing and the last change: the changes combined before the outage are not read again.
      downFrom(at, 2);
      expect(await combining({ ...input, at: LATER + tries })).toEqual(inOneGo);
    }
  });

  it("ends a combine from the first change where the host never answers a listing", async () => {
    const { at, input } = scene();
    up(at);
    const begunLater = await combine({ ...input, at: LATER });
    const combining = resumed(combine, combineKey);
    downFrom(at, 5);
    await expect(combining({ ...input, at: AT })).rejects.toThrow();
    // A try with a kept place lists first, so each of these drops one try's listing alone.
    dropCalls(at, [0]);
    await expect(combining({ ...input, at: AT })).rejects.toThrow();
    dropCalls(at, [0]);
    expect(await combining({ ...input, at: LATER })).toEqual(begunLater);
  });

  it.each([
    { reached: "less far", first: 5, beside: 4, begun: AT },
    { reached: "further", first: 3, beside: 6, begun: LATER },
  ])(
    "goes on from the furthest place after a try beside the kept one got $reached",
    async ({ first, beside, begun }) => {
      const { at, input } = scene();
      up(at);
      const expected = await combine({ ...input, at: begun });
      const combining = resumed(combine, combineKey);
      downFrom(at, first);
      await expect(combining({ ...input, at: AT })).rejects.toThrow();
      downFrom(at, 0);
      await expect(combining({ ...input, at: AT })).rejects.toThrow();
      // Its listing drops, and so does every call from the `beside`th.
      answersInTurn(at, `[ "$n" -eq 0 ] || [ "$n" -ge ${beside} ]`, "exit 1");
      await expect(combining({ ...input, at: LATER })).rejects.toThrow();
      up(at);
      expect(await combining({ ...input, at: LATER + 1_000 })).toEqual(expected);
    },
  );

  it("combines anew once a combine ended, so the same changes get a version of their own", async () => {
    const { at, input } = scene();
    const combining = resumed(combine, combineKey);
    downFrom(at, 5);
    await expect(combining({ ...input, at: AT })).rejects.toThrow();
    up(at);
    await combining({ ...input, at: AT });
    const next = { ...input, at: LATER };
    expect(await combining(next)).toEqual(await combine(next));
  });
});
