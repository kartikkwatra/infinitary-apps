import { dirname } from "node:path";
import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { GitBatchHost } from "../../../tests/helpers/batchHost";
import { AT, change, type Host, host, PARSER, run } from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { Batches } from "./batches";
import { LEFTOVER_BRANCH_AGE_MS } from "./leftovers";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/batch-branch-name.md): real git against a bare host.
vi.setConfig({ testTimeout: 20_000 });

// Intent: INF-23273, "that branch name should be customizable", where a batch's "checks, comments
// and leftovers are still read and cleaned up after any number of changes" to the name, and no
// branch is ever deleted by a custom name's pattern. Its record is batchBranchName.test.ts.

const REPO = "repo-meter";
/** Where the project says it lives, since only a known host takes batches; git reaches `Host.bare`. */
const ORIGIN = "https://github.com/mae/meter.git";

/** One paused project whose batches are combined, pushed and cleaned up with real git. */
async function home(at: Host, clock: { now: number }) {
  run(at.home, "config", `url.${dirname(at.bare)}/.insteadOf`, `${dirname(ORIGIN)}/`);
  const db = freshDatabase();
  const repos = new RepoRegistry(db, at.home);
  seedProject(db, {
    id: REPO,
    name: "meter",
    path: at.home,
    origin: ORIGIN,
    delivery: "queue-pr",
  });
  const forge = new GitBatchHost(at);
  const approved = new Set<string>();
  const batches = new Batches({
    repos,
    forgeFor: () => forge,
    now: () => clock.now,
    approved: (taskId, head) => approved.has(`${taskId} ${head}`),
    live: () => true,
    story: async ({ taskId }) => ({ region: `The story of ${taskId}.`, projectText: "" }),
    settle: () => {},
    sentBack: () => {},
    addressMoved: () => {},
    held: () => {},
    note: () => {},
    taskNote: () => {},
    rebuild: () => {},
    practice: true,
  });
  await batches.control(REPO, { control: "pause" });
  const pass = async () => {
    await batches.pass(REPO);
    await batches.fitted(REPO);
  };
  return {
    repos,
    forge,
    record: () => batches.record(REPO),
    pass,
    start: async (one: BatchChange) => {
      approved.add(`${one.taskId} ${one.head}`);
      await batches.enqueue(REPO, one);
      expect(await batches.control(REPO, { control: "start-now" })).toBeUndefined();
      await pass();
    },
    withdraw: async (taskId: string) => {
      await batches.withdraw(REPO, taskId);
      await pass();
    },
  };
}

describe("the branch of a batch under a project's own name", () => {
  it("is removed by its whole name after the name changed twice, past a refused deletion, and a teammate's like it stays", async () => {
    const at = host();
    const clock = { now: AT };
    const app = await home(at, clock);
    // The host answers no deletion as a batch ends, so only the leftover look can remove one.
    app.forge.deleteBranch = async () => {
      throw new Error("GitHub answered 502");
    };
    const teammates = ["acme/batch-0badcafe", "train/0badcafe", "acme/batch-notes"];
    for (const branch of teammates) run(at.bare, "branch", branch, "main");
    const branches = () =>
      run(at.bare, "for-each-ref", "--format=%(refname:short)", "refs/heads/").split("\n");
    const saved = () => app.record().ownBranches?.map((own) => own.branch);

    app.repos.recordBatchNames(REPO, { inUse: "acme/batch-" });
    const parser = change(at, PARSER);
    await app.start(parser);
    const first = app.record().open?.branch as string;
    expect(first).toMatch(/^acme\/batch-[0-9a-f]{8}$/);
    expect(branches()).toContain(first);
    await app.withdraw(PARSER.taskId);
    expect(app.record().open).toBeUndefined();

    app.repos.recordBatchNames(REPO, { inUse: "train/" });
    await app.start(
      change(at, {
        taskId: "task-legend",
        title: "feat(chart): draw a legend",
        files: { "src/legend.ts": "export const legend = true;\n" },
        approvedAt: 4_000,
      }),
    );
    const second = app.record().open?.branch as string;
    expect(second).toMatch(/^train\/[0-9a-f]{8}$/);
    await app.withdraw("task-legend");
    app.repos.recordBatchNames(REPO, { inUse: "infinitary-batch/" });
    expect(branches()).toEqual(expect.arrayContaining([first, second]));
    expect(saved()).toEqual([first, second]);

    clock.now += LEFTOVER_BRANCH_AGE_MS + 60_000;
    await app.pass();
    expect(branches()).toEqual(expect.arrayContaining(teammates));
    expect(branches()).not.toContain(first);
    expect(branches()).not.toContain(second);
    expect(saved()).toBeUndefined();
  });
});
