import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { GitEndpoint } from "../forge/gitEndpoint/gitEndpoint";
import type { WorkflowJobList, WorkflowRun } from "../forge/workflows";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";
import { RUN_WATCH_LIMIT } from "./runWatch";
import { WorkflowEvidenceService } from "./workflowEvidence";

/**
 * INF-17847: a crewmate looked at another task's phone run while checking
 * the queue, and the app watched that run for it for about 8 hours, then
 * told it to report what stopped its work when the run's owner cancelled
 * it. A short read now watches only the task's own runs by itself; any
 * other run only when the read asks with watch true.
 */
const RUNNING: WorkflowRun = {
  id: 0,
  name: "phone",
  headSha: "8b1f0c2d7e5a4b3c9d0e1f2a3b4c5d6e7f809112",
  branch: null,
  attempt: 1,
  status: "in_progress",
  conclusion: null,
  url: "https://github.com/acme/app/actions/runs/0",
  startedAt: 1,
};
const JOBS: WorkflowJobList = {
  jobs: [{ id: 7, name: "iphone", status: "queued", conclusion: null, failedAt: null }],
  total: 1,
  complete: true,
};

function setup(
  created: (taskId: string) => readonly string[] = () => [],
  { origin }: { origin?: string } = {},
) {
  const db = openInMemoryDatabase();
  seedProject(db, {
    id: "r1",
    name: "app",
    path: "/fleet/app",
    addedAt: 1,
    ...(origin ? { origin } : {}),
  });
  const tasks = new TaskService({ db, strict: true });
  const runs = new Map<number, WorkflowRun>();
  const workflows = {
    run: async (id: number) => {
      const run = runs.get(id);
      if (!run) throw new Error(`no run ${id}`);
      return run;
    },
    jobs: async () => JOBS,
  };
  const evidence = new WorkflowEvidenceService({
    tasks,
    repos: { get: () => ({ id: "r1", path: "/fleet/app", name: "app" }) } as never,
    forgeFor: () => ({ workflows }) as never,
    createdBranches: created,
    now: () => 1_000,
  });
  seedTask(tasks, {
    id: "reader",
    title: "Stop one slow command from holding the turn",
    repoId: "r1",
    status: "running",
    worktreeDir: "/fleet/wt/reader",
    branch: "inf/slow-command-6480",
  });
  seedTask(tasks, {
    id: "owner",
    title: "Phone queue",
    repoId: "r1",
    status: "running",
    worktreeDir: "/fleet/wt/owner",
    branch: "inf/phone-queue-1678",
  });
  seedTask(tasks, {
    id: "placed",
    title: "Release notes on the studio Mac",
    repoId: "r1",
    status: "running",
    deviceId: "studio",
    branch: "inf/release-notes-2207",
  });
  let next = 51519473450;
  const runOn = (branch: string | null, over: Partial<WorkflowRun> = {}) => {
    const run = { ...RUNNING, id: next++, branch, ...over };
    runs.set(run.id, run);
    return run;
  };
  const watched = (task = "reader") =>
    (tasks.get(task)?.delivery?.runWatches ?? []).map((w) => w.runId);
  return { tasks, evidence, runOn, runs, watched };
}

describe("a short read watches only the task's own runs (INF-17847)", () => {
  it("leaves another task's running run unwatched, names whose branch it is and how to ask", async () => {
    const { tasks, evidence, runOn, watched } = setup();
    const theirs = runOn("inf/phone-queue-1678");
    const answer = await evidence.read("reader", { runId: theirs.id });
    expect(watched()).toEqual([]);
    expect(tasks.get("reader")?.delivery?.runChecks).toBeUndefined();
    const ownerKey = tasks.get("owner")?.key;
    expect(answer).toContain(`branch inf/phone-queue-1678, ${ownerKey}'s branch`);
    expect(answer).toContain("no wake will come for it");
    expect(answer).toContain("read it again with watch true");
    expect(answer).not.toContain("The app watches this run");

    const main = runOn("main");
    expect(await evidence.read("reader", { runId: main.id })).toContain(
      "branch main, no branch of this task",
    );
    expect(watched()).toEqual([]);
  });

  it("watches another task's run when the read asks, and keeps that watch on a later plain read", async () => {
    const { tasks, evidence, runOn, runs, watched } = setup();
    const batch = runOn("infinitary-batch/2811");
    expect(await evidence.read("reader", { runId: batch.id, watch: true })).toContain(
      "The app watches this run",
    );
    expect(watched()).toEqual([batch.id]);
    expect(tasks.get("reader")?.delivery?.runChecks?.runId).toBe(batch.id);
    expect(await evidence.read("reader", { runId: batch.id })).toContain(
      "The app watches this run",
    );
    expect(watched()).toEqual([batch.id]);
    runs.set(batch.id, { ...batch, status: "completed", conclusion: "cancelled" });
    expect(await evidence.read("reader", { runId: batch.id })).toContain("The run has ended");
    expect(watched()).toEqual([]);
  });

  it("watches a run on the task's own branch, an earlier one, or one it created here, with no ask", async () => {
    const endpoint = await GitEndpoint.open({
      keysDir: join(scratchDir("infinitary-own-runs-endpoint-"), "keys"),
      createdFile: join(scratchDir("infinitary-own-runs-endpoint-"), "created.json"),
      hosts: () => [],
      signInFor: async () => undefined,
      ownedBranches: () => [],
      log: () => {},
    });
    onTestFinished(() => endpoint.close());
    endpoint.carryCreated("reader", { "github.com/acme/app": ["tmp/check-phone-queue"] });
    const { tasks, evidence, runOn, watched } = setup((taskId) =>
      endpoint.createdBranchesOf(taskId),
    );
    seedDelivery(tasks, "reader", {
      formerBranches: [{ branch: "inf/slow-command-old", at: 1 }],
    });
    const own = runOn("inf/slow-command-6480");
    const former = runOn("inf/slow-command-old");
    const pushed = runOn("tmp/check-phone-queue");
    for (const run of [own, former, pushed])
      expect(await evidence.read("reader", { runId: run.id })).toContain(
        "The app watches this run",
      );
    expect(watched()).toEqual([own.id, former.id, pushed.id]);
  });

  it("watches a run the task started on the default branch, even once its first watch had no room", async () => {
    const { tasks, evidence, runOn, watched } = setup();
    const full = Array.from({ length: RUN_WATCH_LIMIT }, () => runOn("inf/slow-command-6480"));
    for (const run of full) evidence.watchStarted("reader", run.id);
    const release = runOn("main");
    expect(evidence.watchStarted("reader", release.id)).toContain("this run is not watched");
    expect(watched()).not.toContain(release.id);
    seedDelivery(tasks, "reader", { runWatches: [] });
    expect(await evidence.read("reader", { runId: release.id })).toContain(
      "The app watches this run",
    );
    expect(watched()).toEqual([release.id]);
  });

  it("refuses watch beside a job before reading anything", async () => {
    const { evidence, runOn } = setup();
    const run = runOn("main");
    expect(await evidence.read("reader", { runId: run.id, jobId: 7, watch: true })).toContain(
      "watch takes runId alone",
    );
  });

  it("watches a GitLab pipeline of the task's own merge request, and leaves another's", async () => {
    const { tasks, evidence, runOn, watched } = setup(undefined, {
      origin: "https://gitlab.com/acme/app.git",
    });
    seedDelivery(tasks, "reader", { prNumber: 214 });
    expect(tasks.changesFor("reader").map((change) => change.handle)).toEqual([
      expect.objectContaining({ kind: "mr", number: 214 }),
    ]);
    const theirs = runOn("refs/merge-requests/215/head", { request: 215 });
    expect(await evidence.read("reader", { runId: theirs.id })).toContain("Not watched");
    const own = runOn("refs/merge-requests/214/head", { request: 214 });
    const merged = runOn("refs/merge-requests/214/merge", { request: 214 });
    for (const run of [own, merged])
      expect(await evidence.read("reader", { runId: run.id })).toContain(
        "The app watches this run",
      );
    expect(watched()).toEqual([own.id, merged.id]);
  });

  it("takes the branches a computer the task runs on created there", async () => {
    const { evidence, runOn, watched } = setup();
    const there = runOn("tmp/check-release-notes");
    expect(
      await evidence.read("placed", { runId: there.id, created: ["tmp/check-release-notes"] }),
    ).toContain("The app watches this run");
    expect(watched("placed")).toEqual([there.id]);
  });
});
