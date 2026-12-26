import type { Card } from "@shared/cards";
import type { InboxStore } from "../storage/inboxStore";
import type { TaskGate, TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { type CrewJob, checkBackOnce, type RunningJob, timedWaitOver } from "./jobWakes";
import type { TypedWake } from "./wakes";

/** What the timed waits need of the ladder's host. */
export type TimedWaitsHost = {
  tasks: TaskService;
  inbox: InboxStore;
  hasRunningJobs?: (taskId: string) => boolean;
  oldestRunningJob?: (taskId: string) => RunningJob | undefined;
  /** The job its crewmate's words name, with its heavy run's wait (`crewJob`). */
  crewJob?: (taskId: string, now: number) => CrewJob | undefined;
  steer(taskId: string, message: TypedWake): Promise<unknown>;
};

/**
 * The end of a started task's timed wait - a crewmate's check-back or the
 * first mate's hold - and the one steer it sends. The ladder
 * (`idleLadder.ts`) calls it from its sweep and when a hold's event comes.
 */
export class TimedWaits {
  /**
   * The check-backs whose steer this process already tried, by name: one
   * that could not go records no once-name, so this keeps the sweep from
   * trying it again every tick (`DependencySteers.resumesTried`).
   */
  private readonly checkBacksTried = new Set<string>();

  constructor(
    private readonly host: TimedWaitsHost,
    private readonly decisionCardsFor: (taskId: string) => Card[],
  ) {}

  /**
   * The timed wait of a check-back whose crewmate has not heard its time
   * yet: a card held the one gate slot, and not every card's answer starts
   * a turn on this task (the first mate's or its reviewer's starts none).
   */
  checkBackGate(record: TaskRecord): TaskGate | null {
    const back = record.delivery?.checkBack;
    if (!back || this.checkBackTold(record.id, back)) return null;
    return { kind: "at-time", until: back.until, reason: back.waitingFor };
  }

  private checkBackTold(taskId: string, back: { at: number }): boolean {
    const once = checkBackOnce(taskId, back);
    return this.checkBacksTried.has(once) || this.host.inbox.woken(taskId, once);
  }

  /**
   * A timed wait on an active task is over: the gate clears and the task
   * hears it as one steer on its own lane, a bare check-back's too (INF-7775
   * part B). The wait's end opens a new idle episode, so the turn it starts
   * is the task's own, not a ladder turn.
   */
  end(taskId: string, gate: TaskGate, now: number, event?: string): void {
    this.host.tasks.placement.setGate(taskId, null);
    const back = this.host.tasks.get(taskId)?.delivery?.checkBack;
    this.steer(taskId, gate, now, {
      event,
      ...(back?.until === gate.until ? { back } : {}),
    });
  }

  /**
   * A check-back due while a captain gate holds the task (#1318): the gate
   * is one slot and the card's, so the check-back's time is read beside it
   * from `delivery.checkBack`, and its steer names the card that still
   * waits. The gate and the card stay as they are.
   */
  endCheckBackUnderCard(taskId: string, gate: TaskGate, now: number): void {
    const back = this.host.tasks.get(taskId)?.delivery?.checkBack;
    if (!back || back.until > now) return;
    const card = this.decisionCardsFor(taskId).find((entry) => entry.id === gate.ref);
    this.steer(taskId, { kind: "at-time", reason: back.waitingFor }, now, {
      back,
      captainCard: card ? { title: card.title } : {},
    });
  }

  /**
   * The one steer a timed wait ends with. A check-back's carries its name,
   * so it goes once whether its time came in the gate or beside a card's,
   * even across a restart.
   */
  private steer(
    taskId: string,
    gate: TaskGate,
    now: number,
    over: {
      event?: string | undefined;
      back?: { at: number };
      captainCard?: { title?: string };
    },
  ): void {
    if (over.back && this.checkBackTold(taskId, over.back)) return;
    const once = over.back && checkBackOnce(taskId, over.back);
    if (once) this.checkBacksTried.add(once);
    this.host.tasks.turns.endIdle(taskId);
    const job = this.host.hasRunningJobs?.(taskId)
      ? (this.host.crewJob?.(taskId, now) ?? this.host.oldestRunningJob?.(taskId))
      : undefined;
    const wake = timedWaitOver(gate, job, now, over.event, over.captainCard);
    void this.host.steer(taskId, once ? { ...wake, once } : wake).catch((caught: unknown) => {
      // No conversation to resume. With no card up the ladder reads the task
      // on its own clock; under one, the captain's answer moves it.
      console.warn("[crew] timed wait's steer not delivered:", caught);
    });
  }
}
