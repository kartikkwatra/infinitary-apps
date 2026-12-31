import { mergeEffectOf } from "@shared/cardActionEffects";
import type { Card } from "@shared/cards";
import { mergeActionsOf, ownMerge } from "@shared/mergeHeld";
import type { CardStore } from "../storage/cardStore";
import type { TaskRecord } from "../storage/taskRecords";
import { checksFollowed } from "../tasks/checksFollowed";
import { TaskService } from "../tasks/taskService";
import { JOB_BOUND_MS } from "./idleLadder";
import type { Witnesses } from "./reportSort";

/**
 * The typed fact that keeps a reworked merge card in its close-out wait
 * (INF-6241; docs/card-threads.md, "A reworked merge card"):
 *
 * - `job`: a background job of the crewmate's runs;
 * - `turn`: the crewmate's turn is running;
 * - `read`: the change has not been read since the crewmate's work ended,
 *   so a push from its shell is not known yet;
 * - `tip`: the task's working copy holds commits past the version the card
 *   shows that were never pushed (`TaskDelivery.unpushed`, INF-8206), or,
 *   on a local-only change, its committed tip read since the card's version
 *   was offered is no version the card offers (`TaskDelivery.localTip`,
 *   #483), so the captain would see the card before the version their reply
 *   asked for;
 * - `checks`: a check watch or a run watch stands on the task;
 * - `wake`: a wake waits for the crewmate on a lane that can deliver it;
 * - `blocker`: a merge that closes the task waits on another task, which can
 *   still end by itself (`blockerAhead`);
 * - `review`: an independent review of the newer version is still ahead
 *   (`reviewAhead`);
 * - `handoff`: a `blocker` or `review` stopped holding a moment ago, and the
 *   wake its end sends the crewmate may not be on the lane yet.
 *
 * The last three keep the card away until its merge can be decided, so they
 * give way when the crewmate declared that it needs the captain, and when
 * its task sits in the backlog, where only a start moves it.
 *
 * `job` and `turn` hold before the version is compared: a push may still
 * come from that work, and a read taken while it runs can miss it, so only
 * the read after that work ends decides whether the change moved. The job
 * hold ends at the background-job bound (`JOB_BOUND_MS`), as the idle
 * ladder's does: past it, a card with no newer version returns. The tip
 * hold ends at the same bound counted from the captain's reply, so a
 * crewmate that never pushes, or never shows its revised card, cannot keep
 * the card away for good.
 */
export type ReworkHold =
  | "job"
  | "turn"
  | "read"
  | "tip"
  | "checks"
  | "wake"
  | "blocker"
  | "review"
  | "handoff";

/**
 * How long a card stays away once the other task or the review it waited for
 * stopped holding it. The end is saved before the crewmate is woken about it, with git and
 * session work between the two, and a recheck can run in that gap: without
 * this the card would return there, at its old version with no Merge.
 */
export const HANDOFF_MS = 2 * 60_000;

/**
 * What holds the card, and whether the record already shows the newer
 * version with its checks watched: the timeline's note says the card waits
 * for those checks, whatever the crewmate's work holds it for meanwhile.
 * `waitedAt` is when a `blocker` or `review` was last read holding it, kept
 * through the `handoff` that follows and handed back at the next read.
 */
export type ReworkVerdict = { hold: ReworkHold; checking: boolean; waitedAt?: number };

export type ReworkHoldHost = {
  now(): number;
  tasks: Pick<TaskService, "get">;
  cardStore: Pick<CardStore, "lastAvailableOffer">;
  /** The read after the crewmate's newest turn has not finished (`CheckWatcher.afterTurnReadOwed`). */
  readOwed(record: TaskRecord): boolean;
  /** A background job of the crewmate's runs inside its bound (`IdleLadder.jobInBound`). */
  jobRunning(taskId: string): boolean;
  /** Read only at the wake step: gathering them scans cards and the inbox. */
  witnesses(
    taskId: string,
  ): Pick<Witnesses, "deliverable" | "accountHeld" | "outOfReach"> | undefined;
  /** The lane is stuck at its provider until the first mate answers. */
  stuck(taskId: string): boolean;
  /** The task's computer must be updated before it takes a turn. */
  waitsForUpdate(taskId: string): boolean;
  /** Another task the change cannot merge before can still end by itself (`blockerAhead`). */
  blockerAhead(record: TaskRecord): boolean;
  /** An independent review of the change at `head` is still ahead (`reviewAhead`). */
  reviewAhead(record: TaskRecord, head: string, since: number): boolean;
};

/**
 * What holds a crewmate's merge card back at its close-out, or undefined
 * when it returns as every other card does. Only a merge card of the task's
 * own change, under a captain's reply, is ever held: while its crewmate's
 * work or the read after it is pending, while its working copy holds
 * commits past the card's version that were never pushed or, on a
 * local-only change, a commit its card does not offer yet, then while its
 * change is at a newer version than the one the card showed and something
 * still stands between that version and a merge decision. Every fact is
 * read from the record, never from anyone's words, so a restart derives
 * the same hold; `waitedAt`, the last verdict's, is all that memory adds.
 */
export function reworkHold(
  card: Card,
  host: ReworkHoldHost,
  waitedAt?: number,
): ReworkVerdict | undefined {
  if (card.author !== "crewmate" || !card.taskId || !card.lifecycleId) return undefined;
  if (card.sentBackAt === undefined || !ownMerge(card)) return undefined;
  const record = host.tasks.get(card.taskId);
  if (!record || TaskService.isClosed(record)) return undefined;
  const delivery = record.delivery;
  if (!delivery || delivery.checkTarget) return undefined;
  // The version the stage showed the captain: a revision written since
  // reaches the stage only with the card's return.
  const shownOffer = host.cardStore.lastAvailableOffer(card.id, card.lifecycleId) ?? card.offerId;
  const offer = delivery.completionOffers?.find(
    (entry) => entry.cardId === card.id && entry.offerId === shownOffer,
  );
  if (!offer || offer.retired) return undefined;
  if (offer.destination && offer.destination.branch !== record.branch) return undefined;
  const newer = delivery.headSha !== undefined && delivery.headSha !== offer.headSha;
  const watched = checksFollowed(delivery) !== undefined || (delivery.runWatches?.length ?? 0) > 0;
  // The working copy's tip, when it is past both the card's version and the
  // pushed one: read against the pushed version the record holds now.
  const unpushed = delivery.unpushed;
  // A local change's committed tip, read since the shown version was
  // offered: held until the card's newest write offers that tip, which a
  // revision written while held does before it reaches the stage.
  const local = delivery.localTip;
  const written =
    card.offerId === shownOffer
      ? offer
      : delivery.completionOffers?.find(
          (entry) => entry.cardId === card.id && entry.offerId === card.offerId,
        );
  const localAhead =
    local !== undefined && local.at >= offer.at && local.head !== offer.headSha
      ? local.head
      : undefined;
  const now = host.now();
  const tipAhead =
    ((unpushed !== undefined &&
      unpushed.pushed === delivery.headSha &&
      unpushed.head !== offer.headSha) ||
      (localAhead !== undefined && localAhead !== written?.headSha)) &&
    now - card.sentBackAt < JOB_BOUND_MS;
  const hold = holdOf(record, newer, watched, tipAhead, host);
  if (hold) return { hold, checking: newer && watched };
  const head = localAhead ?? (newer ? delivery.headSha : undefined);
  if (head === undefined || needsCaptain(card, record)) return undefined;
  const waits =
    closesTask(card) && host.blockerAhead(record)
      ? "blocker"
      : host.reviewAhead(record, head, record.idleSince ?? card.sentBackAt)
        ? "review"
        : undefined;
  if (waits) return { hold: waits, checking: false, waitedAt: now };
  // A card already revised to that version has nothing left to wait for.
  return waitedAt !== undefined && now - waitedAt < HANDOFF_MS && written?.headSha !== head
    ? { hold: "handoff", checking: false, waitedAt }
    : undefined;
}

/**
 * Only the captain moves this change on: its crewmate declared a wait on
 * them that names this card or none, or its task sits in the backlog.
 */
function needsCaptain(card: Card, record: TaskRecord): boolean {
  const wait = record.delivery?.captainWait;
  if (wait && (wait.cardId === undefined || wait.cardId === card.id)) return true;
  return record.backlogSince != null;
}

/** Whether the card's Merge closes the task: only that merge is refused while another task blocks it. */
function closesTask(card: Card): boolean {
  return mergeActionsOf(card).some((action) => mergeEffectOf(action)?.after === "close");
}

function holdOf(
  record: TaskRecord,
  newer: boolean,
  watched: boolean,
  tipAhead: boolean,
  host: ReworkHoldHost,
): ReworkHold | undefined {
  if (host.jobRunning(record.id)) return "job";
  if (record.activity === "running") return "turn";
  if (host.readOwed(record)) return "read";
  if (tipAhead) return "tip";
  if (!newer) return undefined;
  if (watched) return "checks";
  const lane = host.witnesses(record.id);
  // A wake the lane cannot deliver holds nothing: the card returns showing
  // what it can, and the thread says what holds the crewmate.
  if (
    lane?.deliverable &&
    !lane.accountHeld &&
    !lane.outOfReach &&
    !host.stuck(record.id) &&
    !host.waitsForUpdate(record.id)
  )
    return "wake";
  return undefined;
}

/**
 * Whether a card waiting on its author is a merge card of its task's own
 * change, and whether that author posted an interim line since the captain
 * wrote (INF-8206): the idle ladder's reading of a thread under rework.
 */
export function ownMergeThread(
  card: Card | undefined,
  cardStore: Pick<CardStore, "interimSinceCaptain">,
): { interim: boolean } | undefined {
  if (!card || !ownMerge(card)) return undefined;
  return { interim: cardStore.interimSinceCaptain(card.id) };
}
