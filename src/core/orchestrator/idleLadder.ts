import { type CardPlace, keepsCaptainTurn, ON_STACK } from "@shared/cardPlace";
import { mergeHeldOn } from "@shared/cardStanding";
import { type Card, cardWord } from "@shared/cards";
import { formatDurationShort } from "@shared/durationWords";
import { said } from "@shared/i18n/said";
import type { ProofAwaitingReader } from "@shared/liveValidation";
import { answeringAgainSaid, isSpentAllowance, providerOutageFold } from "@shared/plainProblem";
import type { KeptPutOff } from "@shared/putOff";
import type { ServedWakeOrigin } from "@shared/servedFrame";
import type { InboxStore } from "../storage/inboxStore";
import type { TaskGate, TaskRecord } from "../storage/taskRecords";
import { gateFacts, liveGate, liveGates } from "../tasks/taskHolds";
import { TaskService } from "../tasks/taskService";
import { routineRepairReviewDeferred } from "./carefulRepair";
import {
  type CarefulReviewOwed,
  type CommittedVersion,
  carefulReviewOwed,
  refusedReviewStart,
  type UnstartedReview,
} from "./carefulReview";
import { ComputerOutages } from "./computerOutages";
import { isQuietTurn, type TaskRuntime } from "./crewRuntime";
import { awayCardOf } from "./critiqueHold";
import type { HeldMergeFact } from "./heldMergeWake";
import { AccountHolds, type AccountServeability, type TaskAccount } from "./idleAccountHolds";
import { idleCardFacts, newestCard } from "./idleCardFacts";
import { DependencySteers } from "./idleDependencySteers";
import { IdlePass } from "./idlePass";
import { IDLE_IGNORED_MS, IdleRungs, STALL_WAKE_MS } from "./idleRungs";
import { raiseStallCard } from "./idleStallCard";
import { stallCardId, stallCardTitle } from "./idleStallCardNames";
import { TaskWaits } from "./idleTaskWaits";
import { TimedWaits } from "./idleTimedWaits";
import { finishedOpenOnce, finishedOpenWake, type WakeNote } from "./idleWakes";
import { JOB_BOUND_MS } from "./jobBound";
import {
  type BoundJob,
  CHECK_BACK_BOUND,
  type CrewJob,
  checkBackBoundOnce,
  checkBackBoundWake,
  checkBackPastBound,
  jobBoundOnce,
  jobBoundWake,
  type RunningJob,
} from "./jobWakes";
import { keptMergeRestsNow } from "./mergeAuthorization";
import { NextMove } from "./nextMove";
import { recoveredWake, type SpentMove, stillDownOnce, stillDownWake } from "./outageWakes";
import { crewRefusedKeyOfCard } from "./refusedAccounts";
import { type IdleRule, idleTurn, reworking, type Witnesses } from "./reportSort";
import { asksAbout, reviewedTaskOf } from "./reviewCard";
import { proofAwaitingReaderOf } from "./reviewCarry";
import { carryWaitsOn } from "./startWakes";
import { waitingGuidance } from "./waitingGuidance";
import { firstmateRepeat, ownerPass, WaitOwners } from "./waitOwner";
import type { TypedWake, WakeTask } from "./wakes";

/**
 * The idle ladder and the holds (captain-approved 2026-09-26 and the
 * primitives review's P2, docs/report-sort.md "The idle ladder",
 * docs/task-graph.md "Gates"): the one module that answers "is this task
 * moving, and whose turn is it" for every reader, and acts when the answer
 * is nobody's.
 *
 * - `witnesses(taskId, now)` gathers the typed facts once; the report's
 *   sort (`sortReport`) and the reconciler (`idleTurn`) both read them.
 * - The gate is one of them. A `captain` gate is the captain's turn while
 *   the card it names is up, and the Firstmate's while no card is (a round
 *   cap before its card); an `at-time` gate is a wait the sweep clears.
 * - The caps and every card with actions place the `captain` gate
 *   (`syncCaptainGate`); a card leaving, the captain's answer or an
 *   in-person steer release it, and a release restarts the idle clock.
 * - The ready sweep walks open rows (dispatch) and active rows (a due
 *   timed wait, or a wait on another task that closed, becomes one steer
 *   on the task's lane, never a dispatch).
 *
 * The supervisor composes it and supplies the runtime, the card stack and
 * the steer path through `IdleLadderHost`. Nothing here closes, lands or
 * discards a task.
 */

export { IDLE_IGNORED_MS, IDLE_WAKE_MS, STALL_WAKE_MS } from "./idleRungs";
export { JOB_BOUND_MS } from "./jobBound";
/** The honest retry's still-down wake (the captain's Q1 note: "can we make it 15?"). */
export const STILL_DOWN_MS = 15 * 60 * 1000;
/**
 * Finished work still open this long after its crewmate declared it gets
 * the first mate's one wake (INF-4072, finding 4; the captain started "one
 * wake for a task that reported finished and is still open an hour later").
 */
export const FINISHED_OPEN_MS = 60 * 60 * 1000;

export type { AccountServeability, TaskAccount } from "./idleAccountHolds";
export type { RunningJob } from "./jobWakes";
export { stallCardId, stallCardTitle };

/** What the ladder needs from the supervisor that composes it. */
export type IdleLadderHost = Pick<
  import("./idleDependencySteers").DependencySteersHost,
  "batchOf" | "stackDisposition" | "batchStanding"
> & {
  /** The host's one clock (the ticker's). */
  now: () => number;
  tasks: TaskService;
  inbox: InboxStore;
  /** Guidance on the task's lane a turn will serve, inside its bound (`CrewFacts.servesTurn`). */
  servesTurn(taskId: string, now: number): boolean;
  runtime(
    taskId: string,
  ):
    | Pick<
        TaskRuntime,
        | "turn"
        | "crewmate"
        | "answeredAt"
        | "failedAt"
        | "committed"
        | "workRuns"
        | "quietLook"
        | "priorityTurn"
      >
    | undefined;
  hasRunningJobs?: (taskId: string) => boolean;
  oldestRunningJob?: (taskId: string) => RunningJob | undefined;
  oldestBoundJob?: (taskId: string, now: number) => BoundJob | undefined;
  /** The job its crewmate's words name, with its heavy run's wait (`crewJob`). */
  crewJob?: (taskId: string, now: number) => CrewJob | undefined;
  /** A run of the task waits in its computer's heavy-run line (`CrewSupervisorOptions.lineRun`). */
  lineWaiting?: (taskId: string) => boolean;
  openCards(): Iterable<Card>;
  /** Where a card stands for the captain (`CardService.place`); on the stack when absent. */
  place?(id: string): CardPlace | undefined;
  heldMerge?(record: TaskRecord): HeldMergeFact | undefined;
  /** A saved marked answer waits for explicit Done even after it was read. */
  answerNoteForTask?(taskId: string): Card | undefined;
  /** The task's open cards whose captain reply waits on their author, oldest first. */
  threadsAwaitingAuthor(taskId: string): WakeNote[];
  /** A merge card of its task's own change, and whether its interim line is posted (`ownMergeThread`). */
  ownMergeCard?(cardId: string): { interim: boolean } | undefined;
  /** A review task bypasses supervision; its builder is sorted like any task (INF-1876). */
  bypassesSupervision(taskId: string): boolean;
  notifyOp(wake: TypedWake, origin: ServedWakeOrigin, taskId?: string): void;
  premiumCanServe?: () => boolean;
  /**
   * One ledger row per act, with its effect in the same transaction: the
   * wake it sent, typed, or the line that records what went up instead.
   */
  recordSort(
    taskId: string,
    title: string,
    wake: string | TypedWake,
    verdict: "routine" | "captain",
    reason: string,
    rule: IdleRule,
    effect: () => void,
  ): void;
  /** The supervisor's own steer on the task's durable lane (actor supervisor). */
  steer(taskId: string, message: TypedWake): Promise<unknown>;
  raiseCard(card: Card): void;
  withdrawCard(id: string, resolution: string): void;
  /** Whether a captain reply on an open card still waits for its answer. */
  answerOwed(cardId: string): boolean;
  /** The ready sweep's effects: a queued start, a dead wait's wake, containers, counts. */
  dispatchQueuedTask(taskId: string): Promise<unknown>;
  /** Accounts' serveability; absent = every account serves (no cut-off watch). */
  serveability?: AccountServeability;
  /**
   * The account a task on a computer that runs work is served by there, as
   * `serveability` keys it (`CrewMachines.accountOf`); absent = none is.
   */
  placedAccount?: (deviceId: string, taskId: string) => string | undefined;
  /**
   * What the first mate's `unstick` move would do now with a started task a
   * spent allowance holds, for the cut-off's wake; absent = the wake names
   * no move.
   */
  spentMove?: (taskId: string) => Promise<SpentMove>;
  /** The crew is shut down, so a wake still being planned is not sent; absent = never. */
  disposed?: () => boolean;
  /**
   * The task runs on a computer that runs work, out of reach or back and not
   * yet caught up: its turn goes on there, unseen here. Absent = every task
   * runs here.
   */
  outOfReach?: (taskId: string) => boolean;
  /**
   * The task's computer must be updated before it takes a turn
   * (`CrewUpdates.waitsForUpdateThere`): its lane waits for that, not for
   * its provider. Absent = no task waits so.
   */
  waitsForUpdate?: (taskId: string) => boolean;
  /** Deliver a task lane's due rows now, resuming the task when no runtime holds it. */
  deliverLane(taskId: string): void;
  /**
   * End an idle builder's conversation while its approved change rests
   * (`CrewSessions.restBuilder`); false when it stays open. Absent = none ends.
   */
  restBuilder?: (taskId: string) => Promise<boolean>;
  /**
   * The account a cut-off held a task on serves again: the sign-in card its
   * turn raised comes down, since nothing is left to sign in to. Absent =
   * no card is raised for one.
   */
  accountBack?: (taskId: string) => void;
  quotaGateCleared?: (
    ref: string,
    deviceId: string | null,
    taskId: string,
  ) => boolean | Promise<boolean>;
  /**
   * An Automatic task held on its own level's reset, which a computer other
   * than this one may end first: only its choice reads that, so the sweep
   * asks it again whatever this computer's quota says. Absent = none is.
   */
  heldOnItsLevel?: (record: TaskRecord) => boolean;
  wakeDeadGate(record: TaskRecord, dead: TaskRecord): void;
  /**
   * Whether the first mate has not yet finished a turn on this task's close:
   * its news still on the first mate's lane, or it closed in the turn still
   * running. Absent = every close is handled.
   */
  closeUnhandled?(taskId: string): boolean;
  /** Tell the first mate once of each approved plan whose chain was never filed; absent = none is told. */
  remindUnfiledPlans?(): void;
  completeContainers(): void;
  broadcastCrewCounts(): void;
  /** The host watches the task's checks for it (`./checkWatch.ts`); absent = nothing is watched. */
  checksWatched?: (record: TaskRecord) => boolean;
  /**
   * The task's browser is in the captain's hands (docs/task-browser.md,
   * "Taking control"); absent = no task has a browser.
   */
  browserWithCaptain?: (taskId: string) => boolean;
  /**
   * The captain's put-off on this task ("Not until…", INF-3846 piece 3)
   * still holding the task (`PutOffs.witness`): `word` when every one waits
   * for their word, else `wait`. Absent or undefined = none holds it.
   */
  putOff?: (taskId: string) => "wait" | "word" | undefined;
  /**
   * The tasks this task's put-offs wait to close, which count as its waits
   * (`waitsOnUnstarted`): one nobody has started is the first mate's to start.
   */
  putOffAwaits?: (taskId: string) => TaskRecord[];
  /** Whether this closed card is put off, so the row its click left stays open. */
  cardPutOff?: (cardId: string) => boolean;
  /**
   * Every put-off that belongs to a task, in one read (`PutOffs.onTasks`):
   * the next-move check reads it once a pass. Absent = none is kept.
   */
  putOffsOnTasks?: () => (KeptPutOff & { task: string })[];
  /** The cards put off now (`PutOffs.cards`). Absent = none is kept. */
  putOffCards?: () => Card[];
};

export class IdleLadder {
  /** What each task waits on that is another task, and what waits on it (`idleTaskWaits.ts`). */
  readonly taskWaits: TaskWaits;

  private readonly steers: DependencySteers;

  private readonly timedWaits: TimedWaits;

  /** Begun work's parts that wait for a start (INF-3846 piece 2). */
  private readonly nextMove: NextMove;
  /** Who owns each task's wait (`WaitOwners`), read by the next-move check and the third rung. */
  readonly owners: WaitOwners;

  /** The nudge, the wakes, the reminders and when the stall card is due (`idleRungs.ts`). */
  readonly rungs: IdleRungs;

  private readonly accountHolds: AccountHolds;

  /** One wake per computer for a lost connection to the provider; the turns record it, the ladder reads it. */
  readonly computerOutages = new ComputerOutages();

  /** The pass over every live task (`idlePass.ts`). */
  private readonly pass: IdlePass;

  constructor(private readonly host: IdleLadderHost) {
    this.taskWaits = new TaskWaits(host);
    this.owners = new WaitOwners(
      host,
      (taskId, now) => this.jobInBound(taskId, now),
      (record, now) => this.timerPastBound(record, now),
    );
    this.nextMove = new NextMove(host, this.owners, STALL_WAKE_MS, IDLE_IGNORED_MS);
    this.steers = new DependencySteers(host, (record) => this.taskWaits.liveWaits(record));
    this.timedWaits = new TimedWaits(host, (taskId) => this.decisionCardsFor(taskId));
    this.accountHolds = new AccountHolds(host);
    this.pass = new IdlePass(host, this.nextMove, {
      checkCutOffs: () => this.checkCutOffs(),
      reconcileTask: (taskId, now) => this.reconcileIdleTask(taskId, now),
    });
    this.rungs = new IdleRungs(host, this.owners, {
      startClock: (taskId, now) => this.pass.startClock(taskId, now),
      unstartedReview: (record, now) => this.unstartedReview(record, now),
      placeOf: (cardId) => this.placeOf(cardId),
      raiseStallCard: (record, nudged, now) => raiseStallCard(host, record, nudged, now),
    });
  }

  heldMerge(record: TaskRecord | undefined): HeldMergeFact | undefined {
    return record && this.host.heldMerge?.(record);
  }

  /**
   * The witness set for a task (docs/report-sort.md): gathered here once, so
   * the report's sort and the reconciler read the same facts the same way.
   * Cards are read by task, never by id; guidance is what its lane holds that
   * a turn would serve, inside its bound (`CrewFacts.servesTurn`); a job
   * counts inside its bound. `committed` is the version a replayed report
   * was made at, which no runtime holds after a quit.
   */
  witnesses(
    taskId: string,
    now: number,
    reportingWait?: boolean,
    committed?: CommittedVersion,
  ): Witnesses {
    const record = this.host.tasks.get(taskId);
    const { decision, continuation } = liveGates(record);
    const finished = record?.delivery?.finishedAt !== undefined;
    const waitingOnCaptain = reportingWait ?? Boolean(record?.delivery?.captainWait);
    const screen = idleCardFacts(
      this.host.openCards(),
      (id) => this.placeOf(id),
      this.host.tasks,
      taskId,
      decision?.ref,
      waitingOnCaptain,
      finished,
      awayCardOf(this.host.tasks, record, now),
    );
    const answerReady = this.host.answerNoteForTask?.(taskId) !== undefined;
    const putOff = this.host.putOff?.(taskId);
    // A wait its crewmate declared is the captain's turn while a card of
    // the task is on their stack or they put it aside. With no card up he has
    // nothing to answer, so its gate is a card the Firstmate owes (INF-11).
    const captainWait = waitingOnCaptain && screen.any;
    // A browser in the captain's hands wakes its crewmate when he returns it.
    const browserWithCaptain = this.host.browserWithCaptain?.(taskId) === true;
    // Finished work with its own card still up waits on the captain.
    // An ordinary read can start its author's next turn; aside and saved-
    // answer reads cannot. A marked saved answer waits for explicit Done.
    const finishedCardUp = finished && screen.own;
    const { proofUnread, carefulUnreviewed, unstartedReview } = this.reviewHolds(
      record,
      now,
      committed,
    );
    const waiting = this.host.threadsAwaitingAuthor(taskId);
    return {
      threadAwaitingAuthor: waiting.length > 0,
      ...(reworking(waiting, this.host.ownMergeCard) ? { threadReworking: true } : {}),
      decisionCardOpen: screen.decision || captainWait || browserWithCaptain,
      ...(screen.decision && !screen.asks && !captainWait && !browserWithCaptain
        ? { mergeHeldOnly: true }
        : {}),
      ...(screen.aside ? { captainAside: true } : {}),
      captainWait,
      answerReady,
      finishedCardUp,
      // With no card of its own up, only the Firstmate's close is left
      // (INF-1428): never a nudge for a crewmate with nothing left to do.
      finishedNoCard: finished && !finishedCardUp,
      browserWithCaptain,
      askedFirstmate: record ? this.rungs.unansweredAsk(record) !== undefined : false,
      captainGateOwed: decision !== null && !screen.decision && !captainWait && !answerReady,
      deliverable:
        this.host.runtime(taskId)?.turn.stage !== "stopped" && this.host.servesTurn(taskId, now),
      jobsRunning: this.jobInBound(taskId, now),
      pendingSettle: Boolean(record?.pendingSettle),
      // A due one is the sweep's, on this same tick: counting it until then
      // keeps the nudge and the wait's own steer from both going out. A
      // check-back with nothing running counts only inside its bound.
      timedWait: continuation !== null && !(record && this.timerPastBound(record, now)),
      checksWatched: record ? this.host.checksWatched?.(record) === true : false,
      mergeInLine: record ? keptMergeRestsNow(record, this.host.tasks.graph) : false,
      accountHeld: record ? this.cutOffHolds(record) : false,
      outOfReach: this.host.outOfReach?.(taskId) === true,
      ...(record ? this.taskWaits.waitWitnesses(record) : { waitsOnUnstarted: false }),
      reviewOpen: record ? this.reviewOpen(record) : false,
      ...(proofUnread ? { proofUnread } : {}),
      ...(carefulUnreviewed ? { carefulUnreviewed } : {}),
      ...(unstartedReview ? { unstartedReview } : {}),
      inBacklog: record?.status === "active" && record.backlogSince != null,
      ...(putOff ? { putOff } : {}),
    };
  }

  /**
   * A delivery child still has a turn to run. An idle reviewer has handed
   * work back to its builder, including proof after a code pass: keeping
   * that reader open is not evidence that the builder is moving, and
   * neither is a turn that leaves the reviewer as it was, such as a quiet look.
   */
  private reviewOpen(record: TaskRecord): boolean {
    return this.host.tasks.graph
      .openChildren(record.id)
      .some(
        (child) =>
          TaskService.isDeliveryChild(child) &&
          !TaskService.isClosed(child) &&
          child.activity !== "idle" &&
          !this.turnIsQuiet(child.id) &&
          refusedReviewStart(child) === undefined,
      );
  }

  private turnIsQuiet(taskId: string): boolean {
    const runtime = this.host.runtime(taskId);
    return runtime !== undefined && isQuietTurn(runtime);
  }

  reviewHolds(record: TaskRecord | undefined, now: number, committed?: CommittedVersion) {
    const proofUnread = record ? this.proofUnread(record) : undefined;
    const carefulUnreviewed = record ? this.carefulUnreviewed(record, committed) : undefined;
    const unstartedReview =
      record && (proofUnread || carefulUnreviewed) ? this.unstartedReview(record, now) : undefined;
    // Unread proof needs the reviewer even while the builder still has a job running.
    const reviewHeld = Boolean(
      carefulUnreviewed && !proofUnread && record && this.host.runtime(record.id)?.workRuns,
    );
    return { proofUnread, carefulUnreviewed, unstartedReview, reviewHeld };
  }

  /**
   * Recorded proof no review is open to read (INF-6536 finding 3): any
   * open review reads it, an idle one kept for the proof read included.
   * A review's own record holds no proof of its own. The report's sort and
   * the crew status read it.
   */
  proofUnread(record: TaskRecord): ProofAwaitingReader | undefined {
    if (record.shape?.kind === "review") return undefined;
    if (this.reviewReading(record)) return undefined;
    const proof = proofAwaitingReaderOf(record.delivery);
    return proof && !routineRepairReviewDeferred(record, proof.head) ? proof : undefined;
  }

  /**
   * Any review of the task still open, an idle one included. One whose
   * start was refused reads nothing and nothing retries it, so it is not
   * one (`refusedReviewStart`): its wait would otherwise hide the review
   * owed for as long as nobody looks.
   */
  private reviewReading(record: TaskRecord): boolean {
    return this.host.tasks.graph
      .openChildren(record.id)
      .some(
        (child) =>
          child.shape?.kind === "review" &&
          !TaskService.isClosed(child) &&
          refusedReviewStart(child) === undefined,
      );
  }

  /**
   * The task's newest review whose start was refused, with its newest
   * reason and how long it has waited since its first could-not-start line:
   * a later refused try keeps the same wait. With no such line kept it
   * waits from its record's last change.
   */
  unstartedReview(record: TaskRecord, now: number): UnstartedReview | undefined {
    const refused = this.host.tasks.graph
      .openChildren(record.id)
      .flatMap((child) => {
        const reason = refusedReviewStart(child);
        return reason === undefined ? [] : [{ child, reason }];
      })
      .sort((a, b) => b.child.createdAt - a.child.createdAt)[0];
    if (!refused) return undefined;
    const { child, reason } = refused;
    let refusedAt: number | undefined;
    for (const event of this.host.tasks.timeline(child.id)) {
      const data = event.data as { startNotice?: unknown } | null | undefined;
      if (event.kind === "status" && data?.startNotice !== undefined)
        refusedAt = Math.min(refusedAt ?? event.at, event.at);
    }
    const since = refusedAt ?? child.updatedAt;
    return { key: child.key || child.id, reason, waitedMs: Math.max(0, now - since) };
  }

  /**
   * Careful work committed at the version its last report read, with no
   * review open and no pass covering it (INF-7116 fix 3; `carefulReviewOwed`).
   * The report's sort and the crew status read it.
   */
  carefulUnreviewed(
    record: TaskRecord,
    committed = this.host.runtime(record.id)?.committed,
  ): CarefulReviewOwed | undefined {
    if (committed && routineRepairReviewDeferred(record, committed.head)) return undefined;
    return carefulReviewOwed({
      rigor: this.host.tasks.policiesOf(record)?.rigor.value,
      kind: record.shape?.kind,
      committed,
      reviewOpen: this.reviewReading(record),
      reviewStartedAt: () =>
        this.host.tasks.graph
          .children(record.id)
          .filter(
            (child) => child.shape?.kind === "review" && refusedReviewStart(child) === undefined,
          )
          .reduce<number | undefined>(
            (latest, child) => Math.max(latest ?? 0, child.createdAt),
            undefined,
          ),
      delivery: record.delivery,
    });
  }

  /** Its crewmate's own check-back stood past its bound (`checkBackPastBound`). */
  private timerPastBound(record: TaskRecord, now: number): boolean {
    const running = this.host.hasRunningJobs?.(record.id) === true;
    return checkBackPastBound(record, running, now, JOB_BOUND_MS);
  }

  /**
   * The open cards with actions about a task, whoever wrote them
   * (`cardWord`): its own, and its reviewer's question card (INF-5004).
   */
  private decisionCardsFor(taskId: string): Card[] {
    return [...this.host.openCards()].filter(
      (card) => asksAbout(card, taskId, this.host.tasks) && cardWord(card) === "decision",
    );
  }

  private placeOf(id: string): CardPlace | undefined {
    return this.host.place ? this.host.place(id) : ON_STACK;
  }

  private cardOpen(id: string): boolean {
    for (const card of this.host.openCards()) if (card.id === id) return true;
    return false;
  }

  /**
   * The open cards that ask the captain something they can act on, by each task they ask about:
   * the card's own, and those a first mate's card names in `related`. A card put off with
   * "Not until" is off the stack and still asks: it comes back at its moment.
   */
  openQuestions(): Map<string, string[]> {
    const { tasks } = this.host;
    const asked = new Map<string, string[]>();
    const up = [...this.host.openCards()].filter((card) => keepsCaptainTurn(this.placeOf(card.id)));
    for (const card of [...up, ...(this.host.putOffCards?.() ?? [])]) {
      if (cardWord(card) !== "decision" || mergeHeldOn(card)) continue;
      const about = new Set([
        ...(card.taskId ? [card.taskId] : []),
        ...(card.author === "firstmate" ? tasks.capture.cardRelated(card.id) : []),
        ...tasks.listedTasks.of(card.id),
      ]);
      const reviewed = reviewedTaskOf(card, tasks);
      if (reviewed) about.add(reviewed);
      for (const id of about) asked.set(id, [...(asked.get(id) ?? []), card.id]);
    }
    return asked;
  }

  /** A background job of the task runs inside its bound (`JOB_BOUND_MS`). */
  jobInBound(taskId: string, now: number): boolean {
    if (this.host.hasRunningJobs?.(taskId) !== true) return false;
    const job = this.host.oldestBoundJob?.(taskId, now) ?? this.host.oldestRunningJob?.(taskId);
    return !job || now - job.startedAt < JOB_BOUND_MS;
  }

  /**
   * The idle reconciler (captain-approved 2026-09-26; docs/report-sort.md,
   * "The idle ladder"): the one supervisor of every idle crewmate, whatever
   * situation left it idle. The tick, every idle boundary and the boot
   * sweep run it over every live idle record, with or without a runtime,
   * and it reads the witnesses in the whose-turn rule's order (`idleTurn`):
   * the captain wrote last and nothing will answer him, its crewmate's
   * request waits on the Firstmate, a card is up, the task is moving, the
   * gate holds it for a card nobody raised yet, or nobody's turn - and only
   * the request, the gate and nobody's turn read the durable clock.
   *
   * The only trigger is the absence of a witness, never the name of a
   * situation. Nothing here closes, lands or discards anything.
   */
  reconcileIdle(now: number): void {
    this.pass.run(now);
  }

  /** The boot sweep's pass: the same, a page of tasks per turn of the main thread. */
  reconcileIdleInTurns(now: () => number, nextTurn: () => Promise<void>): Promise<void> {
    return this.pass.runInTurns(now, nextTurn);
  }

  reconcileIdleTask(taskId: string, now: number): void {
    let record = this.host.tasks.get(taskId);
    if (!record || TaskService.isClosed(record) || record.kind !== "work") return;
    // A review task bypasses supervision, as the sort does.
    if (this.host.bypassesSupervision(taskId)) return;
    this.checkStillDown(record, now);
    const runtime = this.host.runtime(taskId);
    if (runtime ? runtime.turn.busy : !TaskService.isResumable(record)) return;
    const witnesses = this.witnesses(taskId, now);
    this.checkFinishedOpen(record, witnesses, now);
    if (this.timedWaits.askAboutJob(record, witnesses, now)) return;
    const turn = idleTurn(witnesses);
    if (turn !== "asked" && this.rungs.endAnsweredAsk(record, now)) {
      record = this.host.tasks.get(taskId) ?? record;
    }
    // A check-back later than the job's bound never silences the bound,
    // which stays the backstop (INF-1244).
    if (turn === "moving" && witnesses.timedWait) this.checkJobBound(record, now);
    // An approved change that rests ends its builder's conversation here, at the turn's end or the
    // first tick after the click (INF-10951); it ends synchronously when it ends at all.
    if (turn === "moving" && witnesses.mergeInLine && runtime) void this.host.restBuilder?.(taskId);
    // Told when the nudge would have come, only while a conversation is still open: a quick line
    // costs its crewmate no turn, and a rested one hears nothing.
    if (
      turn === "moving" &&
      witnesses.mergeInLine &&
      this.host.runtime(taskId) !== undefined &&
      record.idleSince != null &&
      now - record.idleSince >= STALL_WAKE_MS
    )
      this.steers.tellMergeLine(record);
    if (turn === "captain" || turn === "moving") return;
    if (turn !== "thread") {
      this.checkJobBound(record, now);
      this.checkCheckBackBound(record, now);
    }
    this.rungs.climb(record, runtime, now, turn);
  }

  /**
   * The standing line an open idle episode puts on a task's crew entry
   * (`stalled 1h 20m · 2 wakes`) once the ladder has acted, while the turn
   * is nobody's - so every captain turn sees it, not only the wake.
   */
  stalledFact(
    record: TaskRecord,
    now: number,
    stalled = this.stalledSince(record, now),
  ): string | undefined {
    if (!stalled) return undefined;
    return `stalled ${formatDurationShort(now - stalled.since)} · ${stalled.wakes} wake${stalled.wakes === 1 ? "" : "s"}`;
  }

  /** The same stall as the time it began and its wakes (INF-1712). */
  stalledSince(record: TaskRecord, now: number): { since: number; wakes: number } | undefined {
    if (record.idleSince == null || record.recoveryAt == null) return undefined;
    // A started task in the backlog waits for a Start; it is not stalled (INF-2062).
    if (record.backlogSince != null) return undefined;
    const runtime = this.host.runtime(record.id);
    if (runtime?.turn.busy) return undefined;
    // A request the Firstmate left unanswered stalls it once the ladder has
    // raised it again, whatever card is up (FI3-714).
    const witnesses = this.witnesses(record.id, now);
    const held =
      idleTurn(witnesses) === "asked"
        ? (record.recoveryCount ?? 0) < 2
        : witnesses.decisionCardOpen ||
          // An approved change waiting in a line is not stalled (INF-4497 finding 2).
          witnesses.mergeInLine === true ||
          (witnesses.putOff !== undefined && !witnesses.waitsOnUnstarted) ||
          (witnesses.waitsOnStopped === true && !witnesses.captainGateOwed) ||
          witnesses.finishedCardUp === true ||
          witnesses.finishedNoCard === true;
    if ((record.recoveryRung ?? 0) < 3 && held) return undefined;
    const count = record.recoveryCount ?? 0;
    return { since: record.idleSince, wakes: count };
  }

  /**
   * A running background job is proof of life for as long as a turn may
   * run (the captain's Q9) and no longer: past the bound, one wake names
   * the job, and the job stops counting so the ladder can climb. Nothing
   * kills it - the bound demands inspection, never an automatic kill. Once
   * per job: the wake names the job (`once`), and the inbox remembers it
   * durably.
   */
  private checkJobBound(record: TaskRecord, now: number): void {
    if (this.host.hasRunningJobs?.(record.id) !== true) return;
    // While a run of the task waits in its line, any job past the bound is
    // usually the shell or client job wrapping that run: the line's wake tells
    // it, and only when the task can move (`LineWait`). The bound still ends
    // the count as moving (`jobInBound`).
    if (this.host.lineWaiting?.(record.id) === true) return;
    const job =
      this.host.oldestBoundJob?.(record.id, now) ?? this.host.oldestRunningJob?.(record.id);
    if (!job || now - job.startedAt < JOB_BOUND_MS) return;
    if (this.host.inbox.woken(record.id, jobBoundOnce(job))) return;
    const wake = jobBoundWake(record, job, now);
    this.host.recordSort(
      record.id,
      record.title,
      wake,
      "captain",
      "a background job ran past its bound, so it no longer counts as the task moving.",
      "job-bound",
      () => this.host.notifyOp(wake, "agent", record.id),
    );
  }

  /** A check-back past its bound gets one wake, once, as a job past its bound does. */
  private checkCheckBackBound(record: TaskRecord, now: number): void {
    const back = record.delivery?.checkBack;
    if (!back || !this.timerPastBound(record, now)) return;
    if (this.host.inbox.woken(record.id, checkBackBoundOnce(record.id, back))) return;
    const wake = checkBackBoundWake(record, back, now);
    const notify = () => this.host.notifyOp(wake, "agent", record.id);
    this.host.recordSort(
      record.id,
      record.title,
      wake,
      "captain",
      CHECK_BACK_BOUND,
      "job-bound",
      notify,
    );
  }

  /**
   * Finished work still open an hour after its crewmate declared it
   * (INF-4072, finding 4): once the first mate acted on it, its close
   * reminders end (`IdleRungs.endAnsweredAsk`), and nothing else would ever say it
   * again. One wake per finish names how long it has stood and the
   * messages still waiting for its crewmate, which hold the first mate's
   * own close. A card of the task up, a settle under way, a put-off or a
   * stay in the backlog is someone's turn already, and while the first
   * mate has not acted the close reminders speak for it.
   */
  private checkFinishedOpen(record: TaskRecord, witnesses: Witnesses, now: number): void {
    const finishedAt = record.delivery?.finishedAt;
    if (finishedAt === undefined || now - finishedAt < FINISHED_OPEN_MS) return;
    if (
      witnesses.inBacklog ||
      witnesses.decisionCardOpen ||
      witnesses.finishedCardUp ||
      witnesses.pendingSettle ||
      witnesses.putOff !== undefined ||
      witnesses.askedFirstmate
    )
      return;
    if (this.host.inbox.woken(record.id, finishedOpenOnce(finishedAt))) return;
    this.host.notifyOp(
      finishedOpenWake(
        { id: record.id, title: record.title, key: record.key || record.id },
        finishedAt,
        waitingGuidance(this.host.inbox, record.id, now),
        now,
      ),
      "agent",
      record.id,
    );
  }

  /**
   * The honest retry's one wake in the middle of an outage (the captain's
   * Q1): the task's guidance has been failing at the provider for fifteen
   * minutes. Once per outage - the wake names the outage by when it began
   * (`once`), and the inbox remembers it durably, so a restart does not say
   * it again. The recovered wake is `endOutage`'s. A lane whose model has
   * answered since its last failure is not still down, though its outage
   * ends only when that turn does: a retry that is working now, such as
   * one its computer took up again after a quit there, says nothing.
   */
  private checkStillDown(record: TaskRecord, now: number): void {
    // A lane a cut-off holds is the account's wait, and the account's wakes
    // speak for it (`checkCutOffs`); a lane whose computer is out of reach
    // waits for that computer, as one waits whose computer must be updated
    // first. The outage itself stays as it was.
    if (
      this.cutOffHolds(record) ||
      this.host.outOfReach?.(record.id) === true ||
      this.host.waitsForUpdate?.(record.id) === true
    )
      return;
    // A lane stuck at its provider was told once, with its ways out.
    if (this.host.inbox.holds.stuck(record.id)) return;
    // A lane waiting on its computer's lost connection: another task's wake speaks for it.
    if (this.computerOutages.quiet(record.id)) return;
    const outage = this.host.inbox.holds.outage(record.id);
    if (outage.failures === 0 || outage.since === null) return;
    if (now - outage.since < STILL_DOWN_MS) return;
    if (this.host.inbox.woken(record.id, stillDownOnce(outage.since))) return;
    // A spent allowance waits for its reset, as the outage's first wake said:
    // still failing fifteen minutes in is nothing new (outside issue #2037).
    const failure = this.host.tasks.turns.lastFailure(record.id);
    if (failure && isSpentAllowance(failure.error, failure.typed)) return;
    const runtime = this.host.runtime(record.id);
    if (
      runtime?.answeredAt !== undefined &&
      runtime.answeredAt > Math.max(runtime.failedAt ?? 0, outage.since)
    )
      return;
    const crewmate = runtime?.crewmate;
    this.host.notifyOp(
      stillDownWake(
        { ...record, ...(crewmate ? { crewmate } : {}) },
        { since: outage.since, failures: outage.failures },
        now,
      ),
      "agent",
      record.id,
    );
  }

  /**
   * The provider answered on a lane that was failing: every row still
   * backing off is due now, and after two or more failures the Firstmate
   * hears that it recovered - unless `spokenFor`, when its computer's
   * connection-back wake already named it.
   */
  endOutage(
    task: { id: string; title: string; crewmate: string },
    failures: number,
    since: number | null = null,
    spokenFor = false,
  ): void {
    this.host.inbox.holds.endOutage(task.id);
    if (since !== null)
      this.host.tasks.note(task.id, answeringAgainSaid(failures), {
        news: false,
        feed: true,
        data: { feedLine: true, feedOnce: providerOutageFold(since) },
      });
    if (failures < 2 || spokenFor) return;
    this.host.notifyOp(recoveredWake(task, failures), "agent", task.id);
  }

  /**
   * The account holds (`AccountHolds`, docs/inbox.md "A lane on a withheld
   * account"): the sort, crew delivery and the turns read them through the
   * ladder.
   */
  cutOffHolds(record: TaskAccount): boolean {
    return this.accountHolds.cutOffHolds(record);
  }

  heldBy(record: TaskAccount): ReturnType<AccountHolds["heldBy"]> {
    return this.accountHolds.heldBy(record);
  }

  checkCutOffs(): void {
    this.accountHolds.checkCutOffs();
    this.withdrawEndedCrewHolds();
  }

  /**
   * A crew hold's card names a refused cut-off; once none stands on its
   * account - the card's Resume, the seat's own try-again, a new sign-in, a
   * new client, or the account removed - the card says something no longer
   * so, and comes down. An account not known yet is neither.
   */
  private withdrawEndedCrewHolds(): void {
    const serveability = this.host.serveability;
    if (!serveability) return;
    for (const card of [...this.host.openCards()]) {
      const accountKey = crewRefusedKeyOfCard(card.id);
      if (accountKey === undefined || serveability.known?.(accountKey) === false) continue;
      if (serveability.cutOff(accountKey)?.class === "refused") continue;
      this.host.withdrawCard(card.id, "hold-ended");
    }
  }

  accountOf(taskId: string): string | undefined {
    return this.accountHolds.accountOf(taskId);
  }

  tasksOnAccount(accountId: string): WakeTask[] {
    return this.accountHolds.tasksOnAccount(accountId);
  }

  /**
   * The task moved on its own: its stall card, if the host raised one, is
   * moot - unless the captain replied under it and the first mate's answer
   * has not landed yet (INF-1670): it stays up until that answer arrives.
   */
  withdrawStallCard(taskId: string): void {
    const id = stallCardId(taskId);
    if (!this.cardOpen(id) || this.host.answerOwed(id)) return;
    this.host.withdrawCard(id, "moved");
  }

  /**
   * Keep an active task's `captain` gate true to what holds it (the owner's
   * call 3 on the primitives review; docs/task-graph.md "Gates"): the card
   * with actions that is up on it - the one the gate already names while it
   * stays up, else the newest - or, with no card, an answer note waiting to
   * be read, or else a wait on the captain its crewmate declared in its
   * report (ref the card it named, its reason the crewmate's; FI3-435).
   * With none of them there is no captain gate. Every card placement and
   * departure and answer runs this, and the sweep runs it on every active
   * row to heal a crash between two writes. A change on an idle record is an
   * act on it - a card the captain answered or closed - so the idle clock restarts there:
   * the first rung acts ten minutes after the close, not on the next tick.
   * Rung 3 stays terminal. A timed wait is left to the sweep, and a gate
   * leaving over a check-back still owed gives the slot back to its time.
   */
  syncCaptainGate(taskId: string, now: number): void {
    const record = this.host.tasks.get(taskId);
    if (record?.status !== "active" || record.kind !== "work") return;
    const want = this.captainGateFor(record);
    if (sameGate(want, liveGates(record).decision)) return;
    this.host.tasks.placement.setGate(taskId, want ?? this.timedWaits.checkBackGate(record));
    this.restartClock(record, now);
  }

  private captainGateFor(record: TaskRecord): TaskGate | null {
    const cards = this.decisionCardsFor(record.id);
    const held = liveGates(record).decision?.ref;
    const card = cards.find((entry) => entry.id === held) ?? newestCard(cards);
    if (card) return { kind: "captain", ref: card.id };
    const answer = this.host.answerNoteForTask?.(record.id);
    if (answer) return { kind: "captain", ref: answer.id, reason: "Read the answer or mark Done" };
    const wait = record.delivery?.captainWait;
    if (wait)
      return { kind: "captain", ...(wait.cardId ? { ref: wait.cardId } : {}), reason: wait.reason };
    return null;
  }

  private restartClock(record: TaskRecord, now: number): void {
    if (record.idleSince == null || (record.recoveryRung ?? 0) >= 3) return;
    this.host.tasks.turns.recordRecovery(record.id, {
      rung: 0,
      count: 0,
      at: null,
      idleSince: now,
    });
  }

  /**
   * The ready sweep (R1, the ready query since P2). Open rows: a decision
   * or host-card row whose card is gone closes, held work whose gate
   * cleared dispatches, unheld work waiting on a dropped task gets one wake
   * instead of silent rot, and then everything the ready query lists (open,
   * unheld, when-ready, every blocker closed) dispatches in priority order.
   * Active rows: the captain gate is healed to what holds it, and a due
   * timed wait is cleared into one steer on the task's own lane - the
   * ladder's steer path, recorded as the supervisor's - never a dispatch.
   * Runs on the shared tick, after any close, after a graph change, on
   * quota refresh, and once at boot.
   */
  async sweepGates(now: number): Promise<void> {
    const tasks = this.host.tasks;
    for (const record of tasks.listOpen()) {
      const gate = liveGate(record);
      if (record.delivery?.captainAction) continue;
      if (
        record.kind === "decision" ||
        (record.kind === "operation" && gateFacts(gate).decision !== null)
      ) {
        // A card's row lives exactly as long as its card is on the stack:
        // the choice, a dismissal, or a close_card closes it
        // (recordCardResolution). One whose card is off the stack anyway -
        // a park from before P0, a crash between the two writes - no longer
        // applies and closes quietly. A card the captain put off is kept by
        // the host, which raises it again, so its row stays (INF-3846).
        const cardId = gate?.ref;
        if (!cardId || (!this.cardOpen(cardId) && this.host.cardPutOff?.(cardId) !== true)) {
          tasks.close(record.id, {
            status: "dropped",
            reason: "superseded",
            actor: "host",
            said: said("recordClosedCardGone"),
            ...(record.kind === "operation" ? { feed: false } : {}),
          });
          this.host.broadcastCrewCounts();
        }
        continue;
      }
      if (record.kind !== "work") continue;
      // Unheld work is the ready query's business, below.
      if (!gate) continue;
      const { continuation, allowance } = gateFacts(gate);
      if (continuation?.until !== undefined && continuation.until <= now) {
        if (this.timedWaits.startIsDue(record)) await this.host.dispatchQueuedTask(record.id);
      } else if (
        allowance?.ref &&
        ((await this.host.quotaGateCleared?.(allowance.ref, record.deviceId ?? null, record.id)) ||
          this.host.heldOnItsLevel?.(record))
      ) {
        await this.host.dispatchQueuedTask(record.id);
      }
    }
    for (const record of tasks.listActive()) {
      if (record.kind !== "work") continue;
      this.syncCaptainGate(record.id, now);
      const { continuation: gate, decision } = liveGates(tasks.get(record.id));
      if (gate && gate.until !== undefined && gate.until <= now) {
        this.timedWaits.end(record.id, gate, now);
      } else if (decision) {
        this.timedWaits.endCheckBackUnderCard(record.id, decision, now);
      }
      // The part under a part built on it says more than its wait's close does.
      const told = this.steers.followBase(record);
      for (const ended of this.taskWaits.endedWaits(record))
        if (ended.task.id !== told) this.steers.endDependencyWait(record.id, ended);
      for (const moved of this.steers.movedWaits(record))
        this.steers.tellMovedWait(record.id, moved);
    }
    // A wait that can never end (a dropped blocker) is one wake to the
    // Firstmate, whose tools already express every way out; the row stays
    // as it is - no hold, no card (cards/tasks/agents P0, WI-3).
    for (const record of tasks.graph.listDeadBlocked()) {
      for (const blocker of tasks.graph.waitingOn(record.id))
        if (blocker.status === "dropped") this.host.wakeDeadGate(record, blocker);
    }
    // Waits whose answer carries on in other work move there, and each task
    // left unstarted wakes the first mate (docs/task-graph.md).
    carryWaitsOn(tasks.graph, {
      closeUnhandled: (id) => this.host.closeUnhandled?.(id) ?? false,
      notify: (wake, record) => this.host.notifyOp(wake, "agent", record.id),
      // Its wake comes again each time it goes unanswered, never as a card,
      // only while the go is the first mate's own move: a card asking the
      // captain, or a plan saved for later, makes the wait theirs.
      again: (record, once) => {
        const at = this.host.now();
        const owner = this.owners.ownerOf(record, ownerPass(), at);
        return owner?.kind === "firstmate" && owner.why === "go"
          ? firstmateRepeat(this.host.inbox, record.id, once, at, IDLE_IGNORED_MS)
          : undefined;
      },
    });
    this.host.remindUnfiledPlans?.();
    // The ready query (design section 7): everything it lists starts now,
    // in priority order. On-request rows never appear in it.
    for (const record of tasks.graph.listReady()) {
      await this.host.dispatchQueuedTask(record.id);
    }
    // A program a Start ran is started: after a quit it runs again from its record.
    for (const record of tasks.listOpen()) {
      if (
        record.shape?.program &&
        record.startPolicy === "on-request" &&
        tasks.starts.programStarted(record.id)
      )
        await this.host.dispatchQueuedTask(record.id);
    }
    this.host.completeContainers();
  }

  /**
   * The event a started task's hold waited for came (INF-5145 part 2): its
   * rule's run ends the hold it names, as its time would, with the events
   * in the steer; with no `ref`, the app update the hold names was
   * installed (INF-5578 finding 4). A hold already ended, or one a later
   * hold replaced, is left alone. True when the hold ended.
   */
  endHoldOnEvent(taskId: string, ref: string | undefined, events: string): boolean {
    const record = this.host.tasks.get(taskId);
    const gate = liveGates(record).continuation;
    const named = ref === undefined ? gate?.update !== undefined : gate?.ref === ref;
    if (record?.status !== "active" || !gate || !named) return false;
    this.timedWaits.end(taskId, gate, this.host.now(), events);
    return true;
  }
}

function sameGate(a: TaskGate | null, b: TaskGate | null): boolean {
  if (!a || !b) return a === b;
  return a.ref === b.ref && a.until === b.until && a.reason === b.reason;
}

export type HeartbeatWaits = Pick<
  IdleLadder,
  "taskWaits" | "witnesses" | "accountOf" | "openQuestions"
>;
