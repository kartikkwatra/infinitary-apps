import { join } from "node:path";
import type { LeftoversReport, TaskKeep } from "@shared/leftoverPrograms";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { TaskClosedReason } from "../storage/taskRecordTypes";
import { KeptJobs } from "../tasks/keptJobs";
import { KeptRunning, keptJobId } from "../tasks/keptRunning";
import { LeftoverPrograms } from "../tasks/leftoverPrograms";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { PlacedCloses } from "./placedCloses";
import type { WorkDevices } from "./workDevices";

/**
 * INF-15290 (from INF-15289's assessment): "when a started task moves off a
 * computer that runs work, a job the captain asked to keep running stays
 * running and stays listed under Kept running". The rules, as
 * docs/leftover-programs.md ("A job the captain asked to keep") words them:
 *
 * 1. A close order for a task that is still open keeps its jobs running on
 *    that computer and lists them until its own close; for a closed task it
 *    keeps them only after a merge, landing, release, answer, the captain's
 *    word or finish; a task the home holds no record of keeps them too,
 *    listed under that computer for good.
 * 2. A job a task left running on a computer it moved off is decided by that
 *    task's own close as the jobs it holds then: kept by those same closes,
 *    handed to the open task that carries its work on, whose own close then
 *    decides it, and removed on that computer by any other close.
 *
 * A bounded check: every task status and close reason the record holds, with
 * no successor, an open one and a closed one, on the real `PlacedCloses`,
 * `LeftoverPrograms`, `KeptRunning` and `KeptJobs` over a real task record.
 * Rule 2 also holds whatever order the events come in, which review INF-16058
 * found it did not: a task that closes while that computer answers the close
 * order, another computer's answer while the close removes the jobs it read,
 * a job the captain removed while the close removes the others, and a quit
 * before the close decided them.
 * The computer's side is its answer: what its close sweep does with the
 * order's `keeps` (the two-computer world in placedMoveKeeps.test.ts runs it).
 */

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
const CLOSED = ["done", "dropped"] as const;
const COMPUTER = "mini";
/** A second computer that runs work, which the task moved to and then off. */
const STUDIO = "studio";
const TASK = "t-backup";
const NEXT = "t-next";

/** The keep a crewmate recorded there, as `infinitary-stops-axi keep` saves it. */
const KEEP: Omit<TaskKeep, "cwd" | "at"> = {
  id: "s2",
  label: "the nightly backup",
  check: "launchctl print gui/501/com.example.nightly-backup",
  remove: "launchctl bootout gui/501/com.example.nightly-backup",
  folder: "/Users/builder/Library/Application Support/infinitary/work/kept/t-backup-s2",
  account: "builder",
};

/** The keep the crewmate recorded on the second computer after the task moved there. */
const STUDIO_KEEP: typeof KEEP = {
  id: "s1",
  label: "the photo sync",
  check: "launchctl print gui/501/com.example.photo-sync",
  remove: "launchctl bootout gui/501/com.example.photo-sync",
  folder: "/Users/builder/Library/Application Support/infinitary/work/kept/t-backup-s1",
  account: "builder",
};

/** What that computer's close sweep answers for the order's `keeps`. */
function sweptThere(keeps: unknown, keep: typeof KEEP): LeftoversReport {
  return keeps === "keep"
    ? { stops: [], programs: [], holders: "checked", kept: [keep] }
    : {
        stops: [],
        programs: [],
        holders: "checked",
        removed: [{ label: keep.label, outcome: "ran" }],
      };
}

/**
 * What happens on that computer while it answers: `closing` runs before its
 * close order's answer goes back, `removing` before a kept job's remove's.
 */
type There = {
  closing?: (device: string) => Promise<void> | void;
  /** That computer's answer to a close, in place of its sweep of the kept job. */
  answers?: () => LeftoversReport | undefined;
  removing?: (order: Record<string, unknown>) => Promise<void> | void;
};

function world(there: There = {}) {
  const tasks = new TaskService({ db: freshDatabase() });
  const dir = scratchDir("infinitary-closes-keeps-");
  const file = join(dir, "kept", "jobs.json");
  const keptJobs = new KeptJobs(file, () => 1_000);
  const orders: { channel: string; order: Record<string, unknown> }[] = [];
  const devices = {
    ask: async (device: string, channel: string, args: unknown) => {
      const [order] = args as [Record<string, unknown>];
      orders.push({ channel, order });
      // A computer that runs work answers the close with its sweep, and a kept job's remove as run.
      if (channel === "inf:session:close") {
        await there.closing?.(device);
        return {
          ok: true,
          leftovers:
            there.answers?.() ?? sweptThere(order.keeps, device === STUDIO ? STUDIO_KEEP : KEEP),
        };
      }
      await there.removing?.(order);
      return { outcome: "ran" };
    },
    inReach: () => true,
    takesCurrentWork: () => true,
    version: () => ({ changes: ["kept-job-orders"] }),
  } as unknown as WorkDevices;
  const told: string[] = [];
  const crewmatesDir = join(dir, "crewmates");
  const { keptRunning, leftovers } = home(tasks, keptJobs, devices, crewmatesDir);
  const closes = new PlacedCloses({
    tasks,
    devices,
    keptJobs,
    listsStops: () => true,
    leftComputer: (task) => told.push(task),
    decideKept: (task) => leftovers.decideKept(task),
    log: () => {},
  });
  const removes = () =>
    orders.filter((entry) => entry.channel === "inf:computer:kept-job").map((entry) => entry.order);
  /** The home started again over the same record, as after a quit. */
  const restarted = () => home(tasks, new KeptJobs(file, () => 1_000), devices, crewmatesDir);
  return { tasks, keptJobs, orders, told, closes, keptRunning, leftovers, removes, restarted };
}

/** The home's side of a close: Kept running and the close sweep that removes a job through it. */
function home(tasks: TaskService, keptJobs: KeptJobs, devices: WorkDevices, crewmatesDir: string) {
  const keptRunning = new KeptRunning({
    jobs: keptJobs,
    work: devices,
    computerName: () => "Mac mini",
    homeName: () => "MacBook Pro",
    now: () => 2_000,
  });
  const leftovers = new LeftoverPrograms({
    crewmatesDir,
    keptJobs,
    removeKept: (job, say) => keptRunning.remove(keptJobId(job), { say }),
    tasks,
  });
  return { keptJobs, keptRunning, leftovers };
}

/** A started task placed on that computer, in the state `status` names. */
function started(tasks: TaskService, id: string, status: "open" | "active") {
  return seedTask(tasks, {
    id,
    title: "Back up the notes folder nightly",
    deviceId: COMPUTER,
    status: status === "open" ? "queued" : "idle",
  });
}

/** A started task moved off that computer: its close there kept the job running, listed until its own close. */
async function leftWhileOpen() {
  const here = world();
  started(here.tasks, TASK, "active");
  await here.closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);
  expect(here.keptJobs.untilClose(TASK)).toHaveLength(1);
  return here;
}

describe("the jobs the captain asked to keep, at a close on a computer that runs work", () => {
  it("rule 1: a close order keeps them for an open task and for a keeping close, for every status and reason", async () => {
    const cases: {
      name: string;
      seed: (tasks: TaskService) => void;
      keeps: boolean;
      open: boolean;
    }[] = [
      { name: "record gone", seed: () => {}, keeps: true, open: false },
      {
        name: "open",
        seed: (tasks) => started(tasks, TASK, "open"),
        keeps: true,
        open: true,
      },
      {
        name: "active",
        seed: (tasks) => started(tasks, TASK, "active"),
        keeps: true,
        open: true,
      },
      ...CLOSED.flatMap((status) =>
        REASONS.map((reason) => ({
          name: `${status} ${reason}`,
          seed: (tasks: TaskService) => {
            started(tasks, TASK, "active");
            tasks.close(TASK, { status, reason, actor: "host" });
          },
          keeps: KEEPING.includes(reason),
          open: false,
        })),
      ),
    ];
    expect(cases).toHaveLength(23);
    for (const scenario of cases) {
      const { tasks, keptJobs, orders, told, closes } = world();
      scenario.seed(tasks);
      await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);
      const [close] = orders;
      expect(close?.order.keeps, scenario.name).toBe(scenario.keeps ? "keep" : undefined);
      expect(keptJobs.list(), scenario.name).toEqual(
        scenario.keeps
          ? [
              {
                computer: COMPUTER,
                account: KEEP.account,
                label: KEEP.label,
                check: KEEP.check,
                remove: KEEP.remove,
                folder: KEEP.folder,
                task: TASK,
                key: tasks.get(TASK)?.key ?? TASK,
                at: 1_000,
                ...(scenario.open ? { untilClose: true } : {}),
              },
            ]
          : [],
      );
      // The crewmate of a task that goes on elsewhere hears what the close did there.
      expect(told, scenario.name).toEqual(scenario.open ? [TASK] : []);
    }
  });

  // Review INF-24000: an answer is taken once, so what must still be taken is told apart from it.
  it("rule 1: a job set up again after another move is listed, though its close answers the same report", async () => {
    const { closes, keptJobs } = await leftWhileOpen();
    keptJobs.forget(COMPUTER, KEEP.folder);
    await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);
    expect(keptJobs.list()).toEqual([]);
    await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:2`);
    expect(keptJobs.list()).toMatchObject([{ folder: KEEP.folder, untilClose: true }]);
  });

  it("rule 1: a job kept there after that computer forgot the task is listed, though the close names the same order", async () => {
    // What a retry with no computer yet was handed there ran, and its folder went with its orders.
    let answer: LeftoversReport | undefined = {
      stops: [{ label: "the dev server", outcome: "ran" }],
      programs: [],
      holders: "checked",
    };
    const { tasks, closes, keptJobs } = world({ answers: () => answer });
    started(tasks, TASK, "active");
    await closes.closeThere(COMPUTER, TASK);
    expect(keptJobs.list()).toEqual([]);
    // It is placed there after all, sets the job up and finishes.
    answer = undefined;
    tasks.close(TASK, { status: "done", reason: "finished", actor: "host" });
    await closes.closeThere(COMPUTER, TASK);
    expect(keptJobs.list()).toMatchObject([{ folder: KEEP.folder, task: TASK }]);
  });

  it("rule 1: a job whose record could not be saved is listed once the close is asked again", async () => {
    const { tasks, closes, keptJobs } = world();
    started(tasks, TASK, "active");
    vi.spyOn(keptJobs, "record").mockImplementationOnce(() => {
      throw new Error("ENOSPC: no space left on device");
    });
    await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);
    expect(keptJobs.list()).toEqual([]);
    await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);
    expect(keptJobs.list()).toMatchObject([{ folder: KEEP.folder, untilClose: true }]);
  });

  it("rule 2: the task's own close decides a job it left running, for every status, reason and successor", async () => {
    const successors = ["none", "open", "closed"] as const;
    let ran = 0;
    for (const status of CLOSED)
      for (const reason of REASONS)
        for (const successor of successors) {
          const name = `${status} ${reason}, successor ${successor}`;
          const { tasks, keptJobs, leftovers, removes } = await leftWhileOpen();
          if (successor !== "none") {
            seedTask(tasks, {
              id: NEXT,
              title: "Back up the notes folder nightly, again",
              status: "idle",
            });
            if (successor === "closed")
              tasks.close(NEXT, { status: "dropped", reason: "cancelled", actor: "host" });
            tasks.graph.link(TASK, NEXT, "replaced-by", "host");
          }
          tasks.close(TASK, { status, reason, actor: "host" });
          await leftovers.begin(TASK);

          const handed = reason === "superseded" && successor === "open";
          const kept = KEEPING.includes(reason);
          const [job] = keptJobs.list();
          if (handed) {
            expect(keptJobs.list(), name).toHaveLength(1);
            expect(job, name).toMatchObject({
              folder: KEEP.folder,
              task: NEXT,
              key: tasks.get(NEXT)?.key,
              untilClose: true,
            });
            expect(removes(), name).toEqual([]);
          } else if (kept) {
            expect(keptJobs.list(), name).toHaveLength(1);
            expect(job, name).toMatchObject({ folder: KEEP.folder, task: TASK });
            expect(job?.untilClose, name).toBeUndefined();
            expect(removes(), name).toEqual([]);
          } else {
            expect(keptJobs.list(), name).toEqual([]);
            expect(removes(), name).toEqual([
              { action: "remove", label: KEEP.label, command: KEEP.remove, folder: KEEP.folder },
            ]);
            expect(
              tasks.timeline(TASK).map((event) => event.text),
              name,
            ).toContain('Removed the kept job "the nightly backup" on Mac mini.');
          }
          ran += 1;
        }
    expect(ran).toBe(60);
  });

  it("rule 2, handed on: the open successor's own close decides it, for every status and reason", async () => {
    let ran = 0;
    for (const status of CLOSED)
      for (const reason of REASONS) {
        const name = `successor ${status} ${reason}`;
        const { tasks, keptJobs, leftovers, removes } = await leftWhileOpen();
        seedTask(tasks, {
          id: NEXT,
          title: "Back up the notes folder nightly, again",
          status: "idle",
        });
        tasks.graph.link(TASK, NEXT, "replaced-by", "host");
        tasks.close(TASK, { status: "done", reason: "superseded", actor: "host" });
        await leftovers.begin(TASK);
        tasks.close(NEXT, { status, reason, actor: "host" });
        await leftovers.begin(NEXT);

        const kept = KEEPING.includes(reason);
        const [job] = keptJobs.list();
        if (kept) {
          expect(keptJobs.list(), name).toHaveLength(1);
          expect(job, name).toMatchObject({ folder: KEEP.folder, task: NEXT });
          expect(job?.untilClose, name).toBeUndefined();
          expect(removes(), name).toEqual([]);
        } else {
          expect(keptJobs.list(), name).toEqual([]);
          expect(removes(), name).toHaveLength(1);
        }
        ran += 1;
      }
    expect(ran).toBe(20);
  });
  it("rule 2, closed while that computer answered: the close the task has then decides the job, for every status and reason", async () => {
    let ran = 0;
    for (const status of CLOSED)
      for (const reason of REASONS) {
        const name = `${status} ${reason}`;
        let closing = async () => {};
        const { tasks, keptJobs, closes, leftovers, removes } = world({
          closing: () => closing(),
        });
        started(tasks, TASK, "active");
        // The task closes while that computer runs its stops, and the home's
        // close sweep runs before the answer comes back.
        closing = async () => {
          tasks.close(TASK, { status, reason, actor: "host" });
          await leftovers.begin(TASK);
        };
        await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);

        if (KEEPING.includes(reason)) {
          await expect
            .poll(() => keptJobs.list(), { message: name })
            .toEqual([
              {
                computer: COMPUTER,
                account: KEEP.account,
                label: KEEP.label,
                check: KEEP.check,
                remove: KEEP.remove,
                folder: KEEP.folder,
                task: TASK,
                key: tasks.get(TASK)?.key,
                at: 1_000,
              },
            ]);
          expect(removes(), name).toEqual([]);
        } else {
          await expect.poll(() => keptJobs.list(), { message: name }).toEqual([]);
          expect(removes(), name).toEqual([
            { action: "remove", label: KEEP.label, command: KEEP.remove, folder: KEEP.folder },
          ]);
        }
        ran += 1;
      }
    expect(ran).toBe(20);
  });

  it("rule 2, another computer answered while the close decided the jobs it read: that job is decided too, for every status and reason", async () => {
    let ran = 0;
    for (const status of CLOSED)
      for (const reason of REASONS) {
        const name = `${status} ${reason}`;
        let answer = () => {};
        const answered = new Promise<void>((resolve) => {
          answer = resolve;
        });
        let studio: Promise<unknown> = Promise.resolve();
        const { tasks, keptJobs, closes, leftovers, removes } = world({
          closing: (device) => (device === STUDIO ? answered : undefined),
          // That computer's answer comes back while the close removes the job on the first.
          removing: async (order) => {
            if (order.label !== KEEP.label) return;
            answer();
            await studio;
          },
        });
        started(tasks, TASK, "active");
        await closes.closeThere(COMPUTER, TASK, `move-close:${TASK}:1`);
        // The task moved off the second computer too, and is closed before that computer answers.
        studio = closes.closeThere(STUDIO, TASK, `move-close:${TASK}:2`);
        tasks.close(TASK, { status, reason, actor: "host" });
        await leftovers.begin(TASK);
        answer();
        await studio;

        const listed = (keep: typeof KEEP, computer: string) => ({
          computer,
          account: keep.account,
          label: keep.label,
          check: keep.check,
          remove: keep.remove,
          folder: keep.folder,
          task: TASK,
          key: tasks.get(TASK)?.key,
          at: 1_000,
        });
        if (KEEPING.includes(reason)) {
          await expect
            .poll(() => keptJobs.list(), { message: name })
            .toEqual([listed(KEEP, COMPUTER), listed(STUDIO_KEEP, STUDIO)]);
          expect(removes(), name).toEqual([]);
        } else {
          await expect.poll(() => keptJobs.list(), { message: name }).toEqual([]);
          expect(removes(), name).toEqual([
            { action: "remove", label: KEEP.label, command: KEEP.remove, folder: KEEP.folder },
            {
              action: "remove",
              label: STUDIO_KEEP.label,
              command: STUDIO_KEEP.remove,
              folder: STUDIO_KEEP.folder,
            },
          ]);
        }
        ran += 1;
      }
    expect(ran).toBe(20);
  });

  it("rule 2, a job the captain removed meanwhile: the close still removes the task's other jobs", async () => {
    const jobs = ["the nightly backup", "the photo sync", "the log rotation"].map(
      (label, index) => ({
        ...KEEP,
        id: `s${index + 2}`,
        label,
        folder: `/Users/builder/Library/Application Support/infinitary/work/kept/t-backup-s${index + 2}`,
      }),
    );
    const [first, second, third] = jobs;
    if (!first || !second || !third) throw new Error("three jobs");
    let removing = async (_order: Record<string, unknown>) => {};
    const { tasks, keptJobs, keptRunning, leftovers, removes } = world({
      removing: (order) => removing(order),
    });
    started(tasks, TASK, "active");
    keptJobs.record(jobs, {
      computer: COMPUTER,
      task: TASK,
      key: tasks.get(TASK)?.key ?? TASK,
      untilClose: true,
    });
    // While the first job's remove runs there, the captain removes the second from Kept running.
    removing = async (order) => {
      if (order.label !== first.label) return;
      const id = keptRunning.list().jobs.find((job) => job.label === second.label)?.id;
      if (id) await keptRunning.remove(id);
    };
    tasks.close(TASK, { status: "dropped", reason: "discarded", actor: "host" });
    await leftovers.begin(TASK);

    expect(keptJobs.list()).toEqual([]);
    expect(removes().map((order) => order.label)).toEqual([first.label, second.label, third.label]);
    expect(
      tasks
        .timeline(TASK)
        .filter((event) => event.text.includes("kept job"))
        .map((event) => event.text),
    ).toEqual([
      'Removed the kept job "the nightly backup" on Mac mini.',
      'Removed the kept job "the log rotation" on Mac mini.',
    ]);
  });

  it("rule 2, after a quit: the next start decides the jobs a closed task left undecided, for every status and reason", async () => {
    let ran = 0;
    for (const status of CLOSED)
      for (const reason of REASONS) {
        const name = `${status} ${reason}`;
        const { tasks, removes, restarted } = await leftWhileOpen();
        // The task closed, and the app quit before its close sweep decided the job.
        tasks.close(TASK, { status, reason, actor: "host" });
        const after = restarted();
        await after.leftovers.decideLeftKept();

        if (KEEPING.includes(reason)) {
          expect(after.keptJobs.list(), name).toEqual([
            {
              computer: COMPUTER,
              account: KEEP.account,
              label: KEEP.label,
              check: KEEP.check,
              remove: KEEP.remove,
              folder: KEEP.folder,
              task: TASK,
              key: tasks.get(TASK)?.key,
              at: 1_000,
            },
          ]);
          expect(removes(), name).toEqual([]);
        } else {
          expect(after.keptJobs.list(), name).toEqual([]);
          expect(removes(), name).toEqual([
            { action: "remove", label: KEEP.label, command: KEEP.remove, folder: KEEP.folder },
          ]);
        }
        ran += 1;
      }
    expect(ran).toBe(20);
  });
});
