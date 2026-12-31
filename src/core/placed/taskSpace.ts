import { dirname } from "node:path";
import type { DiskOwnBasis, DiskTaskSpace } from "@shared/diskResources";
import type { DiskTaskFolders } from "./diskFolders";
import { DISCOVERY_DONE } from "./diskVolumes";
import type { OwnSpaceFolder, OwnSpaceMessage, OwnSpaceRequest } from "./ownSpace";

/** Starts one measurement of folders apart, passing on each message and its exit; the answer stops it. */
export type OwnSpaceStart = (
  request: OwnSpaceRequest,
  message: (message: unknown) => void,
  exited: () => void,
) => () => void;

/** On a busy Mac a working copy of 85,000 files takes 1 to 5 seconds, or 14 when its folders were not read lately. */
export const TASK_SPACE_LIMIT_MS = 60_000;
const NAMED_TASKS = 5;
/** A smaller task frees too little to ask its crewmate for. */
const NAMED_LEAST_BYTES = 1024 ** 3;

/**
 * The folders a crewmate may clear, the quick ones first so the time limit cuts working copies.
 * A working copy not directly in the app's own work area is a project's folder, never the task's to clear.
 */
export function clearableFolders(
  tasks: readonly DiskTaskFolders[],
  workArea: string | undefined,
): OwnSpaceFolder[] {
  return [
    ...tasks.flatMap(({ taskId, temp, evidence }) => [
      { taskId, root: "temp" as const, path: temp },
      { taskId, root: "evidence" as const, path: evidence },
    ]),
    ...tasks.flatMap(({ taskId, work }) =>
      work && dirname(work) === workArea
        ? [{ taskId, root: "working-copy" as const, path: work }]
        : [],
    ),
  ];
}

/** The open tasks whose own files hold the most of each volume, or null when nothing could be read. */
export function readTaskSpace(
  start: OwnSpaceStart,
  folders: readonly OwnSpaceFolder[],
  volumes: ReadonlyMap<number, bigint>,
  limitMs = TASK_SPACE_LIMIT_MS,
): Promise<DiskTaskSpace[] | null> {
  if (!folders.length || !volumes.size) return Promise.resolve(null);
  return new Promise((resolve) => {
    let placed: { folder: number; device: bigint }[] | undefined;
    const sizes = new Map<number, { ownBytes: number; basis: DiskOwnBasis }>();
    let stop = () => {};
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(placed ? largest(folders, volumes, placed, sizes) : null);
    };
    const timer = setTimeout(settle, limitMs);
    timer.unref();
    const receive = (raw: unknown) => {
      if (raw === DISCOVERY_DONE) return settle();
      const message = raw as OwnSpaceMessage;
      if ("placed" in message) placed = message.placed;
      else sizes.set(message.folder, message);
    };
    try {
      stop = start({ devices: [...volumes.values()], folders: [...folders] }, receive, settle);
    } catch {
      settle();
    }
  });
}

function largest(
  folders: readonly OwnSpaceFolder[],
  volumes: ReadonlyMap<number, bigint>,
  placed: readonly { folder: number; device: bigint }[],
  sizes: ReadonlyMap<number, { ownBytes: number; basis: DiskOwnBasis }>,
): DiskTaskSpace[] {
  return [...volumes].flatMap(([volumeId, device]) => {
    const tasks = new Map<string, DiskTaskSpace["tasks"][number]>();
    const unmeasured = new Set<string>();
    let basis: DiskOwnBasis | undefined;
    for (const { folder } of placed.filter((each) => each.device === device)) {
      const listed = folders[folder];
      const size = sizes.get(folder);
      if (!listed) continue;
      if (!size) {
        unmeasured.add(listed.taskId);
        continue;
      }
      // An empty folder on a Mac names no basis of its own, so a weaker one found beside it wins.
      if (basis === undefined || basis === "unshared") basis = size.basis;
      if (size.ownBytes === 0) continue;
      const task = tasks.get(listed.taskId) ?? { taskId: listed.taskId, ownBytes: 0, folders: [] };
      task.ownBytes += size.ownBytes;
      task.folders.push({ root: listed.root, ownBytes: size.ownBytes });
      tasks.set(listed.taskId, task);
    }
    if (!basis) return [];
    return [
      {
        volumeId,
        basis,
        unmeasuredTasks: unmeasured.size,
        tasks: [...tasks.values()]
          .filter(({ ownBytes }) => ownBytes >= NAMED_LEAST_BYTES)
          .sort((a, b) => b.ownBytes - a.ownBytes)
          .slice(0, NAMED_TASKS),
      },
    ];
  });
}
