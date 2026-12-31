import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEPT_JOB_ORDER } from "@shared/keptJobs";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "../helper/placedTasks";
import type { TaskClosedReason } from "../storage/taskRecordTypes";
import { KeptJobs } from "../tasks/keptJobs";
import { KeptRunning, keptJobId, keptRoots, runKeptJobHere } from "../tasks/keptRunning";
import { LeftoverPrograms, placedLeftovers } from "../tasks/leftoverPrograms";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { readStops, taskStopsCommand } from "../tasks/taskStops";
import { HandedAhead } from "./handedAhead";
import { PlacedCloses } from "./placedCloses";
import type { WorkDevices } from "./workDevices";

/**
 * Outside issue #2585: a job the person asked to keep was removed when its task
 * closed as carried on by one that runs on another computer. The rules, as
 * docs/leftover-programs.md ("A task carried on by another") words them:
 *
 * 1. When a task closes because another carries its work on, or a
 *    stronger-model retry replaces it, its kept job goes on running, wherever
 *    the next task runs and while that task has no computer yet, and the next
 *    task's own close decides it, whether it comes after or before the first
 *    task's.
 *    A computer that is asked the first task's close again afterwards, as
 *    after every start of the app, repeats its first answer, which changes
 *    nothing: the job is neither listed nor removed again (review INF-24000).
 * 2. The first task's ordinary stops run once: at the next task's close when
 *    that runs on the same computer, and otherwise once it is known not to.
 *
 * Bounded check: a job on a work computer or on the home, every place the
 * next task can have and get, the three ways one follows another, every close
 * reason, and both orders of the two closes, through the real close orders,
 * sweeps, stops files, kept jobs' record and Kept running. The job is a file
 * its remove deletes, and each command really runs. Only the connection is
 * stood in for: it hands each order to that computer's own code, and answers
 * an order asked again as it was asked first.
 */

// Integration budget (docs/test-cohorts.md, "Budgets"): 110 cases a test, each
// running its stop and its remove through a real shell.
vi.setConfig({ testTimeout: 60_000 });

/** The closes that keep, typed from docs/leftover-programs.md, never read from the code. */
const KEEPING: TaskClosedReason[] = [
  "landed",
  "merged",
  "released",
  "answered",
  "settled",
  "finished",
];
const REASONS: TaskClosedReason[] = [...KEEPING, "cancelled", "discarded", "failed", "superseded"];

const TASK = "t-backup";
const BETWEEN = "t-between";
const NEXT = "t-next";

type Computer = "mini" | "studio" | "home";
/** Where the next task runs as the first one closes; `none` while it has no computer yet. */
type Place = Computer | "none";

const JOB_ON = ["mini", "home"] as const;
const HOWS = ["carried on", "retried", "carried on, then retried"] as const;
const PLACES: { at: Place; later?: Computer }[] = [
  { at: "mini" },
  { at: "studio" },
  { at: "home" },
  { at: "none" },
  { at: "none", later: "mini" },
  { at: "none", later: "studio" },
  { at: "none", later: "home" },
];

type CloseOrder = Parameters<ReturnType<typeof placedLeftovers>>[1];

type Case = {
  jobOn: (typeof JOB_ON)[number];
  how: (typeof HOWS)[number];
  place: (typeof PLACES)[number];
  reason: TaskClosedReason;
  /** The next task closed before the first one's close was decided. */
  before: boolean;
};

const nameOf = (each: Case) =>
  `job on ${each.jobOn}, ${each.how}, next on ${each.place.at}${each.place.later ? ` then ${each.place.later}` : ""}, ${each.reason}${each.before ? " before" : ""}`;

function world(jobOn: Case["jobOn"]) {
  const dir = scratchDir("infinitary-next-task-keeps-");
  const tasks = new TaskService({ db: freshDatabase() });
  const crewmatesDir = join(dir, "home", "crewmates");
  const computers = {
    mini: new PlacedTasks(join(dir, "mini", "work"), join(dir, "mini", "worktrees")),
    studio: new PlacedTasks(join(dir, "studio", "work"), join(dir, "studio", "worktrees")),
  };
  const answered = new Map<string, Promise<unknown>>();
  const devices = {
    ask: (
      device: "mini" | "studio",
      channel: string,
      args: [{ orderId: string; task: string } & CloseOrder],
    ) => {
      const there = computers[device];
      if (channel === KEPT_JOB_ORDER)
        return keptRoots(there.tasksDir).then((roots) => runKeptJobHere(roots, args));
      const [order] = args;
      const id = `${device}:${order.orderId}`;
      const first =
        answered.get(id) ??
        placedLeftovers(there)(order.task, order).then((leftovers) => ({ ok: true, leftovers }));
      answered.set(id, first);
      return first;
    },
    inReach: () => true,
    takesCurrentWork: () => true,
    version: () => ({ changes: ["kept-job-orders"] }),
  } as unknown as WorkDevices;
  const keptJobs = new KeptJobs(join(dir, "home", "kept", "jobs.json"), () => 1_000);
  const keptRunning = new KeptRunning({
    jobs: keptJobs,
    work: devices,
    computerName: (id) => id,
    homeName: () => "home",
    now: () => 2_000,
  });
  const leftovers = new LeftoverPrograms({
    crewmatesDir,
    keptJobs,
    removeKept: (job, say) => keptRunning.remove(keptJobId(job), { say }),
    tasks,
  });
  /** What a contact does for a folder a computer holds for a task that runs elsewhere. */
  const retired: Promise<unknown>[] = [];
  const ahead = new HandedAhead({
    tasks,
    retire: (device, task) => void retired.push(closes.closeThere(device, task)),
  });
  const closesHere = () =>
    new PlacedCloses({
      tasks,
      devices,
      keptJobs,
      listsStops: () => true,
      decideKept: (task) => leftovers.decideKept(task),
      handedAhead: (device, task) => ahead.handed(device, task),
      crewmatesDir,
      log: () => {},
    });
  let closes = closesHere();
  tasks.onChange((change) => {
    for (const task of change.taskIds) ahead.changed(task);
  });

  const folderOf = (task: string, on: Computer) =>
    on === "home" ? join(crewmatesDir, task) : computers[on].ensure(task).root;
  const job = join(dir, "com.example.nightly-backup.plist");
  const stopRan = join(dir, "stop-ran.log");
  const removeRan = join(dir, "remove-ran.log");
  const runsOf = (log: string) =>
    existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
  writeFileSync(job, "<plist/>\n");
  const command = taskStopsCommand(folderOf(TASK, jobOn), () => 1);
  command.add({ label: "the preview server", command: `echo ran >> '${stopRan}'` });
  const { kept } = command.keep({
    label: "the nightly backup",
    check: `test -f '${job}'`,
    remove: `echo ran >> '${removeRan}'; rm '${job}'`,
  });
  if (!kept) throw new Error("the keep was refused");
  seedTask(tasks, {
    id: TASK,
    title: "Back up the notes folder nightly",
    status: "idle",
    ...(jobOn === "home" ? {} : { deviceId: jobOn }),
  });

  const settled = async () => {
    // A retirement can begin while another is awaited, so each is awaited in turn.
    for (let at = 0; at < retired.length; at += 1) await retired[at];
    await leftovers.decideKept(TASK);
    await leftovers.decideKept(NEXT);
  };
  return {
    tasks,
    /** The task's close as the app runs it: the order to its computer, and the home's own sweep. */
    close: async (id: string, reason: TaskClosedReason) => {
      tasks.close(id, { status: "done", reason, actor: "host" });
      const device = tasks.get(id)?.deviceId;
      if (device) await closes.closeThere(device, id);
      await leftovers.begin(id);
      await settled();
    },
    /** The app starts again, holding only its record, and asks the first task's close again. */
    askedAgain: async () => {
      closes = closesHere();
      const device = tasks.get(TASK)?.deviceId;
      if (device) await closes.closeThere(device, TASK);
      await settled();
    },
    /** The person's own Remove under Kept running. */
    removeListed: async () => {
      for (const each of keptRunning.list().jobs) await keptRunning.remove(each.id);
    },
    /** The next task closes while nothing has decided the first one's yet. */
    recordClosed: (id: string, reason: TaskClosedReason) =>
      tasks.close(id, { status: "done", reason, actor: "host" }),
    settled,
    follow: (how: Case["how"]) => {
      const retry = (from: string) =>
        tasks.turns.recordEscalation({
          from: { id: from, key: tasks.get(from)?.key ?? from },
          to: { id: NEXT, key: tasks.get(NEXT)?.key ?? NEXT },
          attempt: 2,
          tier: "high",
        });
      if (how === "carried on") tasks.graph.link(TASK, NEXT, "replaced-by", "host");
      else if (how === "retried") retry(TASK);
      else {
        seedTask(tasks, { id: BETWEEN, title: "Back up the notes folder", status: "queued" });
        tasks.graph.link(TASK, BETWEEN, "replaced-by", "host");
        retry(BETWEEN);
        tasks.close(BETWEEN, { status: "dropped", reason: "superseded", actor: "host" });
      }
    },
    facts: () => ({
      runs: existsSync(job) && existsSync(kept.folder),
      listed: keptRunning.list().jobs.map((each) => each.computerName),
      decided: keptJobs.list().every((each) => !each.untilClose),
      /** Whether the next task on the job's own computer holds the keep itself. */
      heldByNext: (readStops(folderOf(NEXT, jobOn)).keeps ?? []).length === 1,
      stopRuns: runsOf(stopRan),
      removeRuns: runsOf(removeRan),
    }),
  };
}

async function run(each: Case): Promise<void> {
  const name = nameOf(each);
  const here = world(each.jobOn);
  const { at, later } = each.place;
  seedTask(here.tasks, {
    id: NEXT,
    title: "Back up the notes folder nightly, again",
    status: at === "none" ? "queued" : "idle",
    ...(at === "none" || at === "home" ? {} : { deviceId: at }),
  });
  here.follow(each.how);
  const keeps = KEEPING.includes(each.reason);

  if (each.before) {
    here.recordClosed(NEXT, each.reason);
    await here.close(TASK, "superseded");
  } else {
    await here.close(TASK, "superseded");
    const between = here.facts();
    expect(between.runs, `${name}: runs while the next task is open`).toBe(true);
    const sameComputer = at === each.jobOn;
    // The next task there holds the job as its own; any other finds it under Kept running.
    expect(between.heldByNext, `${name}: held by the next task`).toBe(sameComputer);
    expect(between.listed, `${name}: listed while the next task is open`).toEqual(
      sameComputer ? [] : [each.jobOn],
    );
    expect(between.stopRuns, `${name}: stops at the first close`).toBe(
      sameComputer || at === "none" ? 0 : 1,
    );
    if (later) {
      if (later !== "home") here.tasks.placement.setDevice(NEXT, later);
      here.tasks.starts.dispatch(NEXT, {
        workspace: { repoDir: "", worktreeDir: "", branch: "" },
        accountId: null,
        assignee: "crewmate",
      });
      await here.settled();
      const placed = here.facts();
      expect(placed.runs, `${name}: runs once the next task is placed`).toBe(true);
      expect(placed.listed, `${name}: listed once the next task is placed`).toEqual([each.jobOn]);
      // Stops handed on at the home wait there for the next task's close, wherever it runs.
      expect(placed.stopRuns, `${name}: stops once the next task is placed`).toBe(
        each.jobOn === "mini" && later !== "mini" ? 1 : 0,
      );
    }
    await here.close(NEXT, each.reason);
  }

  const decided = {
    runs: keeps,
    listed: keeps ? [each.jobOn] : [],
    decided: true,
    heldByNext: false,
    stopRuns: 1,
    removeRuns: keeps ? 0 : 1,
  };
  expect(here.facts(), `${name}: after both closes`).toEqual(decided);
  await here.askedAgain();
  expect(here.facts(), `${name}: the first close asked again`).toEqual(decided);
}

describe("a kept job and the stops of a task another carries on", () => {
  for (const jobOn of JOB_ON)
    for (const how of HOWS)
      it(`rules 1 and 2, job on ${jobOn}, ${how}: every place, close reason and order`, async () => {
        const cases = PLACES.flatMap((place) =>
          REASONS.flatMap((reason): Case[] => [
            { jobOn, how, place, reason, before: false },
            // A next task closed first stays where it was then.
            ...(place.later ? [] : [{ jobOn, how, place, reason, before: true }]),
          ]),
        );
        expect(cases).toHaveLength(110);
        // Each case has folders and a record of its own, so ten run side by side.
        for (let at = 0; at < cases.length; at += 10)
          await Promise.all(cases.slice(at, at + 10).map(run));
      });

  it("a task that is not followed by another still has its job removed at a discard", async () => {
    for (const jobOn of JOB_ON) {
      const here = world(jobOn);
      await here.close(TASK, "discarded");
      expect(here.facts(), jobOn).toEqual({
        runs: false,
        listed: [],
        decided: true,
        heldByNext: false,
        stopRuns: 1,
        removeRuns: 1,
      });
    }
  });

  it("a job the person removed after both closes stays gone when the first close is asked again", async () => {
    const here = world("mini");
    seedTask(here.tasks, { id: NEXT, title: "Back up the notes folder", status: "idle" });
    here.follow("carried on");
    await here.close(TASK, "superseded");
    await here.close(NEXT, "finished");
    await here.removeListed();
    await here.askedAgain();
    expect(here.facts()).toMatchObject({ runs: false, listed: [], removeRuns: 1 });
  });
});
