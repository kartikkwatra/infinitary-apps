import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { englishOf } from "@shared/i18n/said";
import { leftoversOf } from "@shared/leftoverPrograms";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { resetCrewGroups, taskFolder } from "../crewGroups";
import type { TaskRecord } from "../storage/taskRecords";
import { LeftoverPrograms } from "./leftoverPrograms";
import { taskGroupPrograms } from "./taskGroupPrograms";
import { taskStopsCommand } from "./taskStops";
import { TEMP_DIR_NAME } from "./taskTemp";

// Budget from docs/test-cohorts.md: the slowest case waits out one settle and one end request.
vi.setConfig({ testTimeout: 10_000 });

/**
 * INA-37's goal: a close ends every program its task started, wherever it
 * works, and leaves and names one that may still be needed. The programs are
 * real; the task's group is a folder laid out as the cgroup file system lays
 * one out, since a test must not make groups in the person's own systemd.
 */

const SERVER = `require("node:net").createServer((s) => s.on("error", () => {})).listen(0, "127.0.0.1", function () { process.stdout.write(this.address().port + "\\n"); })`;

/**
 * No program's number (past Linux's highest): the test's process started the
 * servers, so it stands for a crewmate's shell and nothing here is the app's.
 */
const NO_APP = 2 ** 22 + 1;

const programs: ChildProcess[] = [];
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const program of programs.splice(0)) program.kill("SIGKILL");
  resetCrewGroups();
});

/** A server working in `cwd`, in a session of its own, and the port it answers on. */
async function server(cwd: string, code = SERVER): Promise<{ pid: number; port: number }> {
  const child = spawn(process.execPath, ["-e", code], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  programs.push(child);
  const port = await new Promise<number>((resolve) =>
    child.stdout?.once("data", (data) => resolve(Number(String(data)))),
  );
  return { pid: child.pid ?? 0, port };
}

async function connected(port: number): Promise<void> {
  const socket = connect(port, "127.0.0.1");
  closers.push(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
}

/** By Node's own word, which comes a moment after the system reports a program ended: poll for an end. */
const alive = (pid: number): boolean =>
  programs.some(
    (child) => child.pid === pid && child.exitCode === null && child.signalCode === null,
  );

function world(owners: Record<string, number[]>) {
  const root = scratchDir("infinitary-task-group-");
  const crewFolder = join(root, "infinitary-crew.slice");
  const group = (owner: string, pids: readonly number[]) => {
    const scope = join(taskFolder(crewFolder, owner), `infinitary-task-${owner}-1a2b3c4d.scope`);
    mkdirSync(scope, { recursive: true });
    writeFileSync(join(taskFolder(crewFolder, owner), "cgroup.procs"), "");
    writeFileSync(join(scope, "cgroup.procs"), pids.map((pid) => `${pid}\n`).join(""));
  };
  for (const [owner, pids] of Object.entries(owners)) group(owner, pids);
  resetCrewGroups({
    kind: "on",
    crewFolder,
    systemdRun: "/usr/bin/systemd-run",
    runtimeDir: root,
    oomPolicy: true,
    totalBytes: 0,
    reserveBytes: 0,
    ceilingBytes: 0,
    highBytes: 0,
    swapMaxBytes: 0,
  });
  const crewmatesDir = join(root, "crewmates");
  const notes: { id: string; text: string; data?: Record<string, unknown> }[] = [];
  const record = (id: string, status: string) =>
    [
      id,
      {
        id,
        key: id,
        status,
        closedReason: status === "done" ? "finished" : null,
        startedAt: null,
        worktreeDir: "",
        workspaceState: "removed",
        deviceId: null,
      } as unknown as TaskRecord,
    ] as const;
  const records = new Map([record("closed01", "done"), record("open0001", "open")]);
  const sweeps = new LeftoverPrograms({
    crewmatesDir,
    graceMs: 2000,
    group: { appPid: NO_APP, settleMs: 200 },
    tasks: {
      get: (id) => records.get(id),
      note: (id, text, options) =>
        notes.push({
          id,
          text: typeof text === "string" ? text : englishOf(text),
          ...(options.data ? { data: options.data } : {}),
        }),
      graph: { carrierOf: (id) => records.get(id), escalatedTo: () => [] },
    },
  });
  return { crewmatesDir, notes, sweeps, group };
}

describe.runIf(process.platform === "linux")("a closed task's own group", () => {
  it("ends a detached server in a shared folder, leaves one in use, and touches no other task's", async () => {
    const shared = scratchDir("infinitary-shared-");
    const [idle, used, other] = [await server(shared), await server(shared), await server(shared)];
    await connected(used.port);
    const { sweeps, notes } = world({ closed01: [idle.pid, used.pid], open0001: [other.pid] });

    await sweeps.begin("closed01");

    expect(leftoversOf(notes[0]?.data)).toMatchObject({
      programs: [{ pid: idle.pid, outcome: "ended" }],
      left: [{ pid: used.pid, why: "connected" }],
      keptInFile: true,
    });
    expect(notes[0]?.text).toContain(
      `(${used.pid}) was left running: another program is connected to it`,
    );
    await expect
      .poll(() => [idle, used, other].map(({ pid }) => alive(pid)))
      .toEqual([false, true, true]);
  });

  it("keeps the job the captain asked to keep and ends the server beside it", async () => {
    const shared = scratchDir("infinitary-shared-");
    const { crewmatesDir, sweeps, notes, group } = world({});
    const recorded = await taskStopsCommand(join(crewmatesDir, "closed01"), Date.now).keep({
      label: "Nightly export",
      check: "true",
      remove: "true",
      cwd: shared,
    });
    if (!("kept" in recorded) || !recorded.kept) throw new Error("the job was not recorded");
    const job = await server(recorded.kept.folder);
    const idle = await server(shared);
    group("closed01", [job.pid, idle.pid]);

    await sweeps.begin("closed01");

    const report = leftoversOf(notes[0]?.data);
    expect(report).toMatchObject({ programs: [{ pid: idle.pid, outcome: "ended" }] });
    expect(report?.left).toBeUndefined();
    await expect.poll(() => [alive(job.pid), alive(idle.pid)]).toEqual([true, false]);
  });

  it("leaves a machine other work may share, and ends one that writes only in the task's folders", async () => {
    const shared = scratchDir("infinitary-shared-");
    const { crewmatesDir, sweeps, notes, group } = world({});
    const temp = join(crewmatesDir, "closed01", TEMP_DIR_NAME);
    mkdirSync(temp, { recursive: true });
    const machine = (disk: string) =>
      `process.title = "dockerd"; require("node:fs").openSync(${JSON.stringify(disk)}, "w"); ${SERVER}`;
    const common = await server(shared, machine(join(shared, "disk")));
    const own = await server(shared, machine(join(temp, "disk")));
    group("closed01", [common.pid, own.pid]);

    await sweeps.begin("closed01");

    expect(leftoversOf(notes[0]?.data)).toMatchObject({
      programs: [{ pid: own.pid, outcome: "ended" }],
      left: [{ pid: common.pid, name: "dockerd", why: "unchecked" }],
    });
    await expect.poll(() => [alive(common.pid), alive(own.pid)]).toEqual([true, false]);
  });

  it("leaves every program when the kept job's own cannot be told apart", async () => {
    const shared = scratchDir("infinitary-shared-");
    const program = await server(shared);
    world({ closed01: [program.pid] });
    expect(
      await taskGroupPrograms({
        owners: ["closed01"],
        isOpen: () => false,
        keptFolders: [scratchDir("infinitary-kept-")],
        appPid: NO_APP,
      }),
    ).toMatchObject({ end: [], left: [{ pid: program.pid, why: "kept-job" }] });
  });

  it("says when what is connected is another open task", async () => {
    const program = await server(scratchDir("infinitary-shared-"));
    await connected(program.port);
    world({ closed01: [program.pid] });
    expect(
      await taskGroupPrograms({
        owners: ["closed01"],
        isOpen: (task) => task === "open0001",
        keptFolders: [],
        appPid: NO_APP,
        ownerOf: async (pid) => (pid === process.pid ? "open0001" : undefined),
      }),
    ).toMatchObject({ end: [], left: [{ pid: program.pid, why: "task" }] });
  });

  it("names a program found after its task closed once, and ends none", async () => {
    const shared = scratchDir("infinitary-shared-");
    const [found, other] = [await server(shared), await server(shared)];
    const { sweeps, notes } = world({
      closed01: [found.pid],
      open0001: [other.pid],
      unknown1: [other.pid],
    });

    await sweeps.nameLeft();
    await sweeps.nameLeft();

    expect(notes.map(({ id, text }) => ({ id, text }))).toEqual([
      {
        id: "closed01",
        text: expect.stringContaining(`(${found.pid}) is still running after its task closed`),
      },
    ]);
    expect([alive(found.pid), alive(other.pid)]).toEqual([true, true]);
  });
});
