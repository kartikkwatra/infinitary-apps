import { afterEach, expect, it, vi } from "vitest";
import { DISCOVERY_DONE } from "./diskVolumes";
import type { OwnSpaceFolder } from "./ownSpace";
import { clearableFolders, type OwnSpaceStart, readTaskSpace } from "./taskSpace";

/** The captain's approved plan: measure "with a time limit" and name the open tasks that hold the most. */

const GIB = 1024 ** 3;
const DISK = 16_777_233n;

afterEach(() => vi.useRealTimers());

const folder = (taskId: string, root: OwnSpaceFolder["root"]): OwnSpaceFolder => ({
  taskId,
  root,
  path: `/work/${taskId}/${root}`,
});

it("names the five largest tasks of at least 1 GiB, each with its folders added up", async () => {
  const held = [2, 9, 0.9, 4, 3, 7, 5];
  const folders = [
    ...held.map((_, index) => folder(`task-${index}`, "temp")),
    folder("task-0", "working-copy"),
  ];
  const start: OwnSpaceStart = (_request, message) => {
    message({ placed: folders.map((_, index) => ({ folder: index, device: DISK })) });
    for (const [index, gib] of held.entries())
      message({ folder: index, ownBytes: gib * GIB, basis: "unshared" });
    message({ folder: held.length, ownBytes: 6 * GIB, basis: "unshared" });
    message(DISCOVERY_DONE);
    return () => {};
  };
  const [disk] = (await readTaskSpace(start, folders, new Map([[3, DISK]]))) ?? [];
  expect(disk).toMatchObject({ volumeId: 3, basis: "unshared", unmeasuredTasks: 0 });
  expect(disk?.tasks.map(({ taskId, ownBytes }) => [taskId, ownBytes / GIB])).toEqual([
    ["task-1", 9],
    ["task-0", 8],
    ["task-5", 7],
    ["task-6", 5],
    ["task-3", 4],
  ]);
  expect(disk?.tasks[1]?.folders).toEqual([
    { root: "temp", ownBytes: 2 * GIB },
    { root: "working-copy", ownBytes: 6 * GIB },
  ]);
});

it("ends the measurement at its time limit, keeps what was measured and counts the rest", async () => {
  vi.useFakeTimers();
  const folders = [folder("479823ee", "temp"), folder("54246eef", "working-copy")];
  const stopped = vi.fn();
  const reading = readTaskSpace(
    (_request, message) => {
      message({ placed: folders.map((_, index) => ({ folder: index, device: DISK })) });
      message({ folder: 0, ownBytes: 2 * GIB, basis: "unshared" });
      return stopped;
    },
    folders,
    new Map([[1, DISK]]),
  );
  await vi.advanceTimersByTimeAsync(59_999);
  expect(stopped).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(stopped).toHaveBeenCalledOnce();
  expect(await reading).toMatchObject([
    { unmeasuredTasks: 1, tasks: [{ taskId: "479823ee", ownBytes: 2 * GIB }] },
  ]);
});

it("never measures a project's own folder, and puts the quick folders first", () => {
  const tasks = [
    { taskId: "479823ee", root: "/crew/a", temp: "/crew/a/temp", evidence: "/crew/a/evidence" },
    {
      taskId: "54246eef",
      root: "/crew/b",
      temp: "/crew/b/temp",
      evidence: "/crew/b/evidence",
      work: "/worktrees/b",
    },
    {
      taskId: "0b1c2d3e",
      root: "/crew/c",
      temp: "/crew/c/temp",
      evidence: "/crew/c/evidence",
      work: "/projects/shop",
    },
  ];
  expect(clearableFolders(tasks, "/worktrees").map(({ path }) => path)).toEqual([
    "/crew/a/temp",
    "/crew/a/evidence",
    "/crew/b/temp",
    "/crew/b/evidence",
    "/crew/c/temp",
    "/crew/c/evidence",
    "/worktrees/b",
  ]);
});
