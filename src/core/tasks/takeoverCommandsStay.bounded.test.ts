import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEPT_JOB_ORDER } from "@shared/keptJobs";
import type { LeftoversReport, TaskKeep, TaskStopsFile } from "@shared/leftoverPrograms";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedCloses } from "../placed/placedCloses";
import type { WorkDevices } from "../placed/workDevices";
import { takeOverKept } from "../standby/takeOverKept";
import { KeptJobs, keptJobsText } from "./keptJobs";
import { KeptRunning, keptJobId } from "./keptRunning";
import { LeftoverPrograms } from "./leftoverPrograms";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";

/**
 * The rule (docs/leftover-programs.md, "A takeover"): after a computer takes
 * over from its copy, a stop or kept job the old home registered runs its
 * command only on the old home, and a kept job there is removed only by a
 * close that discards its task.
 *
 * Bounded check: every case of way back (kept or none), the task as the new
 * home knows it (open, merged, discarded, or never recorded, as one the old
 * home started after the copy's last change) and the old home's return
 * (before the task's close here, after it, or never), through the real
 * takeover, close sweep, close order and Kept running. An old home with no
 * way back cannot come back as a computer of the new home, so it only never
 * returns: 4 x 3 + 4 x 1 = 16 cases.
 */

const WAY_BACK = "way-back-of-the-macbook";
const TASK = "t-backup";

type Known = "open" | "merged" | "discarded" | "unrecorded";
type Return = "before" | "after" | "never";

const KNOWN: readonly Known[] = ["open", "merged", "discarded", "unrecorded"];
const RETURNS: readonly Return[] = ["before", "after", "never"];

/** Worked out from the rule, apart from the code: the old home's job may go only when its task's close discards it. */
function mayRemove(known: Known): boolean {
  return known === "discarded";
}

function runCase(wayBack: boolean, known: Known, back: Return) {
  const dir = scratchDir("infinitary-takeover-commands-");
  const ranHere = join(dir, "ran-here");
  mkdirSync(ranHere);
  // Each command marks this computer when it runs here, so a mark is a command run on the wrong computer.
  const mark = (name: string) => `touch '${join(ranHere, name)}'`;
  const files = join(dir, "files");
  const crewmatesDir = join(files, "crewmates");
  const keep: TaskKeep = {
    id: "s2",
    label: "the nightly backup",
    check: mark("keep-check"),
    remove: mark("keep-remove"),
    folder: join(dir, "kept-folder"),
    account: "captain",
    cwd: dir,
    at: 3,
  };
  const { cwd: _cwd, at: _at, ...keptThere } = keep;
  const paths: string[] = [];
  const put = (path: string, text: string) => {
    const at = join(files, ...path.split("/"));
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(at, text);
    paths.push(path);
  };
  // A task the old home started after the copy's last change is nowhere in the copy.
  if (known !== "unrecorded") {
    const stops: TaskStopsFile = {
      next: 3,
      stops: [{ id: "s1", label: "the dev server", command: mark("stop"), at: 2 }],
      keeps: [keep],
    };
    put(`crewmates/${TASK}/stops.json`, JSON.stringify(stops));
    put(
      "kept/jobs.json",
      keptJobsText([
        {
          computer: null,
          account: "captain",
          label: "the old home's own job",
          check: mark("job-check"),
          remove: mark("job-remove"),
          folder: join(dir, "job-folder"),
          task: TASK,
          key: "INF-1",
          at: 1,
        },
      ]),
    );
  }
  mkdirSync(join(crewmatesDir, TASK), { recursive: true });

  const asked: { device: string; channel: string; args: unknown }[] = [];
  let inReach = false;
  // The old home, as its work answers: a close that keeps leaves the task's job running and says so.
  const devices = {
    ask: async (device: string, channel: string, args: unknown[]) => {
      asked.push({ device, channel, args: args[0] });
      if (channel === "inf:session:close") {
        const keeps = (args[0] as { keeps?: string }).keeps === "keep";
        return {
          ok: true,
          leftovers: {
            stops: [{ label: "the dev server", outcome: "ran" }],
            programs: [],
            holders: "checked",
            kept: keeps ? [keptThere] : [],
          } satisfies LeftoversReport,
        };
      }
      if (channel === KEPT_JOB_ORDER) return { outcome: "ran" };
      return { outcome: "ran" };
    },
    inReach: (device: string) => inReach && device === WAY_BACK,
    takesCurrentWork: () => true,
    version: () => ({ changes: ["kept-job-orders"] }),
  } as unknown as WorkDevices;

  return (async () => {
    await takeOverKept(files, paths, {
      computer: wayBack ? WAY_BACK : null,
      name: "MacBook Pro",
    });
    const tasks = new TaskService({ db: freshDatabase() });
    const keptJobs = new KeptJobs(join(files, "kept", "jobs.json"), () => 1_000);
    const keptRunning = new KeptRunning({
      jobs: keptJobs,
      work: devices,
      computerName: () => "MacBook Pro",
      homeName: () => "Mac mini",
      now: () => 2_000,
      stopTimeMs: 5_000,
    });
    const leftovers = new LeftoverPrograms({
      crewmatesDir,
      keptJobs,
      removeKept: (job, say) => keptRunning.remove(keptJobId(job), { say }),
      tasks,
      stopTimeMs: 5_000,
    });
    const closes = new PlacedCloses({
      tasks,
      devices,
      keptJobs,
      listsStops: () => true,
      decideKept: (task) => leftovers.decideKept(task),
      crewmatesDir,
      log: () => {},
    });
    if (known !== "unrecorded")
      seedTask(tasks, { id: TASK, title: "Back up the notes folder nightly", status: "idle" });
    const returns = async () => {
      inReach = true;
      await closes.closeThere(WAY_BACK, TASK);
    };
    const closeHere = async () => {
      if (known === "open" || known === "unrecorded") return;
      tasks.close(
        TASK,
        known === "merged"
          ? { status: "done", reason: "merged", actor: "host" }
          : { status: "dropped", reason: "discarded", actor: "host" },
      );
      await leftovers.begin(TASK);
    };
    if (back === "before") await returns();
    await closeHere();
    if (back === "after") await returns();
    // Kept running's own check runs each listed job's check where it runs.
    for (const job of keptRunning.list().jobs) await keptRunning.check(job.id).catch(() => {});

    const removals = asked.filter(
      (each) =>
        (each.channel === KEPT_JOB_ORDER &&
          (each.args as { action?: string }).action === "remove") ||
        (each.channel === "inf:session:close" &&
          (each.args as { keeps?: string }).keeps !== "keep"),
    );
    return {
      ranHere: readdirSync(ranHere).sort(),
      elsewhere: [...new Set(asked.map((each) => each.device))].filter((d) => d !== WAY_BACK),
      removed: removals.length > 0,
    };
  })();
}

describe("a stop or kept job the old home registered, in every case of a takeover", () => {
  const cases: { wayBack: boolean; known: Known; back: Return }[] = [];
  for (const known of KNOWN) {
    for (const back of RETURNS) cases.push({ wayBack: true, known, back });
    cases.push({ wayBack: false, known, back: "never" });
  }

  it.each(cases)(
    "way back $wayBack, task $known here, old home returns $back: runs only there, and goes only by a discard",
    async ({ wayBack, known, back }) => {
      const result = await runCase(wayBack, known, back);
      expect(result.ranHere).toEqual([]);
      expect(result.elsewhere).toEqual([]);
      if (!mayRemove(known)) expect(result.removed).toBe(false);
    },
    20_000,
  );

  it("covers every case of the bound", () => {
    expect(cases).toHaveLength(16);
  });
});
