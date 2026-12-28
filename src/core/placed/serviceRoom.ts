import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CGROUP_ROOT } from "../crewGroups";

/** Beside the line's holds (`holds.json`): the services this computer keeps room for. */
export const SERVICES_FILE = "services.json";

const MIB = 1024 ** 2;

const servicesSchema = z.strictObject({
  services: z.array(
    z.strictObject({
      /** A systemd user service, such as a self-hosted CI runner. */
      unit: z.string().regex(/^[^/]+\.service$/),
      /** The memory one of its jobs needs, the service's own programs included. */
      memoryMiB: z.number().int().positive(),
    }),
  ),
});

export type ServiceRoom = {
  /** What the line holds back: each running job's figure less what its service already uses. */
  heldBytes: number;
  /** What the named services use now, a job running or not. */
  usedBytes: number;
};

export const NO_SERVICE_ROOM: ServiceRoom = { heldBytes: 0, usedBytes: 0 };

/** GitHub's runner starts one for each job and ends it with the job; an idle runner has none. */
const JOB_PROGRAM = "Runner.Worker";

const read = (path: string): Promise<string | undefined> =>
  readFile(path, "utf8").catch(() => undefined);

/** The person's systemd's own group, which holds every user service. */
function userManagerFolder(): string {
  const uid = process.getuid?.() ?? -1;
  return join(CGROUP_ROOT, "user.slice", `user-${uid}.slice`, `user@${uid}.service`);
}

/** A user service sits in `app.slice` unless its unit names another slice. */
async function serviceGroup(
  manager: string,
  unit: string,
): Promise<{ folder: string; programs: string[] } | undefined> {
  const names = await readdir(manager).catch(() => []);
  for (const slice of names.filter((name) => name.endsWith(".slice"))) {
    const folder = join(manager, slice, unit);
    const listed = await read(join(folder, "cgroup.procs"));
    if (listed !== undefined) return { folder, programs: listed.split("\n").filter(Boolean) };
  }
  return undefined;
}

/**
 * The group's memory less its file cache, which the computer's available
 * memory already counts as free: counting it as used would hold back too little.
 */
async function usedBytes(folder: string): Promise<number> {
  const current = Number((await read(join(folder, "memory.current"))) ?? 0);
  const stat = (await read(join(folder, "memory.stat"))) ?? "";
  const cache = [...stat.matchAll(/^(?:in)?active_file (\d+)$/gm)].reduce(
    (sum, match) => sum + Number(match[1]),
    0,
  );
  return Math.max(0, current - cache);
}

let warned: string | undefined;

/**
 * Reads the computer's named services (docs/heavy-runs.md, "Room for services
 * outside the line"). No file, a stopped service or a system without control
 * groups holds nothing.
 */
export async function readServiceRoom(
  file: string,
  from: { manager?: string; proc?: string } = {},
): Promise<ServiceRoom> {
  const text = await read(file);
  if (text === undefined) return NO_SERVICE_ROOM;
  let services: z.infer<typeof servicesSchema>["services"];
  try {
    services = servicesSchema.parse(JSON.parse(text)).services;
  } catch (error) {
    if (warned !== text) console.warn(`[load-line] ${file} holds no room: ${String(error)}`);
    warned = text;
    return NO_SERVICE_ROOM;
  }
  const manager = from.manager ?? userManagerFolder();
  const room = { ...NO_SERVICE_ROOM };
  for (const { unit, memoryMiB } of services) {
    const group = await serviceGroup(manager, unit);
    if (!group) continue;
    const used = await usedBytes(group.folder);
    room.usedBytes += used;
    const names = await Promise.all(
      group.programs.map((pid) => read(join(from.proc ?? "/proc", pid, "comm"))),
    );
    const running = names.some((name) => name?.trimEnd() === JOB_PROGRAM);
    if (running) room.heldBytes += Math.max(0, memoryMiB * MIB - used);
  }
  return room;
}
