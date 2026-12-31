import { isRoutineMergeCard } from "@shared/cards";
import { saidPart } from "@shared/i18n/said";
import {
  type EffectiveTaskPolicies,
  policyEditConsequences,
  type TaskPolicyEdits,
  taskPolicyEditsSchema,
} from "@shared/taskPolicies";
import { RIGOR_WORDS } from "@shared/vocabulary";
import type { InboxStore } from "../storage/inboxStore";
import type { TaskService } from "../tasks/taskService";
import type { CardService } from "./cardService";
import type { CrewBrief } from "./crewBrief";
import type { CrewFacts } from "./crewFacts";
import type { CrewmateCards } from "./crewmateCards";
import type { CrewWatch } from "./crewWatch";
import type { IdleLadder } from "./idleLadder";
import { mergeHold } from "./mergeAuthorization";
import { notePriorityChange } from "./priorityNotice";
import type { SettleOwners } from "./settleOwners";
import type { TypedWake } from "./wakes";

interface LiveTaskNoticesHost {
  tasks: Pick<TaskService, "get" | "listLive" | "latestWithObject" | "policiesOf" | "delivery">;
  inbox: Pick<InboxStore, "woken" | "recordOnce"> & Parameters<typeof notePriorityChange>[0];
  briefs: Pick<CrewBrief, "addedGuidance" | "noteAddedWakes">;
  settling: Pick<SettleOwners, "locks" | "approvals">;
  watch: Pick<CrewWatch, "sweepTaskLane">;
  crewmateCards: Pick<CrewmateCards, "giveBackAfterPolicy" | "mergeOpenCards">;
  ladder: Pick<IdleLadder, "syncCaptainGate">;
  cards: Pick<CardService, "values" | "takeDown">;
  facts: Pick<CrewFacts, "broadcastCrewCounts">;
  isRunning(taskId: string): boolean;
  now(): number;
}

/** What the inbox keeps a policy edit's notice under once the edit is finished. */
const policyNoticeName = (revision: number) => `task-policies:${revision}`;

export class LiveTaskNotices {
  constructor(private readonly host: LiveTaskNoticesHost) {}

  /**
   * Finishes each committed policy edit a quit cut off before its crewmate's
   * notice and what follows from it were done (docs/task-record.md, "Live
   * task policies"). An edit whose name is saved was finished, and costs no
   * read of the task's history: reading every edited task's timeline here
   * held the main thread for seconds on a cold record.
   */
  recoverPolicyNotices(): void {
    for (const record of this.host.tasks.listLive()) {
      const revision = record.shape?.policies?.revision;
      if (!revision || this.host.inbox.woken(record.id, policyNoticeName(revision))) continue;
      const changes = this.host.tasks.latestWithObject(record.id, "note", "changes.policies")?.data
        ?.changes as { policies?: unknown } | undefined;
      const edits = taskPolicyEditsSchema.safeParse(changes?.policies);
      if (edits.success) this.policiesChanged(record.id, edits.data);
    }
  }

  /** Called after the atomic record edit; never dispatches or restarts work. */
  policiesChanged(
    taskId: string,
    edits: TaskPolicyEdits,
    before?: EffectiveTaskPolicies | null,
  ): string {
    const record = this.host.tasks.get(taskId);
    const policies = this.host.tasks.policiesOf(record);
    if (!record || !policies) return "";
    // Decision cards alone is no merge policy: its crewmate hears it on the
    // card the app chooses for it, and nothing here moves.
    const { decisionCards: _cards, ...merging } = edits;
    if (Object.values(merging).every((value) => value === undefined)) return "";
    const guidance = this.host.briefs.addedGuidance(taskId, before, policies);
    if (guidance.length > 0) this.host.briefs.noteAddedWakes(taskId, before, policies);
    const wake: TypedWake = {
      facts: {
        kind: "task-policies-changed",
        task: { id: taskId, key: record.key, title: record.title },
        policies,
        ...(guidance.length > 0 ? { guidance } : {}),
      },
    };
    const once = policyNoticeName(policies.revision);
    this.host.inbox.enqueue(taskId, { ...wake, once });
    // A change that cancels unsent merges ends a merge waiting for the
    // turn's end, whose intent the edit cleared, and the task's other kept
    // approvals too, and its crewmate hears which (INF-2746).
    if (
      edits.delivery !== undefined ||
      (edits.autonomy !== undefined && !policies.autonomy.value)
    ) {
      this.host.settling.locks.cancelWait(taskId, "how it merges changed");
      const ended = record.delivery?.mergeAuthorization;
      if (ended && ended.status !== "standing")
        this.host.settling.approvals.dropQueued(
          taskId,
          ended,
          saidPart("recordNoteMergeWhyPolicyChanged"),
        );
      if (edits.delivery === undefined) this.host.crewmateCards.giveBackAfterPolicy(taskId, ended);
    }
    // A native running turn hears the change now. Other sessions keep it on
    // their durable lane until work next continues, including after a quit.
    if (this.host.isRunning(taskId)) void this.host.watch.sweepTaskLane(taskId, this.host.now());
    if (edits.autonomy !== undefined && policies.autonomy.value && !mergeHold(record.delivery)) {
      // The app merges from the task's open merge cards itself (INF-2744),
      // through the same gate as a card that goes up under autonomy; the
      // first mate is not woken for it.
      this.host.crewmateCards.mergeOpenCards(taskId);
      this.host.ladder.syncCaptainGate(taskId, this.host.now());
    }
    // Care that rises asks for more before a merge, so the merge card
    // offered at the old care comes down rather than leave a Merge that
    // now fails (INF-562); the crewmate brings a new one after the work
    // the new care needs. However the captain asked: words or the card.
    const rank = { quick: 0, standard: 1, reviewed: 2 } as const;
    if (before && rank[policies.rigor.value] > rank[before.rigor.value]) {
      for (const card of this.host.cards.values()) {
        if (card.taskId !== taskId || !isRoutineMergeCard(card)) continue;
        this.host.cards.takeDown(
          card.id,
          `The captain made this task ${RIGOR_WORDS[policies.rigor.value]}.`,
        );
        if (record.delivery?.captainWait?.cardId === card.id)
          this.host.tasks.delivery.clearCaptainWait(taskId);
      }
      this.host.ladder.syncCaptainGate(taskId, this.host.now());
    }
    this.host.facts.broadcastCrewCounts();
    // Saved last: a quit before this line has the next start do the whole
    // edit again, so no kept merge approval it should end outlives it.
    this.host.inbox.recordOnce(taskId, once);
    return policyEditConsequences({
      edits,
      now: policies,
      before,
      mergeSent: this.host.settling.locks.mergeWasSent(taskId),
    });
  }

  /**
   * A started task's priority moved from `before`: its crewmate's notice, in
   * the edit's own transaction so a quit between them loses neither. Answers
   * whether one waits, for `deliverPriority` once the edit is saved.
   */
  notePriority(taskId: string, before: number): boolean {
    const record = this.host.tasks.get(taskId);
    if (record?.status !== "active") return false;
    return notePriorityChange(this.host.inbox, taskId, before, record.priority);
  }

  deliverPriority(taskId: string): void {
    void this.host.watch.sweepTaskLane(taskId, this.host.now());
  }
}
