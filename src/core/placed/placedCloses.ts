import { join } from "node:path";
import { speaksTempCleanup } from "@shared/contractFeatures";
import type { KeptFilesKeep } from "@shared/keptFiles";
import { type LeftoversReport, leftoversOf } from "@shared/leftoverPrograms";
import { type WorkOrderResponse, workOrders } from "@shared/work";
import type { TaskRetentionFields } from "../storage/taskRecords";
import type { KeptJobs } from "../tasks/keptJobs";
import { keepsDecision, noteLeftovers, unplaced } from "../tasks/leftoverPrograms";
import { dropStopsLeftWith } from "../tasks/stopsLeftWith";
import { TaskService } from "../tasks/taskService";
import type { WorkDevices } from "./workDevices";

/**
 * The close orders the home sends a computer that runs work, for
 * `PlacedSessions` (docs/leftover-programs.md, "On a computer that runs
 * work"): the close of a task's conversation there, its report noted on the
 * task's timeline once and its kept jobs recorded here, and the orders that
 * remove a closed task's files and temporary folder there once its retention
 * period is over (docs/task-retention.md).
 */

export type PlacedClosesOptions = {
  tasks: TaskService;
  devices: WorkDevices;
  /** The home's record of the jobs closes kept running, here and there (`KeptJobs`). */
  keptJobs: KeptJobs;
  /** Whether the computer's close order runs the task's stops and answers its report. */
  listsStops: (deviceId: string) => boolean;
  /**
   * A close there of a task that is still open, so it runs elsewhere now,
   * did something its crewmate should hear: what ran or ended there and
   * what keeps running (`TaskMoves.tellLeftComputer`). `order` names the
   * close order, which the crewmate hears once.
   */
  leftComputer?: (task: string, deviceId: string, report: LeftoversReport, order: string) => void;
  /**
   * Decides the jobs a closed task left running there for a close to decide
   * (`LeftoverPrograms.decideKept`): for jobs whose close order there was
   * answered after the task closed, which its close sweep could not see.
   */
  decideKept?: (task: string) => unknown;
  /**
   * That computer handed the closed task's stops to `task`, which has no
   * computer yet, so they run there as soon as it is known to run elsewhere
   * (`HandedAhead`).
   */
  handedAhead?: (deviceId: string, task: string) => void;
  /**
   * The home's task folders, where a takeover set aside the stops a task
   * registered on the old home (`stopsLeftWith.ts`), which a close order
   * that old home answers ran there.
   */
  crewmatesDir?: string;
  /**
   * A close that computer answered for a task this home has no record of,
   * such as one an old home started after its copy's last change: its stops
   * ran there and its kept jobs keep running, so Activity names them.
   */
  unrecorded?: (deviceId: string, task: string, report: LeftoversReport) => void;
  log: (line: string) => void;
};

export class PlacedCloses {
  /** The answers already taken in this run for tasks recorded here, by computer, order and report. */
  private readonly leftoversNoted = new Set<string>();
  /** The answers taken for tasks with no record here, so a job the person removed or forgot stays gone. */
  private readonly unrecordedTaken = new Set<string>();

  constructor(private readonly options: PlacedClosesOptions) {}

  /**
   * Called only for a closed task whose home-authoritative retention period
   * is over. With `keep`, sent only to a computer that lists
   * `kept-files-there`, the files move into that computer's kept-files
   * folder instead of going.
   */
  async removeClosedTaskFiles(
    record: TaskRetentionFields,
    keep?: KeptFilesKeep,
  ): Promise<WorkOrderResponse<"inf:session:clean-files">> {
    if (!record.deviceId || !TaskService.isClosed(record))
      throw new Error("This task is not closed on another computer.");
    const deviceId = record.deviceId;
    if (!this.options.devices.inReach(deviceId))
      throw new Error("This task's computer is out of reach.");
    await this.closeThere(deviceId, record.id);
    const result = await this.options.devices.ask(deviceId, "inf:session:clean-files", [
      {
        orderId: `clean-files:${record.id}:${record.closedAt}`,
        task: record.id,
        ...(keep ? { keep } : {}),
      },
    ]);
    return workOrders["inf:session:clean-files"].response.parse(result);
  }

  /**
   * Removes the provisioned temporary folder on the computer that holds the
   * task, and the Antigravity program's own folder from its record there. An
   * older computer, or one out of reach, is not reported as cleaned; the
   * caller retries. With `keep`, as above.
   */
  async removeClosedTaskTemp(
    record: TaskRetentionFields,
    keep?: KeptFilesKeep,
  ): Promise<WorkOrderResponse<"inf:session:clean-temp">> {
    if (!record.deviceId || !TaskService.isClosed(record))
      throw new Error("This task is not closed on another computer.");
    const deviceId = record.deviceId;
    if (!this.options.devices.inReach(deviceId))
      throw new Error("This task's computer is out of reach.");
    const version = this.options.devices.version(deviceId)?.contract ?? "";
    if (!speaksTempCleanup(version))
      throw new Error("This computer needs an update before temporary files can be removed.");
    await this.closeThere(deviceId, record.id);
    const result = await this.options.devices.ask(deviceId, "inf:session:clean-temp", [
      {
        orderId: `clean-temp:${record.id}:${record.closedAt}`,
        task: record.id,
        ...(keep ? { keep } : {}),
      },
    ]);
    return workOrders["inf:session:clean-temp"].response.parse(result);
  }

  /**
   * Closes the task's conversation there for good, under the one order id
   * every close of it uses, or a move's own (`orderId`): every close order
   * the home sends goes through here. A computer admitted to work on this
   * major runs the task's stops and ends the programs holding its folders there
   * first, or hands its stops to the task that carries its work on when that
   * runs on that computer or may still, and its answer's report goes on the
   * task's timeline once (docs/leftover-programs.md, "On a computer that runs
   * work"). A task still open, as after a move off that computer, keeps its
   * kept jobs running there until its own close decides them, and its
   * crewmate hears what the close did there; one carried on elsewhere keeps
   * them until the next task's close.
   */
  async closeThere(deviceId: string, task: string, orderId = `close:${task}`): Promise<unknown> {
    const stops = this.options.listsStops(deviceId);
    const record = stops ? this.options.tasks.get(task) : undefined;
    const startedAt = record?.startedAt;
    // A task still open goes on elsewhere, as after a move off that computer:
    // its kept jobs keep running there, and its own close decides them.
    const open = record !== undefined && !TaskService.isClosed(record);
    // A merged or answered close keeps them running there too, and so does one
    // that leaves them to the next task's close; any other close removes them,
    // as the computer does when the order says nothing. A next task that runs
    // there takes them with the stops, so the order says nothing then either.
    // A task with no record here, such as one an old home started after its
    // copy's last change, keeps them: no close here could ever decide them.
    const unrecorded = stops && record === undefined;
    const decision = record && keepsDecision(this.options.tasks, record);
    const next = decision?.next;
    const nextThere = next?.deviceId === deviceId;
    const nextUnplaced = next !== undefined && unplaced(next);
    const keeps = unrecorded || (decision?.keeps === "keep" && !nextThere);
    const answer = await this.options.devices.ask(deviceId, "inf:session:close", [
      {
        orderId,
        task,
        ...(next && (nextThere || nextUnplaced)
          ? { carriedTo: { task: next.id, key: next.key || next.id } }
          : {}),
        ...(typeof startedAt === "number" ? { startedAt } : {}),
        ...(keeps ? { keeps: "keep" as const } : {}),
      },
    ]);
    const parsed = workOrders["inf:session:close"].response.safeParse(answer);
    const report = parsed.success ? parsed.data.leftovers : undefined;
    if (parsed.success && stops && this.options.crewmatesDir)
      await dropStopsLeftWith(join(this.options.crewmatesDir, task), deviceId).catch(
        (caught: unknown) =>
          this.options.log(
            // i18n-exempt: a log line, never shown to a person
            `could not drop the stops ${task} left with ${deviceId}: ${caught instanceof Error ? caught.message : String(caught)}`,
          ),
      );
    if (next && nextUnplaced && report?.handed) this.options.handedAhead?.(deviceId, next.id);
    // Its kept jobs run there now, recorded here by that computer (`KeptJobs`, once per job).
    // The record is read again: the task may have closed while that computer
    // swept, so only a keeping close it has now leaves them kept for good. The
    // rest wait for the close that decides them, which is asked now if it came.
    const now = this.options.tasks.get(task);
    // An order asked again, as each start and each cleanup of a closed task
    // does, is answered as it was asked first: its answer is taken once, or a
    // job removed since would be listed again and its remove run again.
    const noted = `${deviceId}:${orderId}`;
    const answered = `${noted}:${JSON.stringify(report)}`;
    const takenBefore = now
      ? this.leftoversNoted.has(answered) ||
        (report !== undefined && this.notedBefore(deviceId, task, orderId, report))
      : unrecorded && this.unrecordedTaken.has(noted);
    const kept = takenBefore ? [] : (report?.kept ?? []);
    const closedNow = now !== undefined && TaskService.isClosed(now);
    const decided = closedNow ? keepsDecision(this.options.tasks, now) : undefined;
    // Kept for good with no record here: no close of it is ever coming.
    const untilClose =
      !(unrecorded && now === undefined) && !(decided?.keeps === "keep" && !decided.next);
    let recorded = true;
    if (kept.length > 0)
      try {
        this.options.keptJobs.record(kept, {
          computer: deviceId,
          task,
          key: now?.key ?? task,
          ...(untilClose ? { untilClose: true as const } : {}),
        });
      } catch (caught) {
        // Not taken, so the order asked again lists them; its answer still goes back.
        recorded = false;
        this.options.log(
          `could not record the kept jobs of ${task}: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      }
    // The timeline's line is what says the answer was taken, so it follows the jobs' record.
    if (report && !takenBefore && recorded) {
      if (now) {
        this.leftoversNoted.add(answered);
        noteLeftovers(this.options.tasks, task, report, { computer: deviceId, order: orderId });
      } else if (unrecorded) this.unrecordedTaken.add(noted);
    }
    if (kept.length > 0 && recorded && untilClose && closedNow)
      void this.options.decideKept?.(task);
    if (
      unrecorded &&
      now === undefined &&
      !takenBefore &&
      report &&
      (report.stops.length || kept.length)
    )
      this.options.unrecorded?.(deviceId, task, report);
    if (open && report && toldToCrewmate(report))
      this.options.leftComputer?.(task, deviceId, report, orderId);
    return answer;
  }

  /**
   * Whether the task's timeline already holds that order's report. Both are
   * compared: a job set up again after another move can answer the same
   * report to a new order, and a computer that removed the task's folder
   * forgets its orders, so a task placed there later answers the same order
   * anew. A line an earlier version wrote names no order.
   */
  private notedBefore(
    deviceId: string,
    task: string,
    orderId: string,
    report: LeftoversReport,
  ): boolean {
    const same = JSON.stringify(report);
    return this.options.tasks
      .timeline(task)
      .some(
        ({ data }) =>
          data?.leftoversComputerId === deviceId &&
          (data.leftoversOrder === undefined || data.leftoversOrder === orderId) &&
          JSON.stringify(leftoversOf(data)) === same,
      );
  }
}

/**
 * What a close there did that the crewmate of a task running elsewhere now
 * should hear: a stop that ran or did not, a program it ended or that
 * survived, or a job that keeps running. Whether its folders could be read
 * says nothing about its work.
 */
function toldToCrewmate(report: LeftoversReport): boolean {
  return (
    report.stops.length > 0 ||
    report.programs.length > 0 ||
    (report.kept?.length ?? 0) > 0 ||
    (report.removed?.length ?? 0) > 0
  );
}
