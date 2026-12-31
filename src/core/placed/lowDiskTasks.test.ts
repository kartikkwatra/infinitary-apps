import type { DiskTaskSpace } from "@shared/diskResources";
import { PROTOCOL_VERSION } from "@shared/ipc";
import type { LoadRun } from "@shared/load";
import { type ComputerResourcesView, DISK_TASKS_ORDER, resourceOrders } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { deferred } from "../../../tests/helpers/deferred";
import type { TypedWake } from "../orchestrator/wakes";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { attachComputerNotices } from "./computerNotices";
import { ComputerResources } from "./computerResources";

/**
 * The captain's ask: when a disk runs low, the first mate hears the open tasks that hold the most,
 * measured "only while a warning is open", wherever a low disk really reaches it. The warning of
 * Dec 25 stayed open for days, while heavy runs' waits and reports kept reaching the first mate.
 */

const GIB = 1024 ** 3;
const MINI = "mac-mini";
const EPOCH = "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64";

const held = (taskId: string, gib: number): DiskTaskSpace["tasks"][number] => ({
  taskId,
  ownBytes: gib * GIB,
  folders: [{ root: "temp", ownBytes: gib * GIB }],
});

function home(changes: string[] = ["disk-tasks"]) {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const inbox = new InboxStore(db);
  for (const [id, status] of [
    ["479823ee", "running"],
    ["54246eef", "queued"],
    ["0b1c2d3e", "cancelled"],
  ] as const)
    seedTask(tasks, { id, title: `Task ${id}`, status });
  let answer = deferred<DiskTaskSpace[] | null>();
  const ask = vi.fn(async (_device: string, channel: string, args: unknown) => {
    expect(channel).toBe(DISK_TASKS_ORDER);
    resourceOrders[DISK_TASKS_ORDER].request.parse(args);
    return answer.promise;
  });
  const resources = new ComputerResources({
    local: {
      read: async () => ({ status: "unknown", reason: "unavailable", epoch: EPOCH, sequence: 1 }),
    },
    work: {
      ask,
      inReach: () => true,
      version: () => ({ contract: PROTOCOL_VERSION, changes }) as never,
      onWorkDevice: () => () => {},
    },
  });
  const acknowledged = vi.spyOn(resources, "acknowledgeDisk");
  let view: ComputerResourcesView = { computers: [] };
  let sequence = 0;
  const wakes: TypedWake[] = [];
  const attach = () => {
    let observe!: (view: ComputerResourcesView) => void;
    const { lowDiskTasks } = attachComputerNotices(
      {
        computerResources: resources,
        computerResourceFeed: { snapshot: () => view, readNext: async () => undefined },
        attachPressure: (full) => {
          observe = full;
        },
      },
      {
        tasks,
        inbox,
        here: { list: async () => ({ stops: [], programs: [], runs: [], kept: [] }) },
        moves: {
          readMoveOptions: async () => ({ ok: false as const, text: "" }),
          eligibility: { moveWouldWaitFor: () => [] },
        },
        work: { ask: async () => undefined, inReach: () => false, takesCurrentWork: () => false },
        notify: (wake) => {
          const row = inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, "scheduled");
          if (row !== null) wakes.push(wake);
          return row;
        },
        steer: () => undefined,
        steerOverAsk: () => undefined,
        broadcast: () => {},
      },
    );
    return { observe: (next: ComputerResourcesView) => observe(next), lowDiskTasks };
  };
  const read = (gib: number, runs: LoadRun[] = []): ComputerResourcesView => {
    view = {
      computers: [
        {
          computerId: MINI,
          label: "Mac mini",
          load: { status: "fresh", runs },
          reading: {
            status: "fresh",
            ageMs: 0,
            observation: {
              status: "sampled",
              epoch: EPOCH,
              sequence: ++sequence,
              sampleMs: 250,
              cpu: { logicalCpus: 14, idleFraction: 0.8 },
              memory: { totalBytes: 24 * GIB, freeBytes: 16 * GIB },
              disk: {
                incomplete: false,
                volumes: [
                  {
                    id: 1,
                    state: gib < 20 ? "low" : "normal",
                    freeBytes: gib * GIB,
                    totalBytes: 926 * GIB,
                    ...(gib < 20
                      ? { qualifying: { state: "low" as const, freeBytes: gib * GIB } }
                      : {}),
                    diagnosing: false,
                    growth: [],
                  },
                ],
              },
            },
          },
        },
      ],
    };
    return view;
  };
  const measured = async (spaces: DiskTaskSpace[] | null) => {
    answer.resolve(spaces);
    await vi.waitFor(() => expect(ask.mock.results.at(-1)?.type).toBe("return"));
    await new Promise((resolve) => setImmediate(resolve));
    answer = deferred<DiskTaskSpace[] | null>();
  };
  return { db, tasks, attach, read, ask, wakes, measured, acknowledged };
}

const space: DiskTaskSpace = {
  volumeId: 1,
  basis: "unshared",
  unmeasuredTasks: 2,
  tasks: [held("0b1c2d3e", 40), held("54246eef", 31), held("479823ee", 6)],
};

it("measures nothing without an open warning, then tells the warning with the open tasks that hold the most", async () => {
  const f = home();
  try {
    const { observe, lowDiskTasks } = f.attach();
    observe(f.read(64));
    expect(await lowDiskTasks?.now(MINI)).toEqual({ measured: false, why: "no-open-warning" });
    expect(f.ask).not.toHaveBeenCalled();
    observe(f.read(14));
    observe(f.read(13));
    expect(f.ask.mock.calls).toEqual([[MINI, DISK_TASKS_ORDER, [{ epoch: EPOCH, volumes: [1] }]]]);
    // The computer may forget what it saw only once the first mate was told.
    expect(f.wakes).toEqual([]);
    expect(f.acknowledged).not.toHaveBeenCalled();
    await f.measured([space]);
    expect(f.wakes.map(({ facts }) => facts)).toMatchObject([
      {
        kind: "disk-filling",
        volumes: [
          {
            largestTasks: {
              basis: "unshared",
              unmeasuredTasks: 2,
              tasks: [
                { key: f.tasks.get("54246eef")?.key, ownBytes: 31 * GIB },
                { key: f.tasks.get("479823ee")?.key, ownBytes: 6 * GIB },
              ],
            },
          },
        ],
      },
    ]);
    expect(f.acknowledged).toHaveBeenCalledOnce();
  } finally {
    f.db.close();
  }
});

it("warns again after a restart that came while the tasks were measured", async () => {
  const f = home();
  try {
    f.attach().observe(f.read(14));
    expect(f.wakes).toEqual([]);
    f.attach().observe(f.read(14));
    await f.measured(null);
    expect(f.wakes.at(-1)?.facts).toMatchObject({ kind: "disk-filling", volumes: [{ id: 1 }] });
    expect(f.wakes.at(-1)?.facts).not.toHaveProperty("volumes.0.largestTasks");
  } finally {
    f.db.close();
  }
});

it("names the tasks on a heavy run's disk wait and on the first mate's own ask while an earlier warning stays open", async () => {
  const f = home();
  try {
    const { observe, lowDiskTasks } = f.attach();
    observe(f.read(14));
    await f.measured([]);
    const run: LoadRun = {
      id: "6f1c2b7e-1f0a-4c55-9d3e-2b8a4f6c9e10",
      taskId: "479823ee",
      state: "waiting",
      ahead: 0,
      demand: { cpu: 6, memoryBytes: 12 * GIB },
      ageMs: 31 * 60_000,
      diskFreeBytes: 7 * GIB,
    };
    observe(f.read(7, [run]));
    await vi.waitFor(() => expect(f.ask).toHaveBeenCalledTimes(2));
    await f.measured([space]);
    const named = [{ taskId: "54246eef" }, { taskId: "479823ee" }];
    expect(f.wakes.map(({ facts }) => facts)).toMatchObject([
      { kind: "disk-filling" },
      { kind: "line-wait", disk: { freeBytes: 7 * GIB, largestTasks: { tasks: named } } },
    ]);
    const asked = lowDiskTasks?.now(MINI);
    await vi.waitFor(() => expect(f.ask).toHaveBeenCalledTimes(3));
    await f.measured([space]);
    expect(await asked).toMatchObject({
      measured: true,
      disks: [{ state: "low", freeBytes: 7 * GIB, largestTasks: { tasks: named } }],
    });
  } finally {
    f.db.close();
  }
});

it("sends no disk wait for a heavy run that started while the tasks were measured", async () => {
  const f = home();
  try {
    const { observe } = f.attach();
    observe(f.read(14));
    await f.measured([]);
    const run: LoadRun = {
      id: "6f1c2b7e-1f0a-4c55-9d3e-2b8a4f6c9e10",
      taskId: "479823ee",
      state: "waiting",
      ahead: 0,
      demand: { cpu: 6, memoryBytes: 12 * GIB },
      ageMs: 31 * 60_000,
      diskFreeBytes: 7 * GIB,
    };
    observe(f.read(7, [run]));
    await vi.waitFor(() => expect(f.ask).toHaveBeenCalledTimes(2));
    const { diskFreeBytes: _held, ...started } = run;
    f.read(14, [{ ...started, state: "running" }]);
    await f.measured([space]);
    expect(f.wakes.map(({ facts }) => facts.kind)).toEqual(["disk-filling"]);
  } finally {
    f.db.close();
  }
});

it("warns without names, and sends no order, where the computer's build lists no such order", async () => {
  const f = home([]);
  try {
    const { observe, lowDiskTasks } = f.attach();
    observe(f.read(14));
    await vi.waitFor(() => expect(f.wakes).toHaveLength(1));
    expect(await lowDiskTasks?.now(MINI)).toEqual({ measured: false, why: "no-task-measured" });
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.wakes[0]?.facts).not.toHaveProperty("volumes.0.largestTasks");
  } finally {
    f.db.close();
  }
});
