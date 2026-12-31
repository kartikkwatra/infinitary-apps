import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type LeftoversReport, leftoversOf, type TaskKeep } from "@shared/leftoverPrograms";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedCloses } from "../placed/placedCloses";
import type { WorkDevices } from "../placed/workDevices";
import { KeptJobs } from "./keptJobs";
import { KeptRunning, keptJobId } from "./keptRunning";
import { LeftoverPrograms } from "./leftoverPrograms";
import { seedTask } from "./seedTask";
import { readStopsLeftWith, type StopsLeftWith, writeStopsLeftWith } from "./stopsLeftWith";
import { TaskService } from "./taskService";

/**
 * After a takeover, the stops and keeps a task registered on the old home
 * run there only (docs/leftover-programs.md, "A takeover"): the task's close
 * on the home that took over names each stop as not run, decides each keep
 * as a job on the old home, listed under its way back, and an old home that
 * returns and closes the task there itself takes them off the task's folder.
 */

const WAY_BACK = "way-back-of-the-macbook";
const TASK = "t-backup";

const KEEP: Omit<TaskKeep, "cwd" | "at"> = {
  id: "s2",
  label: "the nightly backup",
  check: "launchctl print gui/501/com.example.nightly-backup",
  remove: "launchctl bootout gui/501/com.example.nightly-backup",
  folder: "/Users/captain/Library/Application Support/Infinitary/kept/t-backup-s2",
  account: "captain",
};

function world(oldHome: { inReach: boolean }) {
  const tasks = new TaskService({ db: freshDatabase() });
  const dir = scratchDir("infinitary-stops-left-with-");
  const crewmatesDir = join(dir, "crewmates");
  const keptJobs = new KeptJobs(join(dir, "kept", "jobs.json"), () => 1_000);
  const orders: string[] = [];
  const closeAsks: unknown[] = [];
  const unrecorded: { deviceId: string; task: string; report: LeftoversReport }[] = [];
  const devices = {
    ask: async (_device: string, channel: string, args: unknown[]) => {
      orders.push(channel);
      if (channel === "inf:session:close") closeAsks.push(args[0]);
      if (channel === "inf:session:close")
        return {
          ok: true,
          leftovers: {
            stops: [{ label: "the dev server", outcome: "ran" }],
            programs: [],
            holders: "checked",
            kept: [KEEP],
          } satisfies LeftoversReport,
        };
      return { outcome: "ran" };
    },
    inReach: () => oldHome.inReach,
    takesCurrentWork: () => true,
    version: () => ({ changes: ["kept-job-orders"] }),
  } as unknown as WorkDevices;
  const keptRunning = new KeptRunning({
    jobs: keptJobs,
    work: devices,
    computerName: (id) => (id === WAY_BACK ? "MacBook Pro" : undefined),
    homeName: () => "Mac mini",
    now: () => 2_000,
  });
  const leftovers = new LeftoverPrograms({
    crewmatesDir,
    keptJobs,
    removeKept: (job, say) => keptRunning.remove(keptJobId(job), { say }),
    tasks,
  });
  const closes = new PlacedCloses({
    tasks,
    devices,
    keptJobs,
    listsStops: () => true,
    decideKept: (task) => leftovers.decideKept(task),
    crewmatesDir,
    unrecorded: (deviceId, task, report) => unrecorded.push({ deviceId, task, report }),
    log: () => {},
  });
  seedTask(tasks, { id: TASK, title: "Back up the notes folder nightly", status: "idle" });
  const folder = join(crewmatesDir, TASK);
  mkdirSync(folder, { recursive: true });
  const leftWith = (computer: string | null): StopsLeftWith => ({
    computer,
    name: "MacBook Pro",
    stops: ["the dev server"],
    keeps: [KEEP],
  });
  // The newest, since a close there notes its own leftovers line before the task's close here.
  const closeLine = () => {
    const event = tasks.timeline(TASK).findLast((each) => leftoversOf(each.data));
    return event && { text: event.text, report: leftoversOf(event.data) };
  };
  return {
    tasks,
    keptJobs,
    keptRunning,
    leftovers,
    closes,
    folder,
    leftWith,
    closeLine,
    orders,
    closeAsks,
    unrecorded,
  };
}

describe("what a task registered on a home taken over from", () => {
  it("never runs here: a keeping close names the stop as not run and lists the job under the old home", async () => {
    const here = world({ inReach: false });
    await writeStopsLeftWith(here.folder, [here.leftWith(WAY_BACK)]);
    here.tasks.close(TASK, { status: "done", reason: "merged", actor: "host" });
    await here.leftovers.begin(TASK);

    expect(here.closeLine()?.text).toBe(
      'Leftovers at close: stop "the dev server" did not run: it was registered on MacBook Pro before your first mate took over from it, and runs there if MacBook Pro comes back; job "the nightly backup" stays on MacBook Pro, which your first mate took over from.',
    );
    expect(here.closeLine()?.report?.leftWith).toEqual([
      { name: "MacBook Pro", stops: ["the dev server"], keeps: ["the nightly backup"] },
    ]);
    expect(here.keptRunning.list().jobs).toMatchObject([
      { label: "the nightly backup", computer: WAY_BACK, computerName: "MacBook Pro" },
    ]);
    expect(here.keptJobs.untilClose(TASK)).toEqual([]);
    expect(await readStopsLeftWith(here.folder)).toEqual([]);
    expect(here.orders).toEqual([]);
  });

  it("a discard tries the job's remove there, and keeps it listed out of reach until the captain forgets it", async () => {
    const here = world({ inReach: false });
    await writeStopsLeftWith(here.folder, [here.leftWith(WAY_BACK)]);
    here.tasks.close(TASK, { status: "dropped", reason: "discarded", actor: "host" });
    await here.leftovers.begin(TASK);

    const [job] = here.keptRunning.list().jobs;
    expect(job).toMatchObject({ computer: WAY_BACK, removeFailed: { outcome: "unreachable" } });
    expect(here.orders).toEqual([]);
    if (!job) throw new Error("the job is not listed");
    here.keptRunning.forget(job.id);
    expect(here.keptRunning.list().jobs).toEqual([]);
  });

  it("an old home that returns and closes the task there takes its stops off the task's folder here", async () => {
    const here = world({ inReach: true });
    const other = { ...here.leftWith("an-older-home"), name: "Mac Studio" };
    await writeStopsLeftWith(here.folder, [other, here.leftWith(WAY_BACK)]);
    await here.closes.closeThere(WAY_BACK, TASK);
    expect(await readStopsLeftWith(here.folder)).toEqual([other]);
    // Its job keeps running there, listed under it until the task's close.
    expect(here.keptJobs.untilClose(TASK)).toMatchObject([{ computer: WAY_BACK }]);

    here.tasks.close(TASK, { status: "done", reason: "merged", actor: "host" });
    await here.leftovers.begin(TASK);
    expect(here.closeLine()?.report?.leftWith).toEqual([
      { name: "Mac Studio", stops: ["the dev server"], keeps: ["the nightly backup"] },
    ]);
    expect(here.keptRunning.list().jobs.map((each) => each.computer)).toEqual([
      WAY_BACK,
      "an-older-home",
    ]);
  });

  it("an old home that returns with a task this home never recorded keeps its jobs running, listed there for good", async () => {
    const here = world({ inReach: true });
    await here.closes.closeThere(WAY_BACK, "t-started-after-the-copy");

    expect(here.closeAsks).toEqual([
      {
        orderId: "close:t-started-after-the-copy",
        task: "t-started-after-the-copy",
        keeps: "keep",
      },
    ]);
    expect(here.keptRunning.list().jobs).toMatchObject([
      { label: "the nightly backup", computer: WAY_BACK, computerName: "MacBook Pro" },
    ]);
    expect(here.keptJobs.untilClose("t-started-after-the-copy")).toEqual([]);
    expect(here.unrecorded).toMatchObject([
      {
        deviceId: WAY_BACK,
        task: "t-started-after-the-copy",
        report: {
          stops: [{ label: "the dev server", outcome: "ran" }],
          kept: [{ label: "the nightly backup" }],
        },
      },
    ]);
  });

  it("takes the answer for a task this home never recorded once, though its close is asked again at every contact", async () => {
    const here = world({ inReach: true });
    await here.closes.closeThere(WAY_BACK, "t-started-after-the-copy");
    const [job] = here.keptRunning.list().jobs;
    if (!job) throw new Error("the job is not listed");
    here.keptRunning.forget(job.id);

    // Its folder there stays, so the leftover rule asks the same close again.
    await here.closes.closeThere(WAY_BACK, "t-started-after-the-copy");
    await here.closes.closeThere(WAY_BACK, "t-started-after-the-copy");
    expect(here.closeAsks).toHaveLength(3);
    expect(here.keptRunning.list().jobs).toEqual([]);
    expect(here.unrecorded).toHaveLength(1);
  });

  it("an old home that kept no way back has its keeps named but listed nowhere", async () => {
    const here = world({ inReach: false });
    await writeStopsLeftWith(here.folder, [here.leftWith(null)]);
    here.tasks.close(TASK, { status: "done", reason: "merged", actor: "host" });
    await here.leftovers.begin(TASK);

    expect(here.closeLine()?.report?.leftWith).toEqual([
      { name: "MacBook Pro", stops: ["the dev server"], keeps: ["the nightly backup"] },
    ]);
    expect(here.keptJobs.list()).toEqual([]);
  });
});
