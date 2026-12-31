import type { BatchChange, BatchControl } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { BatchHostForge } from "../../../tests/helpers/batchHost";
import {
  change,
  type Host,
  host,
  outsidePull,
  run,
  write,
} from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { practiceAt, report } from "../../../tests/helpers/practiceAt";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { Batches } from "./batches";
import { type Combined, type CombineInput, combine, LEFT_OUT_WORDS } from "./combine";
import { editedWhereMoved } from "./recommitted";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/waiting-batch-tip.md): real git against a bare host.
vi.setConfig({ testTimeout: 10_000 });

// Intent: INF-19268's approved plan ("Fit on approval": the app keeps the waiting batch's tip and
// tries only the change that was approved), and the ask that a batch whose changes already fit
// starts at once: it takes the changes on the tip and combines nothing again, a start pressed while
// a change is tried leaves that one to the next batch, and one after the default branch moved takes
// the changes that still go along.

const page = (at: Host, name: string, approvedAt: number) =>
  change(at, {
    taskId: `task-${name}`,
    title: `feat(${name}): a ${name} page`,
    files: { [`src/${name}.ts`]: `export const ${name} = "${name}";\n` },
    approvedAt,
  });

/** Someone else's work, landed on the default branch where the project lives. */
function lands(at: Host, path: string, text: string) {
  run(at.work, "fetch", "--quiet", "origin");
  run(at.work, "checkout", "--quiet", "-B", "newer", "origin/main");
  write(at.work, path, text);
  run(at.work, "add", "-A");
  run(at.work, "commit", "--quiet", "-m", "feat: work landed alone");
  run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  return run(at.work, "rev-parse", "HEAD");
}

/** The host of that project, whose batch pull request a test merges by hand and Stop closes. */
class GitHost extends BatchHostForge {
  constructor(private readonly at: Host) {
    super();
  }
  override async branchHead(branch: string) {
    return run(this.at.bare, "rev-parse", "--verify", `refs/heads/${branch}`);
  }
  override async openChange(input: { branch: string; title: string; body: string }) {
    this.batchHead = await this.branchHead(input.branch);
    return super.openChange(input);
  }
  override async close() {
    Object.assign(this.batch as object, { state: "closed" });
  }
  merged(mergedSha: string) {
    Object.assign(this.batch as object, { state: "closed", merged: true, mergedSha });
  }
}

/**
 * That project's own batches, on a clock each combine moves on by 31 s before its first try, as a
 * host slow to answer does (`FIRST_TRIES_MS`).
 */
function batchesAt(at: Host) {
  const db = freshDatabase();
  const repos = new RepoRegistry(db, at.home);
  const id = "repo-meter";
  seedProject(db, { id, name: "meter", path: at.home, origin: at.bare, delivery: "queue-pr" });
  const forge = new GitHost(at);
  const approved = new Set<string>();
  let now = Date.UTC(2026, 11, 29);
  let formed = 0;
  /** The change whose try does not end until the test lets it go. */
  let held: { taskId: string; reached: () => void; ends: Promise<void> } | undefined;
  const batches = new Batches({
    repos,
    forgeFor: () => forge,
    now: () => now,
    approved: (taskId, head) => approved.has(`${taskId} ${head}`),
    live: () => true,
    story: async () => ({ region: "", projectText: "" }),
    settle: () => {},
    sentBack: () => {},
    addressMoved: () => {},
    held: () => {},
    note: () => {},
    taskNote: () => {},
    rebuild: () => {},
    practice: true,
    branchCode: () => {
      formed += 1;
      return String(formed);
    },
    combine: async (input) => {
      now += 31_000;
      const made = await combine(input);
      if (input.changes[0]?.taskId !== held?.taskId) return made;
      held?.reached();
      await held?.ends;
      return made;
    },
  });
  return {
    /** Holds the next try of `taskId`: `reached` once it runs, and `letGo` ends it. */
    holds: (taskId: string) => {
      let letGo = () => {};
      const ends = new Promise<void>((resolve) => (letGo = resolve));
      const reached = new Promise<void>((resolve) => (held = { taskId, reached: resolve, ends }));
      return { reached, letGo };
    },
    control: (control: BatchControl) => batches.control(id, control),
    pass: () => batches.pass(id),
    later: (ms: number) => (now += ms),
    forge,
    batches,
    formed: () => formed,
    record: () => batches.record(id),
    approve: (one: BatchChange) => {
      approved.add(`${one.taskId} ${one.head}`);
      now += 1_000;
      return batches.enqueue(id, one);
    },
    /** A pass, and all it started. */
    settled: async () => {
      await batches.pass(id);
      await batches.fitted(id);
      await batches.pass(id);
      await batches.fitted(id);
    },
  };
}

const tried = (reads: readonly CombineInput[]) =>
  reads.flatMap(({ changes }) => changes.map(({ taskId }) => taskId));
const ids = (changes: readonly Pick<BatchChange, "taskId">[] | undefined) =>
  changes?.map(({ taskId }) => taskId);

describe("the waiting batch's tip", () => {
  it("is read back after a restart: only a change approved since is tried, and the batch holds all", async () => {
    const at = host();
    const line = [page(at, "title", 1_000), page(at, "legend", 2_000)];
    await practiceAt(at, { line }).run();

    const reads: CombineInput[] = [];
    const after = practiceAt(at, { line: [...line, page(at, "rows", 3_000)] }, reads);
    await after.run();
    expect(tried(reads)).toEqual(["task-rows"]);
    const batch = await after.form();
    expect(ids(batch?.members)).toEqual(["task-title", "task-legend", "task-rows"]);
    for (const name of ["title", "legend", "rows"])
      expect(run(at.home, "show", `${batch?.head}:src/${name}.ts`)).toBe(
        `export const ${name} = "${name}";`,
      );
  });

  it("starts a batch from what fits while another change is being tried, and leaves that one for the next", async () => {
    const at = host();
    const reads: CombineInput[] = [];
    const rows = page(at, "rows", 3_000);
    let batch: Combined | undefined;
    const home = practiceAt(
      at,
      { line: [page(at, "title", 1_000), page(at, "legend", 2_000)] },
      reads,
      ...[undefined, undefined, undefined],
      async () => {
        if (!batch && reads.at(-1)?.changes[0]?.taskId === "task-rows") batch = await home.form();
      },
    );
    await home.run();
    home.set({ line: [...home.record().line, rows] });
    await home.run();
    expect(ids(batch?.members)).toEqual(["task-title", "task-legend"]);
    expect(batch?.leftOut).toEqual([]);
    expect(run(at.home, "ls-tree", "--name-only", batch?.head ?? "", "src/rows.ts")).toBe("");
  });

  it("starts a batch after the default branch moved from the changes up to the first that no longer fits, trying none", async () => {
    const at = host();
    const reads: CombineInput[] = [];
    const line = [
      page(at, "title", 1_000),
      report(at, "task-report", "'date', 'total', 'tax'", 2_000),
      page(at, "legend", 3_000),
    ];
    const home = practiceAt(at, { line }, reads);
    await home.run();
    const main = lands(at, "src/report.ts", "export const rows = ['date', 'total', 'fee'];\n");
    reads.length = 0;

    const batch = await home.form();
    expect(tried(reads)).toEqual([]);
    expect(batch?.base).toBe(main);
    expect(ids(batch?.members)).toEqual(["task-title"]);
    expect(run(at.home, "show", `${batch?.head}:src/report.ts`)).toBe(
      "export const rows = ['date', 'total', 'fee'];",
    );

    // Not started yet, the next run tries only the two behind it, and tells the one that clashes.
    await home.run();
    expect(tried(reads)).toEqual(["task-report", "task-legend"]);
    expect(home.told.map(({ taskId }) => taskId)).toEqual(["task-report"]);
  });

  it("carries the changes behind one that left over its place, trying none again", async () => {
    const at = host();
    const reads: CombineInput[] = [];
    const [title, legend, rows] = [
      page(at, "title", 1_000),
      page(at, "legend", 2_000),
      page(at, "rows", 3_000),
    ];
    const home = practiceAt(at, { line: [title, legend, rows] }, reads);
    await home.run();
    reads.length = 0;

    home.set({ line: [legend, rows] });
    const batch = await home.form();
    expect(tried(reads)).toEqual([]);
    expect(ids(batch?.members)).toEqual(["task-legend", "task-rows"]);
    expect(run(at.home, "ls-tree", "--name-only", batch?.head ?? "", "src/").split("\n")).toEqual([
      "src/legend.ts",
      "src/parser.ts",
      "src/report.ts",
      "src/rows.ts",
    ]);
  });

  it("keeps an edit two changes both made once the first of them leaves", async () => {
    const at = host();
    const same = "export const rows = ['date', 'total', 'tax'];\n";
    const shared = (name: string, approvedAt: number) =>
      change(at, {
        taskId: `task-${name}`,
        title: `feat(${name}): tax`,
        files: { "src/report.ts": same, [`src/${name}.ts`]: `export const ${name} = 1;\n` },
        approvedAt,
      });
    const [first, second] = [shared("first", 1_000), shared("second", 2_000)];
    const home = practiceAt(at, { line: [first, second] });
    await home.run();
    home.set({ line: [second] });
    await home.run();
    const batch = await home.form();
    expect(ids(batch?.members)).toEqual(["task-second"]);
    expect(run(at.home, "show", `${batch?.head}:src/report.ts`)).toBe(same.trim());
  });

  // Intent: the ask that a start after the default branch moved is quick. Reading whether a carried
  // version kept all of its work merges it again, so only one the move could reach is read.
  it("reads again only the versions that edited a file the move changed, in a commit or in a merge", async () => {
    const at = host();
    const report = "src/report.ts";
    const from = run(at.work, "rev-parse", "origin/main");
    const plain = page(at, "title", 1_000);
    const edited = change(at, {
      taskId: "task-legend",
      title: "feat(legend): columns",
      files: { [report]: "export const rows = ['date', 'legend'];\n" },
      approvedAt: 2_000,
    });
    const other = page(at, "rows", 3_000);
    run(at.work, "checkout", "--quiet", "--detach", plain.head);
    run(at.work, "merge", "--quiet", "--no-commit", other.head);
    write(at.work, report, "export const rows = ['date', 'settled'];\n");
    run(at.work, "add", "-A");
    run(at.work, "commit", "--quiet", "-m", "feat(title): settle the columns");
    const settled = run(at.work, "rev-parse", "HEAD");
    const onto = lands(at, report, "export const rows = ['date', 'total', 'fee'];\n");
    /** A version that merged `others` into `head`; `own` keeps its own files over theirs. */
    const merging = (head: string, own: boolean, ...others: string[]) => {
      run(at.work, "checkout", "--quiet", "--detach", head);
      run(at.work, "merge", "--quiet", ...(own ? ["-s", "ours"] : []), "-m", "merge", ...others);
      return run(at.work, "rev-parse", "HEAD");
    };
    const keptOwn = merging(plain.head, true, onto);
    const tookTheirs = merging(plain.head, false, onto);
    const ofThree = merging(plain.head, false, other.head, page(at, "grid", 4_000).head);
    const later = lands(at, report, "export const rows = ['date', 'total', 'net'];\n");
    const elsewhere = lands(at, "src/other.ts", "export const other = 1;\n");

    const editing = [edited.head, settled];
    const heads = [plain.head, ...editing];
    expect([...(await editedWhereMoved(at.work, from, onto, heads))]).toEqual(editing);
    expect((await editedWhereMoved(at.work, later, elsewhere, heads)).size).toBe(0);
    expect([
      ...(await editedWhereMoved(at.work, onto, later, [plain.head, keptOwn, tookTheirs, ofThree])),
    ]).toEqual([keptOwn, ofThree]);
    // One this clone no longer holds leaves none read, so each counts and is tried again.
    const lost = [plain.head, "1".repeat(40)];
    expect([...(await editedWhereMoved(at.work, from, onto, lost))]).toEqual(lost);
  });

  // Intent: docs/forge.md, "Batches of your own": a change is left out with its reason when its
  // branch is no longer at the approved version, and an outside pull request the project's merge
  // setting refuses is left out to merge alone.
  it("says why a change that cannot go stays out of a batch others start, after the default branch moved too", async () => {
    const at = host();
    const moved = page(at, "legend", 2_000);
    const { change: outside } = outsidePull(at);
    const line = [page(at, "title", 1_000), moved, outside];
    const home = practiceAt(at, { line, ways: { merge: false, squash: true, rebase: true } });
    run(at.work, "checkout", "--quiet", "-B", "again", moved.head);
    write(at.work, "src/legend.ts", "export const legend = 2;\n");
    run(at.work, "commit", "--quiet", "-am", "feat(legend): again");
    run(at.work, "push", "--quiet", "origin", `HEAD:refs/heads/${moved.branch}`);
    await home.run();
    lands(at, "src/other.ts", "export const other = 1;\n");

    const batch = await home.form();
    expect(ids(batch?.members)).toEqual(["task-title"]);
    expect(
      batch?.leftOut.map(({ change: { taskId }, reason, alone }) => [taskId, reason, alone]),
    ).toEqual([
      ["task-legend", LEFT_OUT_WORDS.moved, undefined],
      ["task-review", LEFT_OUT_WORDS.outsideNoMergeCommit, true],
    ]);
  });

  it("leaves a stacked change in line while the one it is stacked on is not tried yet at its new version", async () => {
    const at = host();
    const [title, below] = [page(at, "title", 1_000), page(at, "legend", 2_000)];
    const above: BatchChange = {
      ...change(at, {
        taskId: "task-above",
        title: "feat(above): on the legend",
        files: { "src/above.ts": "export const above = 1;\n" },
        from: below.head,
        approvedAt: 3_000,
      }),
      base: below.branch,
    };
    // The one below goes nowhere at this version, so the one above it cannot go either.
    const home = practiceAt(at, { line: [title, { ...below, head: title.head }, above] });
    await home.run();
    home.set({ line: [title, below, above] });
    const batch = await home.form();
    expect(ids(batch?.members)).toEqual(["task-title"]);
    expect(batch?.leftOut).toEqual([]);
  });

  // Intent: the captain's question of Dec 29, 2026, why a batch of 1 change formed while over 50
  // approved ones waited. That batch formed the moment one repaired before its merge had merged.
  it("forms by itself with every waiting change that fits, once a repaired batch merged as new commits", async () => {
    const at = host();
    const home = batchesAt(at);
    await home.approve(page(at, "title", 1_000));
    await home.settled();
    const { open } = home.record();
    expect(ids(open?.members)).toEqual(["task-title"]);
    run(at.work, "fetch", "--quiet", "origin");
    const waiting = [
      change(at, {
        taskId: "task-legend",
        title: "feat(legend): a legend page",
        files: { "src/legend.ts": "export const legend = 1;\n" },
        from: open?.head as string,
        approvedAt: 2_000,
      }),
      page(at, "rows", 3_000),
      page(at, "grid", 4_000),
      report(at, "task-report", "'date', 'total', 'tax'", 5_000),
    ];
    for (const one of waiting) await home.approve(one);
    await home.settled();

    // The host rebases the batch's changes onto the default branch, the repair's own with them.
    lands(at, "src/title.ts", 'export const title = "title";\n');
    home.forge.merged(
      lands(at, "src/report.ts", "export const rows = ['date', 'total', 'fee'];\n"),
    );
    await home.settled();
    expect(ids(home.record().open?.members)).toEqual(["task-legend", "task-rows", "task-grid"]);
    expect(home.formed()).toBe(2);
  });

  // The same question's other half: the wait for the tries holds up neither the person nor the
  // batch for good, and a batch stopped by hand puts its changes back in the same line.
  describe("while a batch that forms by itself waits for a try", () => {
    /** Three changes in line, the first on the tip, and the try of the second under way. */
    async function waiting() {
      const at = host();
      const home = batchesAt(at);
      const trying = home.holds("task-legend");
      await home.control({ control: "pause" });
      const line = [page(at, "title", 1_000), page(at, "legend", 2_000), page(at, "rows", 3_000)];
      for (const one of line) await home.approve(one);
      await trying.reached;
      await home.control({ control: "resume" });
      await home.pass();
      expect(home.record()).toMatchObject({ line });
      expect(home.record().open).toBeUndefined();
      return { at, home, letGo: trying.letGo };
    }
    const members = ({ record }: ReturnType<typeof batchesAt>) => ids(record().open?.members);

    it("forms it as soon as the last try ends, with no pass asked", async () => {
      const { home, letGo } = await waiting();
      letGo();
      await vi.waitFor(() =>
        expect(members(home)).toEqual(["task-title", "task-legend", "task-rows"]),
      );
    });

    it("waits for no change approved after it came due", async () => {
      const { at, home, letGo } = await waiting();
      const later = home.holds("task-grid");
      await home.approve(page(at, "grid", 4_000));
      letGo();
      await later.reached;
      await home.pass();
      expect(members(home)).toEqual(["task-title", "task-legend", "task-rows"]);
      later.letGo();
      await home.settled();
    });

    it("takes what fits by then at once on Start now", async () => {
      const { home, letGo } = await waiting();
      await home.control({ control: "start-now" });
      await home.pass();
      expect(members(home)).toEqual(["task-title"]);
      letGo();
      await home.settled();
      expect(home.formed()).toBe(1);
    });

    it("forms none once paused, and waits anew for all of them on Resume, however long the pause", async () => {
      const { home, letGo } = await waiting();
      await home.control({ control: "pause" });
      home.later(60 * 60_000);
      await home.pass();
      await home.control({ control: "resume" });
      await home.pass();
      expect(home.formed()).toBe(0);
      letGo();
      await home.settled();
      expect(members(home)).toEqual(["task-title", "task-legend", "task-rows"]);
    });

    it("forms it with what fits once no try ended for five minutes", async () => {
      const { home, letGo } = await waiting();
      home.later(4 * 60_000);
      await home.pass();
      expect(home.formed()).toBe(0);
      home.later(60_000);
      await home.pass();
      expect(members(home)).toEqual(["task-title"]);
      letGo();
      await home.settled();
    });

    it("forms it with what fits within an hour where the default branch moves before each try ends", async () => {
      const at = host();
      const line = [page(at, "title", 1_000), report(at, "task-report", "'date', 'tax'", 2_000)];
      lands(at, "src/report.ts", "export const rows = ['date', 'total', 'fee'];\n");
      let moves = 0;
      const moving = () => {
        moves += 1;
        lands(at, "src/moves.ts", `export const moves = ${moves};\n`);
      };
      const home = practiceAt(at, { line }, [], undefined, undefined, undefined, moving);
      const formed: (string[] | undefined)[] = [];
      while (formed.length < 5) {
        home.later(20 * 60_000);
        await home.run();
        formed.push(ids((await home.form(true))?.members));
      }
      expect(formed).toEqual([undefined, undefined, undefined, undefined, ["task-title"]]);
    });

    it("goes on with its tries on the new version where the default branch moved during one", async () => {
      const at = host();
      const line = [page(at, "title", 1_000), page(at, "legend", 2_000), page(at, "rows", 3_000)];
      const reads: CombineInput[] = [];
      let moved: string | undefined;
      const passing = async () => {
        if (moved || reads.length < 2) return;
        moved = lands(at, "src/other.ts", "export const other = 1;\n");
        expect(await home.form(true)).toBeUndefined();
      };
      const home = practiceAt(at, { line }, reads, undefined, undefined, undefined, passing);
      await home.run();
      expect(tried(reads.slice(0, 2))).toEqual(["task-title", "task-legend"]);
      expect(reads.slice(2).map(({ onto, changes }) => [ids(changes), onto])).toEqual([
        [["task-legend"], moved],
        [["task-rows"], moved],
      ]);
    });

    it("waits for no change again whose try ended while a stacked change's branch was moved elsewhere", async () => {
      const at = host();
      const title = page(at, "title", 1_000);
      const clashes = report(at, "task-report", "'date', 'tax'", 4_000);
      lands(at, "src/report.ts", "export const rows = ['date', 'total', 'fee'];\n");
      const below = page(at, "legend", 2_000);
      const old = { head: "0".repeat(40), base: "9".repeat(40) };
      const made = change(at, {
        taskId: "task-above",
        title: "feat(above): on the legend",
        files: { "src/above.ts": "export const above = 1;\n" },
        from: below.head,
        approvedAt: 3_000,
      });
      const above: BatchChange = {
        ...made,
        after: below.taskId,
        base: below.branch,
        admission: {
          approval: "above-click",
          base: old.head,
          parent: {
            ...old,
            child: made.head,
            task: below.taskId,
            branch: below.branch,
            permission: "below-click",
          },
        },
      };
      run(at.work, "push", "--quiet", "--force", "origin", `${title.head}:${below.branch}`);
      const home = practiceAt(at, { line: [title, below, above, clashes] });
      await home.run();
      expect(ids((await home.form(true))?.members)).toEqual(["task-title"]);
    });

    it("takes back every change of a stopped batch with those that waited behind it", async () => {
      const at = host();
      const home = batchesAt(at);
      await home.approve(page(at, "title", 1_000));
      await home.settled();
      await home.approve(page(at, "legend", 2_000));
      await home.approve(page(at, "rows", 3_000));
      await home.settled();
      expect(members(home)).toEqual(["task-title"]);

      const again = home.holds("task-title");
      const head = home.record().open?.head as string;
      expect(await home.control({ control: "stop", head })).toBeUndefined();
      await home.control({ control: "resume" });
      await home.pass();
      await again.reached;
      again.letGo();
      await home.settled();
      expect(members(home)?.toSorted()).toEqual(["task-legend", "task-rows", "task-title"]);
      expect(home.formed()).toBe(2);
    });
  });

  it("saves an approval, a withdrawal and Pause while a change is being tried, and ends holding what still stands", async () => {
    const at = host();
    const line = [
      page(at, "title", 1_000),
      page(at, "legend", 2_000),
      page(at, "rows", 3_000),
    ] as const;
    const [title, legend, rows] = line;
    const db = freshDatabase();
    const repos = new RepoRegistry(db, at.home);
    seedProject(db, {
      id: "repo-meter",
      name: "meter",
      path: at.home,
      origin: at.bare,
      delivery: "queue-pr",
    });
    const forge = new BatchHostForge();
    const approved = new Set<string>();
    /** The try of the legend change, held until the test lets it go. */
    let reached = () => {};
    let letGo = () => {};
    const trying = new Promise<void>((resolve) => (reached = resolve));
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const batches = new Batches({
      repos,
      forgeFor: () => forge,
      now: () => Date.UTC(2026, 11, 26),
      approved: (taskId, head) => approved.has(`${taskId} ${head}`),
      live: () => true,
      story: async () => ({ region: "", projectText: "" }),
      settle: () => {},
      sentBack: () => {},
      addressMoved: () => {},
      held: () => {},
      note: () => {},
      taskNote: () => {},
      rebuild: () => {},
      practice: true,
      combine: async (input) => {
        const made = await combine(input);
        if (input.changes[0]?.taskId === "task-legend") {
          reached();
          await held;
        }
        return made;
      },
    });
    const approve = (one: BatchChange) => {
      approved.add(`${one.taskId} ${one.head}`);
      return batches.enqueue("repo-meter", one);
    };
    const record = () => batches.record("repo-meter");
    await batches.control("repo-meter", { control: "pause" });
    await approve(title);
    await approve(legend);
    void batches.pass("repo-meter");
    await trying;

    // Each write is asked and saved while that try still runs.
    await approve(rows);
    await batches.control("repo-meter", { control: "resume" });
    await batches.control("repo-meter", { control: "pause" });
    approved.delete(`task-title ${title.head}`);
    await batches.withdraw("repo-meter", "task-title");
    expect(record().paused).toBeDefined();
    expect(ids(record().line)).toEqual(["task-legend", "task-rows"]);

    letGo();
    await batches.pass("repo-meter");
    await batches.fitted("repo-meter");
    expect(record().checked?.entries.map(({ taskId, state }) => [taskId, state])).toEqual([
      ["task-legend", "fits"],
      ["task-rows", "fits"],
    ]);
    const tip = run(at.home, "rev-parse", "refs/infinitary/practice/head");
    expect(run(at.home, "ls-tree", "--name-only", tip, "src/").split("\n")).toEqual([
      "src/legend.ts",
      "src/parser.ts",
      "src/report.ts",
      "src/rows.ts",
    ]);
    db.close();
  });
});
