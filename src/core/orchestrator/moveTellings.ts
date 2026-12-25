import type { LeftoversReport } from "@shared/leftoverPrograms";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

type Tellers = Pick<CrewSupervisorOptions, "tasks" | "inbox">;

/**
 * A computer the task moved off while it was out of reach came back and
 * its copy was kept (`PlacedCopies.retireLeftover`): the task's crewmate
 * is told where, once per move, as guidance for its next turn.
 */
export function tellAwayCopies(
  options: Tellers,
  names: { computerOf(record: TaskRecord): string; computerName(id: string): string },
  taskId: string,
): void {
  const record = options.tasks.get(taskId);
  if (!record) return;
  const copies = record.shape?.away_copies ?? [];
  if (!copies.some((copy) => copy.kept && !copy.told)) return;
  const here = names.computerOf(record);
  for (const copy of copies) {
    if (!copy.kept || copy.told) continue;
    options.inbox.enqueueSteerOnce(record.id, {
      facts: {
        kind: "away-copy-kept",
        computer: names.computerName(copy.from),
        ...(copy.kept.folder ? { folder: copy.kept.folder } : {}),
        ...(copy.kept.sha && copy.kept.ref
          ? { kept: { sha: copy.kept.sha, ref: copy.kept.ref } }
          : {}),
        here: here === RUNS_ON_THIS_MAC,
      },
      once: `away-copy-kept:${copy.from}:${copy.at}`,
    });
  }
  options.tasks.placement.setAwayCopies(
    record.id,
    copies.map((copy) => (copy.kept ? { ...copy, told: true as const } : copy)),
  );
}

/**
 * The close on a computer the open task left ran or kept something there
 * (`PlacedCloses.closeThere`): its crewmate hears what, once per close.
 */
export function tellLeftComputer(
  options: Tellers,
  names: { computerName(id: string): string },
  taskId: string,
  deviceId: string,
  report: LeftoversReport,
  order: string,
): void {
  const record = options.tasks.get(taskId);
  if (!record || TaskService.isClosed(record)) return;
  const computer = names.computerName(deviceId);
  const facts = { kind: "left-computer-leftovers" as const, computer, leftovers: report };
  const once = `left-computer-leftovers:${deviceId}:${order}`;
  options.inbox.enqueueSteerOnce(record.id, { facts, once });
}

/**
 * A task whose conversation the work service on this computer ran
 * reopened here from its own file (docs/devices.md, "The work already
 * there"): its crewmate is told once that its task folders moved, and,
 * when a turn was under way, that it stopped there and to carry on.
 */
export function tellHandedOver(options: Tellers, taskId: string, running: boolean): void {
  const record = options.tasks.get(taskId);
  const move = record?.shape?.computer_move;
  if (!record) return;
  options.inbox.enqueueSteerOnce(record.id, {
    facts: { kind: "work-handed-over", running },
    once: `work-handed-over:${move?.at ?? record.id}`,
  });
}
