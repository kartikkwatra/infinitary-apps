import { describe, expect, it } from "vitest";
import { rowWrites } from "../../../tests/helpers/rowWrites";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { ForgeAllowanceSpent } from "../forge";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RUN_WATCH_TICK_MS, type RunReading, RunWatcher } from "./runWatch";
import type { TypedWake } from "./wakes";

/**
 * INF-2149: a spent hourly allowance ended every run watch as unreadable and
 * woke its crewmate, though the run was still going. The watch now keeps
 * standing and reads again at the reset GitHub named.
 */
describe("RunWatcher on a spent allowance (INF-2149)", () => {
  it("keeps the watch standing, wakes no one, and reads again at GitHub's reset", async () => {
    const start = Date.parse("2026-11-01T00:36:45Z");
    const resetAt = Date.parse("2026-11-01T00:42:42Z");
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true, now: () => start });
    seedTask(tasks, { id: "t1", title: "Fix the phone check", status: "running" });
    const watch = {
      runId: 18_993_001_244,
      name: "phone",
      attempt: 1,
      since: start - 30 * 60_000,
      nextAt: start,
      failureSeen: false,
    };
    seedDelivery(tasks, "t1", { runWatches: [watch] });
    const reads: number[] = [];
    const steers: TypedWake[] = [];
    let answer: () => RunReading = () => {
      throw new ForgeAllowanceSpent(
        resetAt,
        "GitHub answered 403 to GET /repos/o/r/actions/runs/18993001244: API rate limit exceeded for user ID 3233006. (the hourly allowance is spent)",
      );
    };
    const watcher = new RunWatcher({
      tasks,
      inbox: { woken: () => false },
      read: async () => {
        reads.push(reads.length);
        return answer();
      },
      steer: async (_taskId, wake) => {
        steers.push(wake);
      },
    });
    await watcher.poll(start);
    expect(steers).toEqual([]);
    expect(tasks.get("t1")?.delivery?.runWatches).toEqual([{ ...watch, nextAt: resetAt }]);
    await watcher.poll(start + RUN_WATCH_TICK_MS);
    expect(reads).toHaveLength(1);
    answer = () => ({
      run: {
        id: watch.runId,
        name: "phone",
        headSha: "c342747a2d8f3e8b1c6e4f0a9b7d5e3c1a2b4d6f",
        branch: "fm/task-t1",
        attempt: 1,
        status: "completed",
        conclusion: "success",
        url: "https://github.com/kunchenguid/infinitary/actions/runs/18993001244",
      },
      list: { jobs: [], total: 0, complete: true },
    });
    await watcher.poll(resetAt);
    expect(reads).toHaveLength(2);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({ facts: { kind: "run-watch", outcome: "passed" } });
  });
});

/**
 * INF-2220: every run-watch read rewrote the task's whole delivery three
 * times - its checks, its failures and its watch, each its own write - and
 * each write saved the evidence again together with every permission
 * column, the history row and the turn's declarations, then moved the
 * board. A captain's 380 ms freeze sat in that write. An ordinary read now
 * commits once and saves only the evidence that moved: the read's own time
 * and when the next read is due.
 */
describe("RunWatcher's ordinary read (INF-2220)", () => {
  it("saves each read's time and next read once, leaving permissions, history and declarations unwritten", async () => {
    const start = Date.parse("2026-11-06T21:17:00Z");
    let now = start;
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true, now: () => now });
    seedTask(tasks, { id: "t1", title: "Fix the phone check", status: "running" });
    const watch = {
      runId: 41_478_071_255,
      name: "journeys",
      attempt: 1,
      since: start - 10 * 60_000,
      nextAt: start,
      failureSeen: false,
    };
    const refusal = {
      at: start - 60_000,
      title: "Phone check fixed",
      reason: "checks" as const,
      why: "The checks had not finished.",
    };
    const checkBack = { at: start - 60_000, until: start + 30 * 60_000, waitingFor: "journeys" };
    seedDelivery(tasks, "t1", { runWatches: [watch], checkBack });
    tasks.delivery.recordPermissionRecords("t1", { cardRefusal: refusal });
    const writes = rowWrites(db);
    const changes: number[] = [];
    tasks.onChange((change) => changes.push(change.seq));
    const running: RunReading = {
      run: {
        id: watch.runId,
        name: "journeys",
        headSha: "c4d0a220c089e1d83092fead988848b4fed1e80a",
        branch: "fm/task-t1",
        attempt: 1,
        status: "in_progress",
        conclusion: null,
        url: "https://github.com/octo/app/actions/runs/41478071255",
      },
      list: { jobs: [], total: 0, complete: true },
    };
    const watcher = new RunWatcher({
      tasks,
      inbox: { woken: () => false },
      read: async () => running,
      steer: async () => undefined,
    });

    for (const at of [start, start + RUN_WATCH_TICK_MS]) {
      now = at;
      await watcher.poll(at);
      const delivery = tasks.get("t1")?.delivery;
      // The read's own time and the next read move on every read, the run unchanged.
      expect(delivery?.runChecks).toMatchObject({ runId: watch.runId, state: "running", at });
      expect(delivery?.runWatches).toEqual([
        {
          ...watch,
          nextAt: at + RUN_WATCH_TICK_MS,
          // No job has a machine yet: the run reads as queued since the first read.
          reading: {
            head: running.run.headSha,
            url: running.run.url,
            state: "queued",
            since: start,
            at,
          },
          // Every read since the watch began found it waiting, with nothing else counted running.
          queue: { waitedMs: at - watch.since, heldMs: 0, at },
        },
      ]);
      expect(delivery?.cardRefusal).toEqual(refusal);
      expect(delivery?.checkBack).toEqual(checkBack);
      expect(writes.take()).toEqual([
        "task_delivery_evidence UPDATE",
        "tasks UPDATE",
        "task_board UPDATE",
      ]);
    }
    expect(changes).toHaveLength(2);
  });
});

/**
 * INF-4574 change 3: a crewmate watching a batch run it has no change in was
 * woken to diagnose a failure the batch's repair owns. The wake now carries
 * the batch the app knows the run checks, read only when a wake goes.
 */
describe("RunWatcher on a batch run", () => {
  it("carries the batch the run checks on its wake, and reads it only for a wake", async () => {
    const start = Date.parse("2026-11-16T18:02:00Z");
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true, now: () => start });
    seedTask(tasks, { id: "t1", title: "Keep the feed's last line", status: "running" });
    const watch = {
      runId: 19_461_022_517,
      name: "Batch pull request",
      attempt: 1,
      since: start - 10 * 60_000,
      nextAt: start,
      failureSeen: false,
    };
    seedDelivery(tasks, "t1", { runWatches: [watch] });
    const run = {
      id: watch.runId,
      name: "Batch pull request",
      headSha: "a93f07b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7",
      branch: "infinitary-batch/b1",
      attempt: 1,
      status: "in_progress" as const,
      conclusion: null as string | null,
      url: "https://github.com/example/app/actions/runs/19461022517",
    };
    const batch = {
      change: "#1766",
      head: run.headSha,
      members: [{ task: "INF-4518", title: "Keep the feed's last line when a task closes" }],
      current: true,
    };
    const asked: string[] = [];
    const steers: TypedWake[] = [];
    let reading: RunReading = { run, list: { jobs: [], total: 0, complete: true } };
    const watcher = new RunWatcher({
      tasks,
      inbox: { woken: () => false },
      read: async () => reading,
      steer: async (_taskId, wake) => {
        steers.push(wake);
      },
      batchOf: (taskId, read) => {
        asked.push(`${taskId} ${read.branch}`);
        return batch;
      },
    });
    await watcher.poll(start);
    expect(asked).toEqual([]);
    reading = {
      run: { ...run, status: "completed", conclusion: "success" },
      list: { jobs: [], total: 0, complete: true },
    };
    await watcher.poll(start + RUN_WATCH_TICK_MS);
    expect(asked).toEqual(["t1 infinitary-batch/b1"]);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({ facts: { kind: "run-watch", outcome: "passed", batch } });
  });
});

/**
 * The approved plan for a CI that takes few runs at once (docs/forge.md, "The
 * run watch"): a run waiting for a machine while another run of the project
 * runs does not use up its three hours, and with nothing else running it does.
 */
describe("RunWatcher while its run waits in its CI's queue", () => {
  const start = Date.parse("2026-12-21T09:00:00Z");
  const runId = 51_000_000_001;
  const run = (
    status: string,
    conclusion: string | null,
    jobs: RunReading["list"]["jobs"] = [],
  ): RunReading => ({
    run: {
      id: runId,
      name: "journeys",
      headSha: "d749195a2d8f3e8b1c6e4f0a9b7d5e3c1a2b4d6f",
      branch: "fm/task-t1",
      attempt: 1,
      status,
      conclusion,
      url: `https://github.com/octo/app/actions/runs/${runId}`,
    },
    // A run its concurrency group holds has no job yet.
    list: { jobs, total: jobs.length, complete: true },
  });
  function setup(others: boolean) {
    let now = start;
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true, now: () => now });
    seedTask(tasks, { id: "t1", title: "Fix the phone check", status: "running" });
    seedDelivery(tasks, "t1", {
      runWatches: [
        { runId, name: "journeys", attempt: 1, since: start, nextAt: start, failureSeen: false },
      ],
    });
    let answer = run("pending", null);
    const asked: { run?: number; head?: string }[] = [];
    const steers: TypedWake[] = [];
    const watcher = new RunWatcher({
      tasks,
      inbox: { woken: () => false },
      read: async () => answer,
      steer: async (_taskId, wake) => {
        steers.push(wake);
      },
      othersRunning: async (_taskId, own) => {
        asked.push(own);
        return others;
      },
    });
    return {
      steers,
      asked,
      answer: (next: RunReading) => {
        answer = next;
      },
      until: async (ms: number) => {
        for (; now <= start + ms; now += RUN_WATCH_TICK_MS) await watcher.poll(now);
      },
    };
  }

  it("keeps watching past three hours while another run runs, and wakes when the run ends", async () => {
    const { steers, asked, answer, until } = setup(true);
    await until(4 * 60 * 60_000);
    expect(steers).toEqual([]);
    expect(asked[0]).toEqual({ run: runId });
    answer(run("completed", "success"));
    await until(4 * 60 * 60_000 + RUN_WATCH_TICK_MS);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({ facts: { kind: "run-watch", outcome: "passed" } });
  });

  const job = (id: number, name: string, status: string, conclusion: string | null) => ({
    id,
    name,
    status,
    conclusion,
    failedAt: null,
  });

  // The review of the CI queue reading: a job waiting for an environment's approval waits for a
  // person, not a machine, so its wait counts even while another run of the project runs.
  it("ends at three hours while a job waits for approval, though another run runs", async () => {
    const { steers, answer, until } = setup(true);
    answer(run("waiting", null, [job(1, "deploy", "waiting", null)]));
    await until(3 * 60 * 60_000);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({ facts: { kind: "run-watch", outcome: "timed-out" } });
    expect(steers[0]?.facts).not.toHaveProperty("notStarted");
  });

  // The review of the CI queue reading: a run whose first job finished did start, so its wake
  // names the wait without saying the run has not started.
  it("does not say a run whose first job finished has not started", async () => {
    const { steers, answer, until } = setup(false);
    answer(
      run("in_progress", null, [
        job(1, "lint", "completed", "success"),
        job(2, "test", "pending", null),
      ]),
    );
    await until(3 * 60 * 60_000);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({ facts: { kind: "run-watch", outcome: "timed-out" } });
    expect(steers[0]?.facts).toHaveProperty("queuedMs");
    expect(steers[0]?.facts).not.toHaveProperty("notStarted");
  });

  it("ends at three hours with nothing else running, saying the run never started", async () => {
    const { steers, until } = setup(false);
    await until(3 * 60 * 60_000);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({
      facts: { kind: "run-watch", outcome: "timed-out", notStarted: true },
    });
  });
});
