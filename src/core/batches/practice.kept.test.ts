import type { BatchRecord } from "@shared/batches";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { RepoView } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import {
  AT,
  change,
  type Host,
  host,
  outsidePull,
  PARSER,
  run,
  write,
} from "../../../tests/helpers/combineHost";
import { practiceAt, report } from "../../../tests/helpers/practiceAt";
import { type CombineInput, combine } from "./combine";
import { combined } from "./line";
import { batchesView } from "./view";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): real git against a bare host, as practice.test.ts.
vi.setConfig({ testTimeout: 10_000 });

// Intent: the captain's ask why a line with "30+ changes already fit" read "52 not checked yet",
// and the approved plan that answers it: the Batches panel keeps its last fit result through a
// restart, a merged batch and a change that moves during a check, and gives a reason to a change
// a finished check left out.

const title = (at: Host, approvedAt = 3_000, text = "Report") =>
  change(at, {
    taskId: "task-title",
    title: "feat(report): title",
    files: { "src/title.ts": `export const title = '${text}';\n` },
    approvedAt,
  });

/** The waiting line as the panel reads it eight minutes after `AT`. */
function panel(record: BatchRecord, practice?: ReturnType<typeof practiceAt>) {
  const repo: RepoView = {
    id: "repo-meter",
    name: "meter",
    path: "/projects/meter",
    setupKind: "clone",
    kind: "project",
    origin: null,
    host: { kind: "github", name: "github.com" },
    delivery: "queue-pr",
    autonomy: false,
    rigor: "standard",
    runsOn: AUTOMATIC_COMPUTER,
    batch: record,
  };
  const [shown] = batchesView({
    repos: [repo],
    projectOf: () => undefined,
    place: () => "GitHub",
    reading: () => undefined,
    task: () => undefined,
    approval: () => undefined,
    review: () => undefined,
    now: AT + 8 * 60_000,
    ...(practice ? { practice: () => practice.snapshot() } : {}),
  }).repos;
  return {
    at: shown?.practiceAt,
    line: shown?.line.map((each) => [
      each.taskId,
      each.practice ??
        (each.practiceMoved ? "moved" : (each.practiceClashesWith ?? "not checked yet")),
    ]),
  };
}

describe("the last finished check of the waiting line", () => {
  it("is read again after a restart, and a change that joined since is not checked yet", async () => {
    const at = host();
    const first = report(at, "task-first", "'date', 'total', 'tax'", 1_000);
    const second = report(at, "task-second", "'date', 'total', 'fee'", 2_000);
    const before = practiceAt(at, { line: [first, second] });
    await before.run();
    expect(panel(before.record(), before)).toEqual({
      at: undefined,
      line: [
        ["task-first", "fits"],
        ["task-second", "rebuilding"],
      ],
    });

    const after = practiceAt(at, before.record());
    after.set({ line: [...after.record().line, title(at)] });
    expect(panel(after.record(), after)).toEqual({
      at: AT,
      line: [
        ["task-first", "fits"],
        ["task-second", "rebuilding"],
        ["task-title", "not checked yet"],
      ],
    });
    await after.run();
    expect(after.told).toEqual([]);
    expect(panel(after.record(), after)).toEqual({
      at: undefined,
      line: [
        ["task-first", "fits"],
        ["task-second", "rebuilding"],
        ["task-title", "fits"],
      ],
    });
  });

  it("stands with its age once the open batch it was made on merged, until the next check", async () => {
    const at = host();
    const member = change(at, { ...PARSER, taskId: "task-member" });
    const batch = await combine({
      repoDir: at.home,
      defaultBranch: "main",
      changes: [member],
      at: AT,
    });
    run(at.home, "push", "--quiet", "origin", `${batch.head}:refs/heads/infinitary-batch/31`);
    const home = practiceAt(at, {
      ...combined({ line: [], receipts: [], leftOut: [] }, batch, {
        branch: "infinitary-batch/31",
        at: AT,
      }),
      line: [title(at)],
    });
    await home.run();
    expect(panel(home.record(), home)).toEqual({ at: undefined, line: [["task-title", "fits"]] });

    run(at.home, "push", "--quiet", "origin", `${batch.head}:refs/heads/main`);
    home.set({ open: undefined });
    expect(panel(home.record(), home)).toEqual({ at: AT, line: [["task-title", "fits"]] });
    await home.run();
    expect(panel(home.record(), home)).toEqual({ at: undefined, line: [["task-title", "fits"]] });
  });

  it("keeps every other change's reading when one is replaced while the check runs", async () => {
    const at = host();
    const first = report(at, "task-first", "'date', 'total', 'tax'", 1_000);
    const second = report(at, "task-second", "'date', 'total', 'fee'", 2_000);
    const moving = title(at);
    const reads: CombineInput[] = [];
    const home = practiceAt(
      at,
      { line: [first, second, moving] },
      reads,
      undefined,
      undefined,
      undefined,
      // Another text: git gives the same edit committed twice within a second one commit id.
      () => reads.length === 1 && home.set({ line: [first, second, title(at, 3_000, "Totals")] }),
    );
    await home.run();
    expect(panel(home.record(), home).line).toEqual([
      ["task-first", "fits"],
      ["task-second", "rebuilding"],
      ["task-title", "not checked yet"],
    ]);
    await home.run();
    expect(reads).toHaveLength(2);
    expect(panel(home.record(), home).line?.at(-1)).toEqual(["task-title", "fits"]);
  });

  it("says a change's pushed branch is no longer at its approved version", async () => {
    const at = host();
    const first = report(at, "task-first", "'date', 'total', 'tax'", 1_000);
    const approved = title(at);
    write(at.work, "src/title.ts", "export const title = 'Totals';\n");
    run(at.work, "commit", "--quiet", "-am", "wip: a later title");
    run(at.work, "push", "--quiet", "origin", `HEAD:refs/heads/${approved.branch}`);
    const home = practiceAt(at, { line: [first, approved] });
    await home.run();
    expect(home.told).toEqual([]);
    expect(panel(home.record(), home).line).toEqual([
      ["task-first", "fits"],
      ["task-title", "moved"],
    ]);
  });

  it("says an outside pull request clashes with the branch work goes into", async () => {
    const at = host();
    const outside = outsidePull(at).change;
    run(at.work, "checkout", "--quiet", "-B", "newer", "origin/main");
    write(at.work, "src/report.ts", "export const rows = ['date', 'total', 'device'];\n");
    run(at.work, "commit", "--quiet", "-am", "feat(report): a device row");
    run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    const home = practiceAt(at, { line: [title(at, 1_000), outside] });
    await home.run();
    expect(home.told).toEqual([]);
    expect(panel(home.record(), home).line).toEqual([
      ["task-title", "fits"],
      ["task-review", "main"],
    ]);
  });

  it("does not blame the branch for an outside pull request that clashes with the open batch", async () => {
    const at = host();
    const outside = outsidePull(at).change;
    const member = report(at, "task-member", "'date', 'total', 'device'", 500);
    const batch = await combine({
      repoDir: at.home,
      defaultBranch: "main",
      changes: [member],
      at: AT,
    });
    run(at.home, "push", "--quiet", "origin", `${batch.head}:refs/heads/infinitary-batch/31`);
    const home = practiceAt(at, {
      ...combined({ line: [], receipts: [], leftOut: [] }, batch, {
        branch: "infinitary-batch/31",
        at: AT,
      }),
      line: [outside],
    });
    await home.run();
    expect(panel(home.record(), home).line).toEqual([["task-review", "not checked yet"]]);
  });
});
