import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostEnv } from "../hostEnv";
import { crewJobName, type SavedCrewTask, WindowsJobs } from "./windowsProcesses";

// Each case starts one or two Node programs that allocate a few hundred megabytes.
vi.setConfig({ testTimeout: 30_000 });

/**
 * #480 (INF-11789's plan, part 3): a task program that fills a Windows PC's
 * commit limit broke the app's window, so every task program's job nests in
 * one crew job whose memory limit refuses the task programs' allocations
 * before the app's. Fixture: real Node programs this test starts and leads as
 * the app leads a crewmate's shell, real jobs and Windows' own refusal on the
 * crew job's port. Failure: a job that does not nest, a limit set at the wrong
 * offset or not at all, a refusal the port does not name, or a limit that
 * also holds the app, fails here. Windows only.
 */
const windows = process.platform === "win32";
const MIB = 1024 * 1024;
const WINDOWS_PROCESSES = pathToFileURL(resolve(__dirname, "windowsProcesses.ts")).href;

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

/**
 * A Node program that waits for one line, then holds `mib` more megabytes in
 * 16 MiB pieces and prints how many it held and whether it was refused, and
 * runs until its input ends.
 */
function holder(mib: number): {
  child: ChildProcess;
  hold: () => Promise<{ heldMib: number; refused: boolean }>;
} {
  const source = `
    const held = [];
    let refused = false;
    process.stdin.once("data", () => {
      try {
        while (held.length * 16 < ${mib}) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
      } catch {
        refused = true;
      }
      console.log(JSON.stringify({ heldMib: held.length * 16, refused }));
    });
    process.stdin.resume();
  `;
  const child = spawn(process.execPath, ["-e", source], {
    env: hostEnv(),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  children.push(child);
  const answer = new Promise<{ heldMib: number; refused: boolean }>((resolve, reject) => {
    let text = "";
    child.stdout?.on("data", (chunk) => {
      text += chunk.toString();
      const end = text.indexOf("\n");
      if (end >= 0) resolve(JSON.parse(text.slice(0, end)));
    });
    child.once("exit", (code) => reject(new Error(`exited ${code} before it answered`)));
  });
  return {
    child,
    hold: () => {
      child.stdin?.write("go\n");
      return answer;
    },
  };
}

/**
 * A Node program standing for a crewmate's shell: told `start`, it holds
 * `ownMib` megabytes itself and starts a second program, a heavy run's, whose
 * number it prints; told `hold`, that program holds up to `runMib` more, and
 * the shell prints its answer once that program has ended.
 */
function runner({ ownMib, runMib }: { ownMib: number; runMib: number }): {
  child: ChildProcess;
  say: (word: "start" | "hold") => Promise<string>;
} {
  const run = `
    process.stdin.once("data", () => {
      const held = [];
      let refused = false;
      try {
        while (held.length * 16 < ${runMib}) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
      } catch {
        refused = true;
      }
      process.stdout.write(JSON.stringify({ heldMib: held.length * 16, refused }), () => process.exit(1));
    });
  `;
  const source = `
    const { spawn } = require("node:child_process");
    let own, program;
    process.stdin.on("data", (chunk) => {
      if (chunk.toString().trim() === "hold") return program.stdin.write("go\\n");
      own = Buffer.alloc(${ownMib} * 1024 * 1024, 1);
      program = spawn(process.execPath, ["-e", ${JSON.stringify(run)}], {
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
      });
      let text = "";
      program.stdout.on("data", (part) => (text += part));
      program.once("close", () => console.log(text));
      console.log(program.pid);
    });
    process.stdin.once("end", () => program?.kill());
  `;
  const child = spawn(process.execPath, ["-e", source], {
    env: hostEnv(),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  children.push(child);
  return {
    child,
    say: async (word) => {
      const answer = once(child.stdout as NodeJS.ReadableStream, "data");
      child.stdin?.write(`${word}\n`);
      return String((await answer)[0]).trim();
    },
  };
}

describe.skipIf(!windows)("task programs under the crew job's memory limit", () => {
  it("refuses a task program past the limit, names its task, and leaves the app's own allocations alone", async () => {
    const jobs = new WindowsJobs();
    expect(jobs.openCrew(256 * MIB)).toBe(true);
    const program = holder(512);
    const pid = program.child.pid as number;
    expect(jobs.lead(pid, undefined, { owner: "task-a", label: "node hold 512" })).toBeTruthy();

    const answer = await program.hold();

    expect(answer.refused).toBe(true);
    expect(answer.heldMib).toBeLessThan(256);
    const refusal = jobs.crewRefusals().find((each) => each.pid === pid);
    expect(refusal?.task).toEqual({ owner: "task-a", label: "node hold 512" });
    // #3556: the refusal gives what the program had committed, more than the buffers it kept
    // and at most the limit that refused it and the 16 MiB piece it was refused.
    expect(refusal?.peakBytes).toBeGreaterThan(answer.heldMib * MIB);
    expect(refusal?.peakBytes).toBeLessThanOrEqual((256 + 17) * MIB);
    // The app's own process is outside the crew job: the same 512 MiB is not refused.
    const own = Buffer.alloc(512 * MIB, 1);
    expect(own.length).toBe(512 * MIB);
  });

  it("holds every task program to the limit together, refusing the one that crosses it", async () => {
    const jobs = new WindowsJobs();
    expect(jobs.openCrew(256 * MIB)).toBe(true);
    const first = holder(160);
    const second = holder(160);
    expect(
      jobs.lead(first.child.pid as number, undefined, { owner: "task-a", label: "first" }),
    ).toBeTruthy();
    expect(
      jobs.lead(second.child.pid as number, undefined, { owner: "task-b", label: "second" }),
    ).toBeTruthy();

    expect(await first.hold()).toEqual({ heldMib: 160, refused: false });
    const crossing = await second.hold();

    expect(crossing.refused).toBe(true);
    const refused = jobs.crewRefusals();
    expect(refused.length).toBeGreaterThan(0);
    expect(new Set(refused.map(({ task }) => task.owner))).toEqual(new Set(["task-b"]));
    // Each refusal is read once.
    expect(jobs.crewRefusals()).toEqual([]);
  });

  // #3556: a heavy run is a job inside its shell's, and its refusal must give what the run itself
  // had committed, not its shell's other programs, still once every program of the run has ended.
  it("gives what a heavy run had committed, apart from its shell's other programs and after it ended", async () => {
    const jobs = new WindowsJobs();
    expect(jobs.openCrew(512 * MIB)).toBe(true);
    const shell = runner({ ownMib: 96, runMib: 1024 });
    expect(
      jobs.lead(shell.child.pid as number, undefined, { owner: "task-a", label: "shell" }),
    ).toBeTruthy();
    const run = Number(await shell.say("start"));
    expect(jobs.lead(run)).toBeTruthy();
    // The line reads the jobs while the run is alive; the crew's watch reads the port only
    // after the run was refused and ended.
    jobs.members();

    const { heldMib, refused } = JSON.parse(await shell.say("hold"));
    expect(refused).toBe(true);
    await expect.poll(() => jobs.members()?.has(run)).toBe(false);

    const refusal = jobs.crewRefusals().find((each) => each.pid === run);
    expect(refusal?.task).toEqual({ owner: "task-a", label: "shell" });
    expect(refusal?.peakBytes).toBeGreaterThan(heldMib * MIB);
    // The shell's own 96 MiB are under the same limit, so a count holding both passes this.
    expect(refusal?.peakBytes).toBeLessThanOrEqual((512 - 96 + 17) * MIB);
  });

  it("leads a program for no task outside the crew job, as the app's own reads run", async () => {
    const jobs = new WindowsJobs();
    expect(jobs.openCrew(256 * MIB)).toBe(true);
    const program = holder(320);
    expect(jobs.lead(program.child.pid as number)).toBeTruthy();

    expect(await program.hold()).toEqual({ heldMib: 320, refused: false });
    expect(jobs.crewRefusals()).toEqual([]);
  });
});

/**
 * A Node program that waits for one line, then starts a second program that
 * holds `mib` megabytes as `holder` does, and prints that program's number and
 * answer. A command a task left running starts it after the restart, in the
 * task program's own job.
 */
function starter(mib: number): {
  child: ChildProcess;
  start: () => Promise<{ pid: number; heldMib: number; refused: boolean }>;
} {
  const held = `
    const held = [];
    let refused = false;
    try {
      while (held.length * 16 < ${mib}) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
    } catch {
      refused = true;
    }
    console.log(JSON.stringify({ heldMib: held.length * 16, refused }));
    process.stdin.resume();
  `;
  const source = `
    const { spawn } = require("node:child_process");
    process.stdin.once("data", () => {
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(held)}], {
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
      });
      let text = "";
      child.stdout.on("data", (chunk) => {
        text += chunk.toString();
        const end = text.indexOf("\\n");
        if (end >= 0) console.log(JSON.stringify({ pid: child.pid, ...JSON.parse(text.slice(0, end)) }));
      });
      process.stdin.once("end", () => child.kill());
    });
    process.stdin.resume();
  `;
  const child = spawn(process.execPath, ["-e", source], {
    env: hostEnv(),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  children.push(child);
  const answer = new Promise<{ pid: number; heldMib: number; refused: boolean }>(
    (resolve, reject) => {
      let text = "";
      child.stdout?.on("data", (chunk) => {
        text += chunk.toString();
        const end = text.indexOf("\n");
        if (end >= 0) resolve(JSON.parse(text.slice(0, end)));
      });
      child.once("exit", (code) => reject(new Error(`exited ${code} before it answered`)));
    },
  );
  return {
    child,
    start: () => {
      child.stdin?.write("go\n");
      return answer;
    },
  };
}

/**
 * The app's run before a restart: a Node program of its own that opens the
 * crew job by `name` at `ceilingBytes`, leads the program `pid` for `task` as
 * the app leads a crewmate's shell, looks once as the crew's watch does
 * (`crewRefusals`, then `members`), prints the task jobs it would save and
 * exits, closing every handle it held.
 */
async function leadAndExit(
  name: string,
  ceilingBytes: number,
  pid: number,
  task: { owner: string; label: string },
): Promise<SavedCrewTask[]> {
  const source = `
    const { WindowsJobs } = await import(process.argv[1]);
    const [, , name, ceiling, pid, task] = process.argv;
    const jobs = new WindowsJobs();
    const opened = jobs.openCrew(Number(ceiling), name);
    const started = jobs.lead(Number(pid), undefined, JSON.parse(task));
    jobs.crewRefusals();
    jobs.members();
    console.log(JSON.stringify({ opened, started, saved: jobs.crewSaved() }));
  `;
  const app = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      source,
      WINDOWS_PROCESSES,
      name,
      String(ceilingBytes),
      String(pid),
      JSON.stringify(task),
    ],
    { env: hostEnv(), stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
  );
  let text = "";
  app.stdout?.on("data", (chunk) => {
    text += chunk.toString();
  });
  const [code] = await once(app, "exit");
  expect(code).toBe(0);
  const made = JSON.parse(text.trim()) as { opened: boolean; saved: SavedCrewTask[] };
  expect(made.opened).toBe(true);
  expect(made.saved).toEqual([{ ...task, pid, started: expect.stringMatching(/^win:\d+$/) }]);
  return made.saved;
}

/**
 * The captain's pick on INF-14583's review: a program a command left running
 * outlives the app, so a restarted app reopens the crew job by its name and
 * holds the programs from before and after the restart to the one limit.
 */
describe.skipIf(!windows)("the crew job after the app that made it exits", () => {
  it("holds a program from before the restart and a new one to the one limit", async () => {
    const name = crewJobName(`windowsCrew.integration ${process.pid} ${Date.now()} one limit`);
    const before = holder(160);
    const after = holder(160);
    await leadAndExit(name, 256 * MIB, before.child.pid as number, {
      owner: "task-a",
      label: "before",
    });
    expect(await before.hold()).toEqual({ heldMib: 160, refused: false });

    const restarted = new WindowsJobs();
    expect(restarted.openCrew(256 * MIB, name)).toBe(true);
    expect(restarted.crewReopened()).toBe(true);
    expect(
      restarted.lead(after.child.pid as number, undefined, { owner: "task-b", label: "after" }),
    ).toBeTruthy();

    const crossing = await after.hold();

    expect(crossing.refused).toBe(true);
    expect(crossing.heldMib).toBeLessThan(256 - 160);
  });

  it("tells the task of a program from before the restart that Windows refused", async () => {
    const name = crewJobName(`windowsCrew.integration ${process.pid} ${Date.now()} left`);
    const program = holder(512);
    const pid = program.child.pid as number;
    const task = { owner: "task-a", label: "node hold 512" };
    const saved = await leadAndExit(name, 256 * MIB, pid, task);

    const restarted = new WindowsJobs();
    expect(restarted.openCrew(256 * MIB, name)).toBe(true);
    expect(restarted.adoptCrewTask(saved[0] as SavedCrewTask)).toBe(true);
    const answer = await program.hold();

    expect(answer.refused).toBe(true);
    expect(restarted.crewRefusals()).toContainEqual(expect.objectContaining({ pid, task }));
    expect(restarted.crewTasks()).toEqual(new Map([[pid, task]]));
  });

  it("tells the task of a program its leftover command starts after the restart", async () => {
    const name = crewJobName(`windowsCrew.integration ${process.pid} ${Date.now()} started after`);
    const program = starter(512);
    const task = { owner: "task-a", label: "node start 512" };
    const saved = await leadAndExit(name, 256 * MIB, program.child.pid as number, task);

    const restarted = new WindowsJobs();
    expect(restarted.openCrew(256 * MIB, name)).toBe(true);
    expect(restarted.adoptCrewTask(saved[0] as SavedCrewTask)).toBe(true);
    // This program joins after the restart, so only the task job's message on
    // this run's port names its task.
    const answer = await program.start();

    expect(answer.refused).toBe(true);
    expect(restarted.crewRefusals()).toContainEqual(
      expect.objectContaining({ pid: answer.pid, task }),
    );
  });
});
