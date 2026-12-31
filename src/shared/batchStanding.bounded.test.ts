import type { PanelBatchRepo, PanelTaskRow } from "@infinitary/contracts";
import { describe, expect, it } from "vitest";
import * as m from "../../resources/runbooks/batches/panel/messages.generated";
import * as panel from "../../resources/runbooks/batches/panel/words";
import type { BatchesRepoView } from "./batches";
import {
  fixRunOf,
  type LineJoins,
  type LineStanding,
  leftOutStep,
  lineStanding,
  openBatchHold,
  openBatchState,
} from "./batchStanding";

// Intent: the approved plan for reading the batches (INF-20846): an agent and the Batches panel
// say the same of the same change, "so the two cannot disagree". The panel keeps its own copy of
// each rule, since it imports only its own files, so every combination of the facts the rules
// read is run through both and compared.

type Open = NonNullable<BatchesRepoView["open"]>;
type Change = BatchesRepoView["line"][number];

/** Every combination of one value from each list. */
function* every<T extends Record<string, readonly unknown[]>>(
  lists: T,
): Generator<{ [K in keyof T]: T[K][number] }> {
  const names = Object.keys(lists);
  const total = names.reduce((count, name) => count * (lists[name]?.length ?? 0), 1);
  for (let index = 0; index < total; index += 1) {
    let rest = index;
    const one: Record<string, unknown> = {};
    for (const name of names) {
      const values = lists[name] ?? [];
      one[name] = values[rest % values.length];
      rest = Math.floor(rest / values.length);
    }
    yield one as { [K in keyof T]: T[K][number] };
  }
}

const HEAD = "1111111111111111111111111111111111111111";
const RUN = "2222222222222222222222222222222222222222";
const OPEN: Open = {
  number: 31,
  url: "https://github.com/acme/meter/pull/31",
  head: HEAD,
  since: 1_000,
  members: [{ taskId: "t-parser", key: "MTR-12", title: "fix(parser): read dates" }],
  hold: null,
  queued: false,
  stale: false,
  fixKeys: [],
  checks: { head: HEAD, at: 2_000, passed: 3, failed: 0, running: 2, failedNames: [] },
  repair: null,
  awaitsFix: false,
  passed: false,
  checkingFix: null,
};
const hold = (reason: "checks" | "merge-way" | "rules", detail: string | null = null) => ({
  reason,
  at: 3_000,
  checks: ["lint"],
  detail,
});

const standingWords = (standing: LineStanding): string => {
  switch (standing.kind) {
    case "fix":
      return m.batchesPanelChangeFix();
    case "fits":
      return m.batchesPanelChangeFits();
    case "moved":
      return m.batchesPanelChangeMoved();
    case "trying":
      return m.batchesPanelChangeTrying();
    case "unchecked":
      return m.batchesPanelChangeUnchecked();
    case "rebuilding":
      return standing.ahead
        ? m.batchesPanelChangeRebuildingAhead({ key: standing.ahead })
        : m.batchesPanelChangeRebuilding();
    case "waiting-repair":
      return standing.ahead
        ? m.batchesPanelChangeWaitsRepairAhead({ key: standing.ahead })
        : m.batchesPanelChangeWaitsRepair();
    case "waits-for":
      return m.batchesPanelChangeWaitsFor({ key: standing.key });
    case "clashes-change":
      return m.batchesPanelChangeClashesKey({ key: standing.key });
    case "clashes-branch":
      return m.batchesPanelChangeClashesWith({ branch: standing.branch });
    case "refused":
      return m.batchesPanelChangeRefused({ reason: standing.reason });
    case "clashes":
      return m.batchesPanelChangeClashesTrial({ number: String(standing.number) });
    case "waits-batch":
      return standing.held
        ? m.batchesPanelChangeWaitsBatchRepair({ number: String(standing.number) })
        : m.batchesPanelChangeWaitsBatchCombine({ number: String(standing.number) });
  }
};
const joinsWords = (joins: LineJoins): string => {
  switch (joins.kind) {
    case "behind":
      return m.batchesPanelJoinsBehind({ key: joins.key });
    case "after-batch":
      return m.batchesPanelJoinsAfterBatch({ number: String(joins.number) });
    case "at":
      return panel.clock(joins.at);
    case "paused":
      return m.batchesPanelJoinsPaused();
    case "next":
      return m.batchesPanelJoinsNext();
    case "held":
      return m.batchesPanelJoinsHeld();
    case "checked":
      return m.batchesPanelJoinsChecked();
    case "rebuilt":
      return m.batchesPanelJoinsRebuilt();
    case "approved":
      return m.batchesPanelJoinsApproved();
    case "none":
      return "";
  }
};

describe("the agents' reading of a project's batches and the panel's", () => {
  it("says the same standing and joining batch for every change in line", () => {
    const opens: (Open | null)[] = [null, { ...OPEN, number: null }, OPEN];
    for (const { held, awaitsFix, fixJoins } of every({
      held: [hold("checks"), hold("rules"), hold("merge-way"), hold("merge-way", "refused")],
      awaitsFix: [false, true],
      fixJoins: [undefined, false, true],
    }))
      opens.push({
        ...OPEN,
        hold: held,
        awaitsFix,
        ...(fixJoins === undefined ? {} : { fixJoins }),
      });
    const yesNo = [undefined, true] as const;
    const changes = [
      ...every({
        fix: [false, true],
        afterKey: [null, "MTR-14"],
        practice: [undefined, "fits", "rebuilding", "waiting-repair"] as const,
        practiceAheadKey: [undefined, "MTR-15"],
        practiceWaitsKey: [undefined, "MTR-16"],
        practiceClashes: yesNo,
        practiceClashesKey: [undefined, "MTR-17"],
        practiceClashesWith: [undefined, "main"],
        practiceMoved: yesNo,
        practiceRefused: [undefined, "it changes nothing"],
        practiceTrying: yesNo,
        practiceWaitsBatch: yesNo,
      }),
    ].map((facts) => ({
      taskId: "t-legend",
      key: "MTR-18",
      title: "x",
      at: 1,
      ...facts,
    })) as Change[];
    const kinds = new Set<string>();
    const wrong: unknown[] = [];
    for (const open of opens)
      for (const paused of [null, 4_000])
        for (const nextBatchAt of [null, 9_000_000]) {
          const repo = { open, paused, nextBatchAt } as BatchesRepoView;
          for (const change of changes) {
            const { standing, joins } = lineStanding(repo, change);
            const cells = panel.waitCells(repo as PanelBatchRepo, change);
            kinds.add(cells.kind);
            if (
              cells.kind !== standing.kind ||
              cells.state !== standingWords(standing) ||
              cells.joins !== joinsWords(joins)
            )
              wrong.push({ repo, change, standing, joins, cells });
          }
        }
    expect(wrong.slice(0, 3)).toEqual([]);
    // The combinations reach every standing the panel draws.
    expect([...kinds].sort()).toEqual([
      "clashes",
      "clashes-branch",
      "clashes-change",
      "fits",
      "fix",
      "moved",
      "rebuilding",
      "refused",
      "trying",
      "unchecked",
      "waiting-repair",
      "waits-batch",
      "waits-for",
    ]);
  });

  it("says the same state, hold and early run for every open batch", () => {
    const task = { taskId: "t-fix", key: "MTR-20", title: "Fix" };
    const wrong: unknown[] = [];
    for (const facts of every({
      hold: [null, hold("checks"), hold("rules"), hold("merge-way")],
      queued: [false, true],
      stale: [false, true],
      number: [null, 31],
      merging: [undefined, { since: 1, tries: 0, said: null }],
      checks: [
        null,
        OPEN.checks,
        { ...OPEN.checks, head: RUN },
        { ...OPEN.checks, head: RUN, running: 0 },
      ],
      checkingFix: [null, task],
      fixRun: [
        undefined,
        null,
        ...(["running", "failed", "passed"] as const).map((outcome) => ({
          ...task,
          since: 5,
          outcome,
        })),
      ],
      repair: [null, { ...task, own: false, fixing: true }],
    })) {
      const open = { ...OPEN, ...facts } as Open;
      const shown = open as NonNullable<PanelBatchRepo["open"]>;
      const rows = [
        { id: "t-fix", status: "active", activity: "running", waitingCardId: null },
      ] as PanelTaskRow[];
      const ours = [openBatchState(open), openBatchHold(open, rows), fixRunOf(open)];
      const theirs = [panel.stateOf(shown), panel.holdOf(shown, rows), panel.fixRunOf(shown)];
      if (JSON.stringify(ours) !== JSON.stringify(theirs)) wrong.push({ open, ours, theirs });
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  it("says the same next step for every left-out change", () => {
    const wrong: unknown[] = [];
    for (const { status, activity, waitingCardId, merges, kind, listed, ...facts } of every({
      rejoins: [false, true],
      review: [null, { taskId: "t-review", key: "MTR-30", title: "Review" }],
      aheadKey: [null, "MTR-14"],
      alone: [false, true],
      listed: [false, true],
      status: ["open", "active", "done"],
      activity: [null, "idle", "starting", "running"],
      waitingCardId: [null, "card-1"],
      merges: [undefined, true],
      kind: ["checks", "run", "decision", "dependency"],
    })) {
      const entry = { taskId: "t-export", key: "MTR-14", title: "x", reason: "y", ...facts };
      const rows = (listed
        ? [
            {
              id: "t-export",
              status,
              activity,
              waitingCardId,
              waits: [{ kind }],
              ...(merges ? { waitingCardMerges: merges } : {}),
            },
          ]
        : []) as unknown as PanelTaskRow[];
      const ours = leftOutStep(entry, rows);
      if (ours !== panel.nextOf(entry, rows)) wrong.push({ entry, rows, ours });
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});
