import { type CardPlace, keepsCaptainTurn, shownToCaptain } from "@shared/cardPlace";
import { cardWord } from "@shared/cards";
import type { WorkWait } from "@shared/recovery";
import { capWithOverflow } from "../overflow";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { FirstmateAsk, TaskRecord } from "../storage/taskRecords";
import { builtOnRows } from "../tasks/taskQuery";
import { cardEmitter } from "./cardEmit";
import type { UnstartedReview } from "./carefulReview";
import { crewHoldWays, idleStallWays } from "./holds";
import { newestCard } from "./idleCardFacts";
import type { IdleLadderHost } from "./idleLadder";
import { idleNudge, type WakeNote } from "./idleWakes";
import { stoppedKeptMerge } from "./keptMergeStop";
import type { IdleTurn } from "./reportSort";
import { wakeBuiltOn } from "./reportWakes";
import { asksAbout } from "./reviewCard";
import { ownerPass, type WaitOwners } from "./waitOwner";
import type { TypedWake, WakeFacts } from "./wakes";

/**
 * The ladder's clock (docs/report-sort.md). Constants, never settings, and
 * exported so tests reason in their units: the nudge to the crewmate at ten
 * idle minutes, the wake to the Firstmate ten minutes after that, and a
 * wake counts as ignored after thirty minutes with no Firstmate action on
 * the task - the second ignored one raises the host's own card.
 */
export const STALL_WAKE_MS = 10 * 60 * 1000;
export const IDLE_WAKE_MS = 20 * 60 * 1000;
export const IDLE_IGNORED_MS = 30 * 60 * 1000;
/**
 * The wakes a crewmate's unanswered request gets (FI3-714): the report's
 * own, then two reminders, thirty minutes apart, and nothing after them.
 */
export const ASKED_WAKES = 3;

function waitingFact(waiting: WakeNote[]): { waiting?: WakeNote[] } {
  return waiting.length > 0 ? { waiting } : {};
}

/**
 * Whether the task is an internal step whose result is not a change
 * (FI3-801): its nudge asks for its answer, never the completion card its
 * brief forbids. A change step the crew started still ends on a merge card
 * (INF-4574), so it takes the ordinary nudge.
 */
function declaredStep(record: TaskRecord | undefined): boolean {
  return record?.shape?.internal_step === true && record.shape.deliverable !== "change";
}

/** Whether the task delivers an answer (INF-1732): its nudge names `finished`, never a completion card. */
function deliversAnswer(record: TaskRecord | undefined): boolean {
  return record?.shape?.deliverable === "answer";
}

/** The timeline events that are the Firstmate acting on a task (the ladder's "ignored" test). */
const FIRSTMATE_ACTS: ReadonlySet<string> = new Set([
  "steered",
  "interrupted",
  "card_raised",
  "answered",
]);

/** What the rungs need of the ladder's host. */
export type RungsHost = Pick<
  IdleLadderHost,
  | "tasks"
  | "inbox"
  | "runtime"
  | "openCards"
  | "threadsAwaitingAuthor"
  | "ownMergeCard"
  | "heldMerge"
  | "premiumCanServe"
  | "notifyOp"
  | "recordSort"
  | "steer"
>;

/**
 * The idle ladder's rungs (docs/report-sort.md, "The idle ladder"): the
 * nudge to the crewmate, the wakes to the Firstmate, the reminders of a
 * request it has not acted on, each with the facts it carries, and when the
 * host's own card is due. The ladder (`idleLadder.ts`) decides whose turn a
 * task is, climbs only when it is nobody's or the Firstmate's, and raises
 * and withdraws that card.
 */
export class IdleRungs {
  private readonly askFact = Symbol("unanswered first-mate request");

  constructor(
    private readonly host: RungsHost,
    private readonly owners: WaitOwners,
    private readonly ladder: {
      startClock: (taskId: string, now: number) => void;
      unstartedReview: (record: TaskRecord, now: number) => UnstartedReview | undefined;
      placeOf: (cardId: string) => CardPlace | undefined;
      raiseStallCard: (record: TaskRecord, nudged: boolean, now: number) => void;
    },
  ) {}

  /**
   * Its crewmate's request that the Firstmate act, while it stands
   * unanswered (FI3-714): its last report asked (`needs_firstmate`, kept
   * until its next turn starts), and the Firstmate has not acted on the
   * task since.
   */
  unansweredAsk(record: TaskRecord): LadderAsk | undefined {
    return this.host.tasks.projectedFact(record, this.askFact, () =>
      this.readUnansweredAsk(record),
    );
  }

  private readUnansweredAsk(record: TaskRecord): LadderAsk | undefined {
    const ask = this.askOf(record);
    if (!ask) return undefined;
    return this.firstmateActedSince(record, ask.at) === undefined ? ask : undefined;
  }

  /**
   * What its crewmate's last report asked of the Firstmate: its own
   * request (`needs_firstmate`), or else work it declared finished with no
   * card of its own up (INF-1428), which only the Firstmate's close ends -
   * its crewmate has nothing left to do, so nothing nudges it.
   */
  private askOf(record: TaskRecord): LadderAsk | undefined {
    const ask = record.delivery?.needsFirstmate;
    if (ask) return ask;
    const finishedAt = record.delivery?.finishedAt;
    if (finishedAt === undefined || this.ownCardAwaitsRead(record.id)) return undefined;
    return { at: finishedAt, finished: true };
  }

  /**
   * When the Firstmate first acted on a task after `since`, if it has
   * (FI3-714): an event of its own on the task's timeline - a steer, an
   * interrupt, a card, a change, a link, a close - never the `decided`
   * record each of its turns about the task leaves; or a task built on it
   * (its basis) or under it (its parent) created or started since, open or
   * closed alike, so a successor that already merged or was dropped still
   * stands as the act it was (INF-976); or a task it waits on (a `blocks`
   * link, as a report's waits_on records one) started since (INF-8303's
   * finding 2). An act before the request answers
   * no later one. What the act was is never judged, only that one took
   * effect.
   */
  private firstmateActedSince(record: TaskRecord, since: number): number | undefined {
    return this.host.tasks.firstmateActedSince(record, since);
  }

  /** A visible or put-aside card still awaits its own acknowledgement. */
  private ownCardAwaitsRead(taskId: string): boolean {
    for (const card of this.host.openCards()) {
      if (
        !asksAbout(card, taskId, this.host.tasks) ||
        cardEmitter(card.id, card.taskId ?? taskId) !== "crewmate"
      )
        continue;
      if (keepsCaptainTurn(this.ladder.placeOf(card.id))) return true;
    }
    return false;
  }

  /**
   * The Firstmate acted on a request the ladder was raising (FI3-714): its
   * reminders are moot, so the clock starts over, as a gate change restarts
   * it. Read off the record alone: the ladder's last act fell after the
   * request and before the Firstmate's first act since, so it runs once.
   */
  endAnsweredAsk(record: TaskRecord, now: number): boolean {
    const ask = this.askOf(record);
    const lastAct = record.recoveryAt;
    if (!ask || lastAct == null || lastAct < ask.at || record.idleSince == null) return false;
    const acted = this.firstmateActedSince(record, ask.at);
    if (acted === undefined || lastAct >= acted) return false;
    this.host.tasks.turns.recordRecovery(record.id, {
      rung: 0,
      count: 0,
      at: null,
      idleSince: now,
    });
    return true;
  }

  /**
   * The newest note up on a task, whoever wrote it (FI3-438): it holds no
   * turn, but what the ladder sends names it rather than claim no card is up.
   */
  private noteFor(taskId: string): WakeNote | undefined {
    const notes = [...this.host.openCards()].filter(
      (card) =>
        card.taskId === taskId &&
        cardWord(card) === "note" &&
        shownToCaptain(this.ladder.placeOf(card.id)),
    );
    const note = newestCard(notes);
    return note ? { id: note.id, title: note.title } : undefined;
  }

  /** The stall card's Nudge: the nudge, naming the newest note up on the task, as rung 1 does. */
  nudgeFor(taskId: string): TypedWake {
    const record = this.host.tasks.get(taskId);
    return idleNudge(
      false,
      this.noteFor(taskId),
      declaredStep(record),
      [],
      deliversAnswer(record),
      false,
      stoppedKeptMerge(record?.delivery),
    );
  }

  /**
   * Nobody's turn, or the Firstmate's: the durable clock decides the rung.
   * The rungs are timed from the rung before - so a clock that already ran
   * long (a job past its bound, a record older than the clock) still gets
   * its nudge, and ten minutes to answer it, before anything wakes the
   * Firstmate. A task the gate holds for a card nobody raised skips the
   * nudge - its crewmate cannot act - and is woken at the nudge's time
   * plus ten, and so is one whose crewmate reported a wait with an end
   * (INF-2600): it already said what blocks it and what ends that. A
   * restart or a sleep changes nothing: the next tick reads the same row.
   */
  climb(
    record: TaskRecord,
    runtime: { crewmate: string } | undefined,
    now: number,
    turn: Exclude<IdleTurn, "captain" | "moving">,
  ): void {
    const idleSince = record.idleSince;
    if (idleSince == null) {
      // Idle with no clock: a record from before the clock, or one a quit
      // interrupted mid-turn. Its clock starts here.
      this.ladder.startClock(record.id, now);
      return;
    }
    const rung = record.recoveryRung ?? 0;
    const count = record.recoveryCount ?? 0;
    const lastAct = record.recoveryAt;
    if (rung >= 3) return;
    if (turn === "asked") {
      this.climbAsked(record, runtime, now);
      return;
    }
    if (rung === 0 && turn !== "owed") {
      if (now - idleSince < STALL_WAKE_MS) return;
      // The nudge would only ask it again to finish or say what blocks it.
      // Skipped counts as taken, so the Firstmate's wake keeps its time; a
      // captain reply still waiting is answered first, so it is nudged.
      // Nor would it start a review whose start was refused: only the
      // Firstmate's start does, so its wake comes without one.
      if (
        turn === "nobody" &&
        (this.declaredWait(record) || this.ladder.unstartedReview(record, now) !== undefined)
      ) {
        this.host.tasks.turns.recordRecovery(record.id, { rung: 1, count: 0, at: null });
        return;
      }
      this.nudge(record, now, turn === "thread");
      return;
    }
    if (rung <= 1) {
      // Skipped (the last turn failed at the provider, or the crewmate
      // cannot act) counts as taken when due.
      const nudgedAt = (rung === 1 ? lastAct : null) ?? idleSince + STALL_WAKE_MS;
      if (now - nudgedAt < IDLE_WAKE_MS - STALL_WAKE_MS) return;
      this.wake(record, runtime, now, 1, turn);
      return;
    }
    // A wake the Firstmate has not been handed yet - its seat is paused, or
    // its lane is backing off - is not ignored: the clock runs from the
    // delivery, kept at the last tick the wake still waited. So a paused
    // seat's one card speaks for the pause, never a stall card per crewmate.
    if (this.host.inbox.holdsUndelivered(FIRSTMATE_RECIPIENT, record.id)) {
      this.host.tasks.turns.recordRecovery(record.id, { rung, count, at: now });
      return;
    }
    const since = Math.max(lastAct ?? idleSince, this.lastFirstmateActionAt(record.id));
    if (now - since < IDLE_IGNORED_MS) return;
    // The third rung reads who owns the wait (INF-15889's plan, part
    // owner-first): another owner moves it, so no card asks the captain,
    // and a wait the first mate owns only ever wakes the first mate again.
    const owner = this.owners.ownerOf(record, ownerPass(), now);
    if (owner && owner.kind !== "captain" && owner.kind !== "firstmate") return;
    if (count < 2 || owner?.kind === "firstmate") {
      this.wake(record, runtime, now, count + 1, turn, owner?.kind === "firstmate");
      return;
    }
    this.ladder.raiseStallCard(record, this.episodeNudged(record), now);
  }

  /**
   * A crewmate's request the Firstmate has not acted on (FI3-714): the
   * Firstmate's turn, and its crewmate already did its part, so nothing
   * nudges it. Work declared finished with no card of its own up asks for
   * the Firstmate's close the same way (INF-1428). The report's own wake
   * (`rule:needs-firstmate`, or `rule:finished`) was the first, so the ladder counts it as rung 2's first wake, sent when the
   * crewmate asked; from there the rung's own rules run - held while a wake
   * about the task still waits on the Firstmate's lane, and a reminder each
   * time one went thirty minutes without an act. The captain's choice of
   * 2026-10-10: two reminders and no card, since a card would only ask him
   * to send what the app sends itself; after them, the task's crew line
   * says it is stalled. An act of the Firstmate's ends it (`endAnsweredAsk`).
   */
  private climbAsked(
    record: TaskRecord,
    runtime: { crewmate: string } | undefined,
    now: number,
  ): void {
    const ask = this.askOf(record);
    if (!ask) return;
    // The ladder's own acts on this request, never an earlier rung's.
    const ours =
      (record.recoveryRung ?? 0) >= 2 && record.recoveryAt != null && record.recoveryAt >= ask.at;
    const count = ours ? (record.recoveryCount ?? 1) : 1;
    if (count >= ASKED_WAKES) return;
    const since = ours ? (record.recoveryAt ?? ask.at) : ask.at;
    if (this.host.inbox.holdsUndelivered(FIRSTMATE_RECIPIENT, record.id)) {
      this.host.tasks.turns.recordRecovery(record.id, { rung: 2, count, at: now });
      return;
    }
    if (now - since < IDLE_IGNORED_MS) return;
    this.wake(record, runtime, now, count + 1, "asked");
  }

  /**
   * The captain read a card of a crewmate that declared its work finished
   * (INF-2718): the read starts no turn for it, since nothing is left for
   * it and after an update a fresh conversation raised the closed note
   * again (INF-2662). Once no card of its own is up, the close it asks of
   * the Firstmate is woken now, as the first of the rung's wakes; the
   * reminders follow on the rung's own clock (`climbAsked`).
   */
  finishedRead(taskId: string, now: number): void {
    const record = this.host.tasks.get(taskId);
    const ask = record ? this.askOf(record) : undefined;
    if (!record || !ask || !("finished" in ask)) return;
    const runtime = this.host.runtime(taskId);
    if (runtime?.turn.busy) return;
    this.wake(record, runtime, now, 1, "asked");
  }

  /**
   * When the Firstmate last acted on a task, read from its timeline: a
   * steer, an interrupt, or a card of its own. A settle that went through
   * closes the task, so the ladder never reads it.
   */
  private lastFirstmateActionAt(taskId: string): number {
    let latest = 0;
    for (const event of this.host.tasks.timeline(taskId)) {
      if (event.actor !== "firstmate") continue;
      if (!FIRSTMATE_ACTS.has(event.kind)) continue;
      latest = Math.max(latest, event.at);
    }
    return latest;
  }

  /**
   * Rung 1: one typed steer to the crewmate, once per episode. It rides the
   * durable lane like any steer, recorded as the supervisor's own, and the
   * turn it starts continues the episode rather than ending it.
   */
  private nudge(record: TaskRecord, now: number, threadUnanswered: boolean): void {
    const note = threadUnanswered ? undefined : this.noteFor(record.id);
    const waiting = threadUnanswered ? this.host.threadsAwaitingAuthor(record.id) : [];
    const nudge = idleNudge(
      threadUnanswered,
      note,
      declaredStep(record),
      waiting,
      deliversAnswer(record),
      waiting.some((card) => this.host.ownMergeCard?.(card.id) !== undefined),
      stoppedKeptMerge(record.delivery),
    );
    this.host.tasks.turns.recordRecovery(record.id, { rung: 1, count: 0, at: now });
    this.host.recordSort(
      record.id,
      record.title,
      nudge,
      "routine",
      threadUnanswered
        ? "the captain wrote under its card and nothing will deliver an answer; nudged the crewmate."
        : `idle with nothing running, nothing queued and ${note ? "only a note" : "no card"} up; nudged the crewmate.`,
      "idle-nudge",
      () => {
        void this.host.steer(record.id, nudge).catch((caught: unknown) => {
          // The nudge could not go (no conversation to resume): the ladder
          // climbs to the Firstmate on its own clock regardless.
          console.warn("[crew] idle nudge not delivered:", caught);
        });
      },
    );
  }

  /**
   * Rung 2: a wake to the Firstmate carrying the ways out as a hold does,
   * and its one repeat when the first went ignored. A task the gate holds
   * for the captain carries the gate's own hold - the cap's ways, never a
   * stall's - because the Firstmate owes its card. The wake is typed facts
   * (`wakes.ts`); the ledger row and the served turn render the same prose.
   */
  private wake(
    record: TaskRecord,
    runtime: { crewmate: string } | undefined,
    now: number,
    count: number,
    turn: Exclude<IdleTurn, "captain" | "moving">,
    yours = false,
  ): void {
    const idleMs = now - (record.idleSince ?? now);
    const note = turn === "nobody" ? this.noteFor(record.id) : undefined;
    const nudged = turn === "nobody" || turn === "thread" ? this.episodeNudged(record) : false;
    // The wait it declared is why no nudge went (INF-2600).
    const wait = turn === "nobody" && !nudged ? this.declaredWait(record) : undefined;
    const unstarted = turn === "nobody" ? this.ladder.unstartedReview(record, now) : undefined;
    const wake =
      turn === "owed"
        ? this.owedWake(record, idleMs, count)
        : turn === "asked"
          ? this.askedWake(record, runtime, now, count)
          : this.stallWake(
              record,
              runtime,
              idleMs,
              count,
              turn === "thread",
              note,
              nudged,
              wait,
              unstarted,
              yours,
            );
    this.host.tasks.turns.recordRecovery(record.id, { rung: 2, count, at: now });
    this.host.recordSort(
      record.id,
      record.title,
      wake,
      "captain",
      turn === "asked"
        ? count >= ASKED_WAKES
          ? "the first mate has not acted on its crewmate's request since the first reminder; reminded it a last time."
          : count <= 1
            ? "its crewmate declared its work finished and the captain read its card; woke the first mate for its close."
            : "the first mate has not acted on its crewmate's request since the report that asked woke it; reminded it."
        : turn === "owed"
          ? count >= 2
            ? "the first wake about this held task went ignored; woke the first mate again."
            : "held for the captain with no card up; woke the first mate for the card."
          : count >= 2
            ? "the first wake about this idle crewmate went ignored; woke the first mate again."
            : `idle with nothing running, nothing queued and ${note ? "only a note" : "no card"} up, ${wait ? "after reporting a wait with an end, which takes no nudge" : "after a nudge"}; woke the first mate.`,
      count >= 2 ? "idle-repeat" : "idle-wake",
      () => this.host.notifyOp(wake, "agent", record.id),
    );
  }

  private stallWake(
    record: TaskRecord,
    runtime: { crewmate: string } | undefined,
    idleMs: number,
    wakes: number,
    thread: boolean,
    note: WakeNote | undefined,
    nudged: boolean,
    wait: WorkWait | undefined,
    unstartedReview: UnstartedReview | undefined,
    yours: boolean,
  ): TypedWake {
    const last = this.lastWords(record);
    const heldMerge = this.host.heldMerge?.(record);
    const facts: WakeFacts = {
      kind: "idle-stall",
      ...(heldMerge ? { heldMerge } : {}),
      task: { id: record.id, title: record.title },
      ...(runtime ? { crewmate: runtime.crewmate } : {}),
      key: record.key || record.id,
      idleMs,
      thread,
      ...(thread ? waitingFact(this.host.threadsAwaitingAuthor(record.id)) : {}),
      nudged,
      ...(wait ? { wait } : {}),
      wakes,
      ...(last ? { last } : {}),
      ...(note && note.id !== heldMerge?.heldNote ? { note } : {}),
      ...(unstartedReview ? { unstartedReview } : {}),
      ...(yours ? { yours: true as const } : {}),
    };
    return { facts, ways: idleStallWays(record.id) };
  }

  /**
   * The request again, as the crewmate put it (FI3-714): no ways out, since
   * only the Firstmate knows how to carry it out, and the report that asked.
   */
  private askedWake(
    record: TaskRecord,
    runtime: { crewmate: string } | undefined,
    now: number,
    wakes: number,
  ): TypedWake {
    const ask = this.askOf(record);
    const last = this.lastWords(record);
    const builtOn = wakeBuiltOn(builtOnRows(this.host.tasks, record.id));
    const heldMerge = ask && "request" in ask ? this.host.heldMerge?.(record) : undefined;
    const facts: WakeFacts = {
      kind: "idle-asked",
      ...(heldMerge ? { heldMerge } : {}),
      task: { id: record.id, title: record.title },
      ...(runtime ? { crewmate: runtime.crewmate } : {}),
      key: record.key || record.id,
      ...(ask && "finished" in ask ? { finished: true } : { request: ask?.request ?? "" }),
      askedMs: now - (ask?.at ?? now),
      wakes,
      ...(builtOn ? { builtOn } : {}),
      ...(last ? { last } : {}),
    };
    return { facts };
  }

  /** The reason a captain gate with no card behind it stands for. */
  private owedWake(record: TaskRecord, idleMs: number, wakes: number): TypedWake {
    const reason = record.gate?.reason;
    const facts: WakeFacts = {
      kind: "idle-owed",
      held: "captain-gate",
      task: { id: record.id, title: record.title },
      ...(reason ? { reason } : {}),
      idleMs,
      wakes,
    };
    return {
      facts,
      ways: crewHoldWays(record.id, record, undefined, this.host.premiumCanServe?.()),
    };
  }

  /**
   * The work wait its crewmate's newest report declared, when it named the
   * wait's end (INF-2600): what blocks it and what ends that are already
   * said. The next turn's report or failure replaces it, so a change since
   * - a steer, a reply, the end itself - is read off that turn, never off
   * the words.
   */
  private declaredWait(record: TaskRecord): WorkWait | undefined {
    const wait = this.standingWait(record);
    return wait?.end ? wait : undefined;
  }

  /**
   * The owner its crewmate's newest report declared outside the captain and
   * crew (`work_wait` with `outside` and an owner), while that report stands.
   */
  declaredOutside(record: TaskRecord): string | undefined {
    const wait = this.standingWait(record);
    return wait?.outside ? wait.owner : undefined;
  }

  /**
   * The work wait the newest report declared, until a later failed turn
   * replaces it. Posture reads this for every active task on each
   * presentation pass, so it reads the newest report's time and wait and the
   * newest failure's time, never a report's words or the whole timeline
   * (docs/task-record.md).
   */
  private standingWait(record: TaskRecord): WorkWait | undefined {
    const report = this.host.tasks.turns.newestReportWait(record.id);
    if (!report) return undefined;
    if ((this.host.tasks.lastFailureAt(record.id) ?? -1) > report.at) return undefined;
    return report.workWait;
  }

  /**
   * Whether this idle episode's nudge actually went out: it is skipped
   * after a provider failure, or for a wait with an end, so the rung alone
   * cannot say.
   */
  private episodeNudged(record: TaskRecord): boolean {
    const since = record.idleSince;
    if (since == null) return false;
    return this.host.tasks
      .timeline(record.id)
      .some(
        (event) => event.kind === "steered" && event.actor === "supervisor" && event.at >= since,
      );
  }

  /**
   * The newest of the task's report and its failure, capped once here: an
   * overflow spills to a file, so the capped excerpt is the fact the wake
   * carries, and every render of it names the same file.
   */
  private lastWords(
    record: TaskRecord,
  ): { kind: "report" | "failed"; excerpt: string } | undefined {
    const newest = this.host.tasks
      .timeline(record.id)
      .filter((event) => event.kind === "report" || event.kind === "failed")
      .at(-1);
    if (!newest) return undefined;
    return newest.kind === "report"
      ? { kind: "report", excerpt: capWithOverflow(newest.text, "task-report") }
      : { kind: "failed", excerpt: capWithOverflow(newest.text, "turn-error") };
  }
}

/** What a crewmate's last report asked of the Firstmate (`IdleRungs.askOf`). */
type LadderAsk = FirstmateAsk | { at: number; finished: true };
