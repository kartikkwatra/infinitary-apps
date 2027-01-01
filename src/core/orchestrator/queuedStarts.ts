import { overridePasses } from "@shared/holds";
import { placementNamedModelWait, UNCOMPARED_WAIT } from "@shared/placement";
import {
  assignedToFirstmate,
  isFolderWork,
  isPullRepair,
  type WorkShape,
} from "@shared/routingPolicy";
import { CLOUD } from "@shared/runsIn";
import { capWithOverflow } from "../overflow";
import { KIND_SOURCE, kindEstablished } from "../routing/kindClassifier";
import { legacyShapeFromDifficulty, tierFor } from "../routing/policy";
import { requiresReasoningWait } from "../routing/router";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskGate, TaskRecord } from "../storage/taskRecords";
import { gateFacts, liveGate } from "../tasks/taskHolds";
import { TaskService } from "../tasks/taskService";
import type { CloudHolds } from "./cloudHold";
import { briefCarriesPictures } from "./crewBrief";
import type { CrewCore } from "./crewCore";
import { handToFirstmate } from "./firstmateHandoff";
import { levelGateEnd } from "./intake";
import { renderIntentBrief, renderPullRepairBrief, withDeliveryLine } from "./intentBrief";
import { heldForLevels } from "./levelsHold";
import type { LostStart } from "./lostStarts";
import { namedModelDiffers, namedModelServed } from "./namedModel";
import { heldForPremium } from "./premiumHold";
import { heldForGo } from "./readyGo";
import type { ReasoningHolds } from "./reasoningHolds";
import { reviewAvoids } from "./reviewAvoids";
import { readsVersion } from "./reviewCopy";
import { heldForSourceHome } from "./sourceHomeHold";
import type { SpentStarts } from "./spentStarts";
import { type StartSettle, startFailureReason } from "./startSettle";
import type { CrewStarts, DispatchOptions } from "./starts";
import { computerLeftOutWake, namedModelWaitWake, systemWaitWake } from "./startWakes";
import { heldForUseOn, heldWithNoModel } from "./useOnHold";
import { classifyShape, withBasisVerdict, withDeliverable, workShape } from "./workShape";

/** What a start's feed line says ended its wait: the gate, phrased once it cleared. */
function gateClearedText(gate: TaskGate): string {
  const { allowance, continuation } = gateFacts(gate);
  if (allowance)
    return gate.ref?.startsWith("bucket:")
      ? `a ${gate.ref.slice(7)} model ${levelGateEnd(gate, "has allowance again")}`
      : `${gate.ref}'s allowance is back`;
  if (continuation) return "its time arrived";
  return "you said to";
}

/**
 * One dispatch of a queued row (docs/task-graph.md, docs/inbox.md):
 * classifying the row and its brief, choosing where it runs and on which
 * model, the waits a start holds on - a lost computer, a level, a sign-in,
 * a tag - and what is said once it started or failed. `CrewStarts` keeps a
 * row's dispatches from overlapping and starts the crewmate.
 */
export class QueuedStarts {
  constructor(
    private readonly core: CrewCore,
    private readonly settle: StartSettle,
    private readonly reasoning: ReasoningHolds,
    private readonly spent: SpentStarts,
    private readonly cloud: CloudHolds,
    /** `CrewStarts.captainStarts`: whether this start is one the captain asked for. */
    private readonly captainStarts: ReadonlySet<string>,
    /** `CrewStarts.lostAt`: the computer this start waits for, until the task no longer needs it. */
    private readonly lostAt: ReadonlyMap<string, LostStart>,
    private readonly starts: Pick<CrewStarts, "startTask">,
  ) {}

  /**
   * Whether a lost start still needs the computer it lost: the task still
   * runs there, or its brief still reads that source's live work there
   * (`CrewBrief.liveSources`). One whose need changed - its Runs on moved,
   * its basis or replacement link changed, its source closed or moved -
   * waits no more, and its next loss starts the count again.
   */
  private stillNeeds(record: TaskRecord, lost: { device?: string; source?: string }): boolean {
    if (!lost.device) return false;
    if (!this.core.options.machines?.computers().includes(lost.device)) return false;
    if (lost.source)
      return this.core.briefs
        .liveSources(record.id)
        .some((source) => source.id === lost.source && source.deviceId === lost.device);
    return this.core.placement.placementOf(record) === lost.device;
  }

  /**
   * A queued row's tier, moved to the one its verdict now gives: a basis
   * that answered after the row was planned grounds it (R4/R6), and the
   * row's tier says so. A quiet write, like the kind stamp: it explains a
   * routing decision, it is not one.
   */
  private restampGroundedTier(taskId: string, shape: WorkShape): void {
    if (!shape.basis_verified) return;
    const record = this.core.options.tasks.get(taskId);
    const bucket = tierFor(shape).bucket ?? null;
    if (!record || record.difficulty === bucket) return;
    this.core.options.tasks.placement.recordShape(taskId, {}, bucket);
  }

  /**
   * A queued row's kind, established at gate-open (S3): the classifier runs
   * once and the verdict is stamped on the row, so a row that waited days
   * is sorted against what it was commissioned with and a row already
   * sorted keeps its kind. The stamp is a quiet write - no timeline event,
   * no feed line: it explains a routing decision, it is not one.
   *
   * The verdict is written as the host's stamp onto the row as it stands
   * when the call returns (INF-83, INF-416 piece F): a model, a basis or
   * any other field a person owns, named or cleared while the classifier
   * ran, stays, and the tier is computed from that row. The shape the
   * classifier was asked about is never written back. A skip asks nothing,
   * so one whose named model was cleared meanwhile classifies the row as
   * it now stands.
   */
  private async classifyQueued(record: TaskRecord): Promise<void> {
    const shape = this.queuedShape(record);
    if (kindEstablished(shape.kind_source)) return;
    const intent = record.intent ?? { goal: record.title, userWords: record.prompt };
    const classified = withDeliverable(
      await classifyShape(
        this.core.options,
        record.id,
        record.title,
        intent,
        record.repoId,
        shape,
        record.intent != null,
      ),
      record.intent ?? undefined,
    );
    const current = this.core.options.tasks.get(record.id);
    if (current?.status !== "open" || current.kind !== "work") return;
    const now = this.queuedShape(current);
    if (classified.kind_source === `${KIND_SOURCE.skipped}override` && !now.override_model_id)
      return this.classifyQueued(current);
    const stamp = {
      kind: classified.kind,
      kind_source: classified.kind_source,
      ...(classified.kind_detail ? { kind_detail: classified.kind_detail } : {}),
      deliverable: classified.deliverable,
    };
    const stamped: WorkShape = { ...now, ...stamp };
    if (stamped.kind_source === now.kind_source && stamped.deliverable === now.deliverable) return;
    this.core.options.tasks.placement.recordShape(
      record.id,
      stamp,
      tierFor(stamped).bucket ?? null,
    );
  }

  /**
   * A queued row's shape as its record holds it now, with its basis
   * verdict derived now: what it was commissioned with - its basis, its
   * premium ask and the model the captain named. A commissioned row written
   * before the shape existed is read as the judgment it carried. A
   * crewmate's follow-up is filed with no shape and no intent: it never
   * carried a judgment, so its shape is built here the way a planned row's
   * is, and `rigorFor` derives its rigor like any other row's - never the
   * legacy quick.
   */
  queuedShape(record: TaskRecord): WorkShape {
    return withBasisVerdict(
      this.core.options.tasks,
      record.shape ??
        (record.intent
          ? legacyShapeFromDifficulty(record.difficulty)
          : workShape(this.core.options.tasks, undefined)),
    );
  }

  /**
   * The brief a queued row dispatches from. Its stored prompt was rendered
   * at commission, before the classifier ran, so a row the classifier has
   * just called an ANSWER may still carry the `Delivery:` line a change
   * gets - which the mint's answer-shape section would then contradict. The
   * host re-renders it from the same template and the same intent when that
   * happens, and always renders ordinary tasks from saved intent to avoid
   * template drift after goal edits. An escalation (whose brief carries a
   * host-written section the intent alone cannot rebuild) keeps it. A row
   * with no intent - a crewmate's follow-up - keeps the brief it was filed
   * with, its Delivery line written again: the posture its own merge takes
   * now (FI3-733), or none when it is an answer (FI3-598), which gets no
   * delivery tools and so must not be told to ship.
   */
  private queuedBrief(record: TaskRecord, shape: WorkShape): string {
    // A review, or the advice on its findings, keeps the host's brief at its
    // assigned head, through a retry.
    if (shape.escalation || readsVersion(record, this.core.options.tasks)) return record.prompt;
    // A folder repair is rendered again from its facts as they stand now: a
    // later refusal may have moved the version the folder must reach.
    const repo = record.repoId ? this.core.options.repos.get(record.repoId) : undefined;
    if (shape.in_place && repo) {
      const where = { project: repo.name, folder: repo.path };
      // Folder work (INF-567) is the first mate's intent, told the folder.
      if (isFolderWork(shape.in_place)) {
        return record.intent
          ? renderIntentBrief(record.intent, undefined, undefined, where)
          : record.prompt;
      }
      return isPullRepair(shape.in_place)
        ? renderPullRepairBrief({ ...shape.in_place, ...where })
        : this.core.inPlaceWork.folderRepairBrief(repo, shape.in_place);
    }
    const personal = this.core.facts.isPersonalTask(record.id);
    const delivery =
      shape.deliverable !== "change" || personal
        ? undefined
        : (this.core.facts.taskDelivery(record.id) ?? "local-only");
    if (!record.intent) return withDeliveryLine(record.prompt, delivery);
    return renderIntentBrief(
      record.intent,
      delivery,
      personal ? this.core.facts.personalFacts(shape.ongoing) : undefined,
      undefined,
    );
  }

  /**
   * One attempt at starting a queued row, as `CrewStarts.dispatchQueuedTask`
   * answers it: true when it failed and the failure was told. It returns
   * without a start whenever the row still waits, and starts over when the
   * record changed what decides its model or its computer meanwhile.
   */
  async dispatchOnce(taskId: string, options: DispatchOptions): Promise<boolean | undefined> {
    // The quit starts nothing; the next launch's sweep starts it.
    if (this.core.disposed()) return;
    // A Start waiting for the Firstmate's directions begins only through it.
    if (this.core.hostOps.pendingStarts.has(taskId)) return;
    let record = this.core.options.tasks.get(taskId);
    if (record?.status !== "open" || record.kind !== "work") return;
    // Tag-moment work, a program's included, starts only once a matching tag
    // holds its merged work; it is checked again just before the crewmate
    // starts, since a start can wait while the record changes.
    if (!this.core.options.tasks.graph.tagStartable(record)) return;
    // A program runs in the host's runner, never on a model; a running one is left alone.
    if (record.shape?.program) {
      this.core.programs.run(taskId);
      return;
    }
    // The ready sweep's start, or any other, on a task assigned to the first mate.
    if (assignedToFirstmate(record))
      return void handToFirstmate(this.core, record, options.requested ?? { by: "host" });
    if (heldForGo(this.core, record, options.requested)) return;
    // A start that lost a computer it needs waits for that computer to be
    // back, and its next start is a recovery nobody needs to hear of
    // (INF-5142 part 4). One whose computer is gone from the list waits no more.
    const lost = this.lostAt.get(taskId);
    if (lost?.device) {
      if (!this.stillNeeds(record, lost)) {
        // Its need moved on: it waits no more, and that loss counts no more.
        lost.device = undefined;
        lost.source = undefined;
        lost.step = undefined;
      } else if (this.core.options.machines?.ready(lost.device, taskId) !== true) return;
    }
    const originalTitle = record.title;
    const gate = liveGate(record);
    // A start the first mate asked for, which its answer already named.
    const asked = options.requested?.behind === true && options.requested.by !== "captain";
    if (options.requested) this.settle.beginAttempt(taskId);
    const blockers = this.core.options.tasks.graph.blockers(taskId);
    try {
      await this.classifyQueued(record);
      // Classification awaits a provider. An edit during that await must
      // reach the first turn, not the earlier snapshot used to classify:
      // the row routes from its own shape as the record now holds it.
      record = this.core.options.tasks.get(taskId);
      if (record?.status !== "open" || record.kind !== "work") return;
      const shape = this.queuedShape(record);
      this.restampGroundedTier(record.id, shape);
      // Placement and routing can wait on a computer, and a model or basis
      // named or cleared meanwhile (INF-83), or a move of where it runs
      // (INF-409), decides this start: it starts over from the record as it
      // now stands.
      const routedFrom = record.shape;
      const startsAt = this.core.placement.startPlace(record);
      const moved = () => {
        const now = this.core.options.tasks.get(taskId);
        return (
          !now ||
          routingAskMoved(routedFrom, now.shape) ||
          this.core.placement.startPlace(now) !== startsAt
        );
      };
      // A task that waits for its computer chooses its model once that
      // computer is back, among its own subscriptions.
      const automatic = this.core.placement.automaticFor(record);
      const cloud = startsAt === CLOUD;
      // A cloud task keeps its wait until its account answered below: the card that asks for a yes is
      // drawn from the tasks that wait (`CloudHolds.refresh`), which another sweep may read meanwhile.
      if (!automatic && !cloud) this.core.options.tasks.placement.setPlacementWait(taskId, null);
      // A Start past a reasoning wait that lost its computer is still past it.
      const ignoreAsk =
        options.ignoreAsk ||
        lost?.ignoreAsk === true ||
        record.shape?.placement_fallback_accepted === true;
      // Before Automatic reserves a computer for a part that cannot start.
      if (heldForPremium(this.core, taskId, record, ignoreAsk)) return;
      // Nor for one whose source's work is still on its way home.
      if (heldForSourceHome(this.core, taskId, record, ignoreAsk)) return;
      // Nor on a computer for one whose Runs on names a cloud sandbox that cannot take it now.
      if (cloud) {
        if (await this.cloud.held(record, ignoreAsk)) return;
        if (moved()) return this.dispatchOnce(taskId, options);
        this.core.options.tasks.placement.setPlacementWait(taskId, null);
      }
      const repo = record.repoId ? this.core.options.repos.get(record.repoId) : undefined;
      // The captain's pictures its brief will carry: a model that takes text only is skipped.
      const images = briefCarriesPictures(
        this.core.options.tasks,
        taskId,
        shape,
        options.message?.attachments,
      );
      const choice =
        automatic && repo
          ? await this.core.options.automaticPlacement?.choose(
              record,
              repo,
              this.queuedBrief(record, shape),
              shape,
              {
                ignoreAsk,
                images,
                captainStart: this.captainStarts.has(taskId),
                anyway:
                  options.anyway === true ||
                  overridePasses(record.delivery, "room-wait", record.delivery?.headSha),
              },
            )
          : undefined;
      const selected = choice && "computerId" in choice ? choice : undefined;
      // An added computer left out for a reason only a change ends: the
      // first mate hears it once per project, computer and reason, whichever
      // computer took the task (INF-1456).
      if (repo)
        for (const left of choice?.leftOut ?? [])
          this.core
            .hooks()
            .notifyOp(
              computerLeftOutWake(
                { id: record.id, key: record.key || record.id, title: record.title },
                { id: repo.id, name: repo.name },
                left,
              ),
              "agent",
            );
      if (automatic && !selected) {
        // A quit ends the question to a container app, which then reads as missing here: no wait to save.
        if (this.core.disposed()) return;
        // Automatic declines a task that changed while computers were
        // compared, which is no wait for room.
        if (moved()) return this.dispatchOnce(taskId, options);
        // A wait whose computers were compared says why; another keeps what was said.
        const waiting = choice && "wait" in choice ? choice : undefined;
        if (waiting?.useOnOnly && heldForUseOn(this.core, record, waiting, ignoreAsk)) return;
        const wait =
          waiting?.wait ??
          this.core.options.tasks.get(taskId)?.shape?.placement_wait ??
          UNCOMPARED_WAIT;
        this.core.options.tasks.placement.waitForPlacement(taskId, ignoreAsk, wait);
        this.core.placement.sayAutomaticWait(record, wait);
        // No computer runs a system it requires, which no room or reading
        // changes: the first mate hears it at once, once (INF-720).
        if (waiting?.unserved)
          this.core
            .hooks()
            .notifyOp(
              systemWaitWake(
                { id: record.id, key: record.key || record.id, title: record.title },
                waiting.unserved,
              ),
              "agent",
              taskId,
            );
        // No computer serves the model the captain named: it waits instead of
        // starting on another one, and the first mate hears it once to ask.
        if (waiting?.namedUnserved)
          this.core
            .hooks()
            .notifyOp(
              namedModelWaitWake(
                { id: record.id, key: record.key || record.id, title: record.title },
                waiting.namedUnserved,
              ),
              "agent",
              taskId,
            );
        // No computer serves the level it asked for: held on that level's
        // reset with one wake, as a This computer start is (P7 + R1).
        if (waiting?.held) {
          this.reasoning.holdForReasoning(
            taskId,
            record.title,
            gateFacts(gate).allowance,
            waiting.held,
          );
          this.core.facts.broadcastCrewCounts();
        }
        // Only a sign-in where its project lives ends it: held on it and asked for (INF-9012).
        const { computerId, host, place, block } = waiting?.signIn ?? {};
        if (block) this.settle.holdForOrganization(taskId, computerId ?? LOCAL_MACHINE_ID, block);
        else if (host && place)
          this.settle.holdForSignIn(taskId, computerId ?? LOCAL_MACHINE_ID, host, place);
        return;
      }
      if (selected) this.core.options.tasks.placement.setPlacementWait(taskId, null);
      const target = selected ? selected.computerId : this.core.placement.placementOf(record);
      const ready = !target || this.core.options.machines?.ready(target, taskId) === true;
      // One that waits for its own sign-in there tries nothing until it
      // serves: known before routing once that computer said so, and after
      // routing found nothing there to take it.
      const signInWait = () =>
        !selected &&
        target !== null &&
        ready &&
        !this.core.tasks.has(taskId) &&
        this.core.placement.waitsForSignIn(taskId, target);
      if (signInWait()) return;
      // One with no sign-in at all, or none for where its project lives,
      // tries nothing until that computer reports one.
      if (!selected && target !== null && ready && !this.core.tasks.has(taskId)) {
        const waitFor = await this.core.placement.placedWaitFor(target, record.repoId);
        if (moved()) return this.dispatchOnce(taskId, options);
        if (waitFor) {
          this.core.placement.waitForSetup(taskId, target, waitFor);
          this.core.facts.broadcastCrewCounts();
          return;
        }
      }
      const routed =
        selected?.routed ??
        (ready
          ? await this.core.placement.routeTask(taskId, record.prompt, shape, target, {
              images,
              // A review put back in line still prefers another provider than its builder's (R9).
              ...reviewAvoids(this.core.options.router, { shape, parentId: record.parentId }),
            })
          : undefined);
      // From here to the claim nothing waits; a quit that came meanwhile starts nothing.
      if (this.core.disposed()) return;
      if (moved()) return this.dispatchOnce(taskId, options);
      if (!routed?.choice && signInWait()) return;
      // A named model runs only where served, never silently as another; the first mate hears once.
      const named = shape.override_model_id?.trim();
      if (routed && named && !this.core.placement.servesNamed(named, target, routed)) {
        if (heldForUseOn(this.core, record, routed, ignoreAsk)) return;
        const wait = placementNamedModelWait(named);
        this.core.options.tasks.placement.waitForPlacement(taskId, ignoreAsk, wait);
        // This attempt cleared Automatic's saved wait; the earlier record says if it was said.
        if (record.shape?.placement_wait?.words === wait.words)
          this.core.options.tasks.placement.setPlacementWait(taskId, wait);
        else this.core.placement.sayAutomaticWait(record, wait);
        this.core
          .hooks()
          .notifyOp(
            namedModelWaitWake(
              { id: record.id, key: record.key || record.id, title: record.title },
              named,
            ),
            "agent",
            taskId,
          );
        this.core.facts.broadcastCrewCounts();
        return;
      }
      if (heldWithNoModel(this.core, record, routed, ignoreAsk)) return;
      if (cloud && routed && this.cloud.heldForModel(record, routed, named, ignoreAsk)) return;
      // The same sign-in wait here, read only once routing found nothing: a
      // model this computer serves with no account of its own never waits
      // on one.
      if (
        routed &&
        !routed.choice &&
        !routed.runtimeModel &&
        !selected &&
        target === null &&
        !this.core.tasks.has(taskId) &&
        this.core.placement.waitsForSignInHere(record, ignoreAsk)
      ) {
        this.core.facts.broadcastCrewCounts();
        return;
      }
      if (heldForLevels(this.core, record, routed, ignoreAsk)) return;
      // A wait it said before, such as for the named model, is over.
      if (!selected) this.core.options.tasks.placement.setPlacementWait(taskId, null);
      if (!ignoreAsk && routed && requiresReasoningWait(shape, routed)) {
        // The user's premium ask - or an escalation's rung (S4) - still
        // cannot be served when the gate clears: re-gate on the quota reset
        // instead of quietly starting lower (P7) - the commission-time
        // protection, applied at dispatch too. update_task start_now passes
        // ignoreAsk.
        this.reasoning.holdForReasoning(taskId, record.title, gateFacts(gate).allowance, routed);
        this.core.facts.broadcastCrewCounts();
        return;
      }
      if (this.core.tasks.has(taskId)) return;
      // This computer is being updated: it starts once the update is over
      // or let go (`releaseUpdate`).
      if (this.core.updates.updatingHere()) return;
      // It runs on a computer that is out of reach: it waits, and never starts here instead.
      if (this.core.placement.placeForStart(taskId)) return;
      // Checked again as the record stands now: a wait added or an expression
      // changed while it routed holds it, and the tag watcher's look starts it
      // again once a matching tag holds its merged work.
      const standing = this.core.options.tasks.get(taskId);
      if (!standing || !this.core.options.tasks.graph.tagStartable(standing)) return;
      if (
        !this.core.options.tasks.starts.claimForDispatch(
          taskId,
          options.requested?.from,
          options.requested?.panel,
          options.requested?.spawned ? { spawned: true } : {},
        )
      )
        return;
      // Kept until its brief is written (`startTask`): any failure before
      // that, the project's checks included, leaves it for the next start.
      const captainStart = this.captainStarts.has(taskId);
      const start = await this.starts.startTask({
        taskId,
        title: record.title,
        brief: this.queuedBrief.bind(this, record, shape),
        ...(captainStart ? { captainStart } : {}),
        repoId: record.repoId,
        routed,
        placementAccount: selected?.accountId,
        fresh: false,
        ...(asked ? { asked } : {}),
        ...(options.requested?.backlog ? { backlog: true } : {}),
        ...(options.requested ? {} : { swept: true }),
        ...(options.message?.attachments.length
          ? { attachments: options.message.attachments }
          : {}),
        ...(options.message?.files.length ? { messageFiles: options.message.files } : {}),
      });
      if (start.crewmate === "queued") {
        // Its next start carries this one's routing authorization.
        const back = this.lostAt.get(taskId);
        if (back && ignoreAsk) back.ignoreAsk = true;
        return;
      }
      // A Start from the backlog that recovered is a started backlog task again.
      if (lost?.backlog) this.core.options.tasks.starts.keepOnRequest(taskId);
      this.core.placement.sayPlacedStarted(taskId);
      const because = gate
        ? gateClearedText(gate)
        : blockers.length > 0
          ? `${blockers.map((blocker) => `"${blocker.title}" (${blocker.key})`).join(" and ")} finished`
          : undefined;
      if (!options.requested?.spawned)
        this.core.options.broadcastEvent({
          type: "firstmate_note",
          text: `Starting "${record.title}"${because ? ` - ${because}` : ""}.`,
        });
      // A start wakes the Firstmate with this line only when a task named a
      // model it did not start on, or none is recorded to confirm it
      // (INF-5123): any other start is no news, since the next context
      // block's crew rows show the task running and the model it runs on.
      // A start whose wait ended follows the same rule (INF-6536): a wake
      // of its own cost the first mate a turn that did nothing. The captain's
      // Start reaches the next context block the way the captain's card
      // choices do (FI3-695), and a program's part was started by its
      // program, which is what waits on it (INF-799). A failure, or a wait
      // its tile does not name, wakes it from `startBehind`.
      const started = this.core.options.tasks.get(taskId);
      const model = started && namedModelServed(started, this.core.options.router);
      if (lost) {
        // A start that recovered from a lost computer: its record says so.
      } else if (options.requested?.behind) {
        if (model && namedModelDiffers(model))
          this.core.routeCrewEvent(
            taskId,
            {
              facts: {
                kind: "queued-started",
                task: { id: taskId, title: record.title },
                model,
                asked: true,
              },
            },
            "agent",
          );
      } else if (
        !options.requested &&
        !record.shape?.program_part &&
        model &&
        namedModelDiffers(model)
      ) {
        this.core.routeCrewEvent(
          taskId,
          {
            facts: {
              kind: "queued-started",
              task: { id: taskId, title: record.title },
              model,
            },
          },
          "agent",
        );
      }
    } catch (caught) {
      // A quit stops a start, whoever began it; it did not fail. The row
      // stays as the quit left it for the next launch, which starts a queued
      // row again and returns a claimed one that began nothing
      // (`releaseUnstartedDispatches`), and nobody is told: the task store
      // may already be closed.
      if (this.core.disposed()) return;
      // A close took this attempt; there is no failed start to settle or tell.
      const after = this.core.options.tasks.get(taskId);
      if (after && TaskService.isClosed(after)) return;
      const message = caught instanceof Error ? caught.message : String(caught);
      this.settle.settleOutsideStart(taskId, caught, asked, !options.requested);
      const current = this.core.options.tasks.get(taskId);
      if (!this.spent.failed(taskId, caught))
        this.core.routeCrewEvent(
          taskId,
          this.settle.failedWake(
            {
              task: { id: taskId, title: record?.title ?? originalTitle },
              error: capWithOverflow(
                options.requested?.behind ? startFailureReason(caught) : message,
                "queue-start-failure",
              ),
              ...(options.requested?.by === "captain" ? { by: "captain" } : {}),
              ...(options.requested?.behind ? { asked: true } : {}),
              ...(asked && current?.status === "open" ? { open: true } : {}),
            },
            caught,
          ),
          "agent",
        );
      this.core.facts.broadcastCrewCounts();
      return true;
    }
    this.core.facts.broadcastCrewCounts();
  }

  /**
   * A queued task whose wait can never end (its blocker was dropped) is one
   * wake to the Firstmate, not a card and not a hold: its tools already
   * express every way out. The ordinary wake dedupe expires after an ack;
   * the edge's once-name lasts as long as this wait does.
   */
  wakeDeadGate(record: TaskRecord, dead: TaskRecord): void {
    const generation = this.core.options.tasks.graph.deadWaitGeneration(record.id, dead.id);
    if (!generation) return;
    this.core.hooks().notifyOp(
      {
        once: `dead-gate:${dead.id}:${generation}`,
        facts: {
          kind: "dead-gate",
          task: { id: record.id, key: record.key || record.id, title: record.title },
          blocker: { id: dead.id, key: dead.key || dead.id, title: dead.title },
          edgeGeneration: generation,
          closed: dead.closedReason ?? "dropped",
          ...(record.shape?.side_effect ? { sideEffect: true } : {}),
        },
      },
      "agent",
      record.id,
    );
  }
}

/**
 * Whether an edit since `before` named or cleared a queued row's model or
 * its basis: the asks of its shape that decide its tier and its model
 * (INF-83).
 */
function routingAskMoved(
  before: WorkShape | null | undefined,
  after: WorkShape | null | undefined,
): boolean {
  return before?.override_model_id !== after?.override_model_id || before?.basis !== after?.basis;
}
