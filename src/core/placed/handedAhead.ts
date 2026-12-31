import { unplaced } from "../tasks/leftoverPrograms";
import type { TaskService } from "../tasks/taskService";

/**
 * The stops a closed task handed on, on a computer that runs work, to a task
 * that had no computer yet (docs/leftover-programs.md, "On a computer that
 * runs work"). They wait in that task's folder there: a start on that
 * computer finds them as its own; another place for it, or a close, leaves
 * them to the leftover rule (`PlacedCopies.retireLeftover`), which runs them.
 *
 * The record alone says whether they wait, so the rule holds after a restart.
 * What is remembered here only runs them as soon as the next task is placed,
 * where a restart leaves that to the next contact.
 */
export class HandedAhead {
  /** The computers each unplaced task was handed stops on in this run. */
  private readonly computers = new Map<string, Set<string>>();

  constructor(
    private readonly options: {
      tasks: Pick<TaskService, "get" | "graph">;
      retire: (deviceId: string, task: string) => void;
    },
  ) {}

  /** Whether what that computer holds for the task may be stops handed on, still waiting for its place. */
  waits(deviceId: string, task: string): boolean {
    const record = this.options.tasks.get(task);
    return record !== undefined && unplaced(record) && this.followsOneOn(deviceId, task);
  }

  handed(deviceId: string, task: string): void {
    const computers = this.computers.get(task) ?? new Set();
    this.computers.set(task, computers.add(deviceId));
    // It may have been placed or closed while that computer answered.
    this.changed(task);
  }

  changed(task: string): void {
    const computers = this.computers.get(task);
    if (!computers) return;
    const record = this.options.tasks.get(task);
    if (record && unplaced(record)) return;
    for (const deviceId of computers) {
      // Placed there, they are its own once it runs; until then its start may
      // still fail there and go to another computer.
      const there = record?.deviceId === deviceId;
      if (there && (record.status === "open" || record.activity === "starting")) continue;
      computers.delete(deviceId);
      if (there) continue;
      this.options.retire(deviceId, task);
    }
    if (computers.size === 0) this.computers.delete(task);
  }

  /**
   * Whether that close order of a task still open only ran stops handed on
   * to it: its crewmate started none of what they stop, so it hears nothing
   * of them, as when they run at the first task's own close. The close of a
   * task that ran there and left names an order of its own (`move-close`,
   * `left-close`); the plain one is the leftover rule's.
   */
  onlyHandedOn(deviceId: string, task: string, order: string): boolean {
    return order === `close:${task}` && this.followsOneOn(deviceId, task);
  }

  /** Whether a task it carries on or retries, however far back, closed on that computer. */
  private followsOneOn(deviceId: string, task: string): boolean {
    const { tasks } = this.options;
    const seen = new Set([task]);
    const back = [task];
    for (let id = back.pop(); id !== undefined; id = back.pop()) {
      const earlier = [
        ...tasks.graph.escalatedFrom(id),
        ...tasks.graph.replacedPredecessors(id).map((record) => record.id),
      ];
      for (const each of earlier) {
        if (seen.has(each)) continue;
        seen.add(each);
        const record = tasks.get(each);
        if (record?.closedReason === "superseded" && record.deviceId === deviceId) return true;
        back.push(each);
      }
    }
    return false;
  }
}
