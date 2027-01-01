import { existsSync, mkdirSync } from "node:fs";
import type { AttachmentRef } from "@shared/attachments";
import type { GatewayRefusal } from "@shared/claudeAccess";
import { isClientIssueReason } from "@shared/claudeClient";
import { preparedPublicationRemote } from "@shared/contributions";
import { COMPUTER, HERE } from "@shared/deviceNames";
import { gatewayCannotStartText, gatewayRefusalText } from "@shared/gatewayRefusal";
import { type Said, said, saidLine, saidPart } from "@shared/i18n/said";
import { levelModel, levelModels, levelName } from "@shared/levelWords";
import type { TASK_CARD_VIA } from "@shared/provenance";
import { catalogEntry } from "@shared/providers";
import { opensPullRequest } from "@shared/repos";
import { isFolderRepair, levelDefaultReasoning } from "@shared/routingPolicy";
import { CUT_OFF_REFUSED, CUT_OFF_SIGNED_OUT } from "../accounts/credentialHealth";
import { DeviceOutOfReachError } from "../connection/connection";
import { computerBehind } from "../connection/contractChanges";
import { refuseUncontained } from "../environments/runtimeFacts";
import type { MessageFile } from "../overflow";
import { crewmateReaderDir } from "../paths";
import { type PlacedCopy, PreparationUnknown } from "../placed/placedCopies";
import { localYesRefusalOf } from "../policy/localYes";
import type { RouteResult } from "../routing/router";
import { isDowngrade } from "../routing/routingEngine";
import { OpenReads } from "../session/openReads";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { UNCONFIRMED_START_RETURNED } from "../tasks/taskStarts";
import { ForgeAuthRequiredError, OrganizationBlocksError } from "../workspace/forgeAuth";
import { taskRemoteName } from "../workspace/git";
import { type TaskBranchStem, taskBranchStem } from "../workspace/taskBranches";
import type { DispatchBase, WorktreeAcquisition } from "../workspace/workspaceService";
import { CloudHolds } from "./cloudHold";
import type { CrewBrief } from "./crewBrief";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import { CrewTurn } from "./crewTurn";
import type { RunningJob } from "./idleLadder";
import { type BriefPart, briefText } from "./intentBrief";
import { unnamedBackgroundWork } from "./jobWakes";
import { heldForLevels, LevelsWait } from "./levelsHold";
import {
  type LostStart,
  lostComputer,
  lostStartLine,
  lostTwiceReason,
  type StartStep,
} from "./lostStarts";
import { heldForPremium, PremiumUnasked, stopUnaskedPremium } from "./premiumHold";
import { QueuedStarts } from "./queuedStarts";
import { keepAskedGo } from "./readyGo";
import { ReasoningHolds } from "./reasoningHolds";
import { RequestedStarts } from "./requestedStarts";
import { readsVersion } from "./reviewCopy";
import { RoomRetries } from "./roomRetries";
import { sourceCommitHere, sourcesPutAway } from "./sourceCommit";
import { heldForSourceHome, SourceNotHome, stopForSourceHome } from "./sourceHomeHold";
import { noModelHere, noModelThere, SpentStarts } from "./spentStarts";
import { StartFailure, StartSettle, startFailureReason } from "./startSettle";
import { StartsBehind } from "./startsBehind";
import { withAttachmentsKept } from "./wakes";
import { branchFromSource, deliverableOf, mergeFromSources, restartWork } from "./workShape";

export { StartFailure, startFailureReason };

/**
 * The timeline line a dispatch leaves about its working copy: reused warm
 * from the pool or made new, and the commit it starts from. A failed
 * refresh of the default branch is said, never hidden - the task still
 * starts, from what this machine last saw.
 */
function worktreeSaid(acquired: WorktreeAcquisition, where?: string, branch?: string): Said {
  const copy =
    acquired.source === "pool"
      ? where
        ? saidPart("recordNoteCrewWarmCopyReusedOn", { computer: where })
        : saidPart("recordNoteCrewWarmCopyReused")
      : where
        ? saidPart("recordNoteCrewNewCopyMadeOn", { computer: where })
        : saidPart("recordNoteCrewNewCopyMade");
  const { base } = acquired;
  const prefix = branch ? `${taskRemoteName(branch)}/` : "";
  const ref = prefix && base.ref.startsWith(prefix) ? base.ref.slice(prefix.length) : base.ref;
  switch (base.fetch) {
    case "fetched":
      return said("recordNoteCrewCopyFromLatest", { copy, ref });
    case "failed":
      return base.fetchError === undefined
        ? said("recordNoteCrewCopyRefreshFailedUnknown", { copy, ref })
        : said("recordNoteCrewCopyRefreshFailed", { copy, ref, error: base.fetchError });
    case "none":
      return ref === "HEAD"
        ? said("recordNoteCrewCopyFromCurrentCommit", { copy })
        : said("recordNoteCrewCopyFrom", { copy, ref });
  }
}

/**
 * The feed's line when a task is served from a weaker slot than it asked for
 * (P7: never a silent downgrade). When a withheld account would have served
 * the slot asked for, the line says what withholds it; when that slot's models
 * that could serve read text only and the task carries pictures, it says so;
 * otherwise that slot's models had no allowance left.
 */
export function downgradeLine(
  title: string,
  served: RouteResult["bucket"],
  routed: Pick<RouteResult, "bucket" | "withheld" | "picturesUnread">,
  gateway?: GatewayRefusal,
): string {
  const lead = `"${title}" is ${routed.bucket === "premium" ? "an" : "a"} ${levelName(routed.bucket)} task on ${levelModel(served)}`;
  const withheld = routed.withheld;
  if (!withheld && routed.picturesUnread) {
    return `${lead}. None of your ${levelModels(routed.bucket)} can read the pictures it carries.`;
  }
  if (!withheld) {
    return `${lead}. Your ${levelModels(routed.bucket)} have used up their allowance right now.`;
  }
  const name = catalogEntry(withheld.provider)?.name ?? "Its provider";
  const held = `${lead}. ${name}'s ${levelModels(routed.bucket)} are paused`;
  if (withheld.reason === CUT_OFF_SIGNED_OUT && gateway)
    return `${lead}. ${gatewayRefusalText(gateway)}`;
  if (withheld.reason === CUT_OFF_SIGNED_OUT) return `${held} until you sign in again.`;
  if (withheld.reason === CUT_OFF_REFUSED) return `${held} while ${name} refuses your sign-in.`;
  if (isClientIssueReason(withheld.reason))
    return `${held}: ${name} cannot run on ${withheld.place ?? HERE.this}.`;
  return `${held} right now.`;
}

/** How one queued row is dispatched (`CrewStarts.dispatchQueuedTask`). */
export type DispatchOptions = {
  ignoreAsk?: boolean;
  /**
   * The captain's Start now on a task that waits for room: this one attempt
   * passes the `room-wait` hold, and no later one does.
   */
  anyway?: true;
  /**
   * `behind` is a start the first mate's tool answered before it ran
   * (`CrewStarts.startBehind`); `spawned` marks the start of a task it
   * spawned just now, which posts no Starting line, as a spawn never has.
   */
  requested?: {
    by: "firstmate" | "captain";
    from?: typeof TASK_CARD_VIA;
    panel?: string;
    behind?: boolean;
    spawned?: boolean;
    /** The task was in the backlog when this start behind the answer queued it. */
    backlog?: boolean;
  };
  message?: { attachments: readonly AttachmentRef[]; files: readonly MessageFile[] };
  /**
   * Work this start waits for before it reads the record: the close of the
   * attempt a stronger-model retry replaces. Its claim on the task is
   * held meanwhile, so a ready sweep passes over the row, asking for no go
   * and waiting for none of that work, and the start runs by itself once
   * the work is done. When that work fails, nothing starts and no go is kept.
   */
  after?: Promise<unknown>;
};

/**
 * Starting a task (docs/task-graph.md, docs/inbox.md): where its working
 * copy begins, the crewmate that starts on it, one dispatch of a queued row
 * at a time, and the jobs a started crewmate runs. Classifying a queued row
 * and its brief, and the waits its dispatch holds on, are `QueuedStarts`'s.
 * Starting it on the captain's or the first mate's request and again after
 * a failed start is `RequestedStarts`'s, and a start that runs behind the
 * first mate's answer `StartsBehind`'s. Shares the crew's state through
 * `CrewCore`.
 */
export class CrewStarts {
  /** Starts on different computers can overlap before either has recorded its branch. */
  private readonly startingBranches = new Map<string, string>();
  /** Dispatches running now, by task, so a sweep never starts the same row twice at once. */
  private readonly dispatching = new Map<string, Promise<boolean | undefined>>();
  /** The tasks among them whose start still waits for its `after`, which a ready sweep passes over. */
  private readonly waitingOnAfter = new Set<string>();
  /**
   * Starts the captain asked for that were accepted and wait to reach a
   * crewmate, such as for room on a computer or after a start that went
   * back in line: the brief makes a mark the host set the captain's answer
   * again, and until then the task stays the crew's (INF-7712 part 1); only
   * that brief's write uses one up. Lost on restart, as a pending Start is;
   * the task then stays the crew's.
   */
  private readonly captainStarts = new Set<string>();
  /**
   * Each start that went back in line after losing a computer it needs:
   * the step it lost it at and that computer, which its next start waits
   * for while the task still needs it - the one it runs on, or the source
   * task (`source`) whose live work its brief reads there - and what the
   * start that lost it carried: a Start from the backlog, which stays a
   * started backlog task once it starts, and a Start past a reasoning wait
   * (`ignoreAsk`). Kept until the task starts or fails otherwise, and while
   * an Automatic order is reconciled: a second loss of the same computer at
   * the same step is news for the first mate (INF-5142 part 4). Kept in
   * memory, so a restart here begins again, as any start after a restart does.
   */
  private readonly lostAt = new Map<string, LostStart>();

  /**
   * Tasks named for a computer whose person said Not now to their start, so
   * each waits in the backlog for a Start. That Start can meet the same Not
   * now still standing there (`LOCAL_NOT_NOW_MS`), which asks nothing: the
   * task then stays in line and tries again at each sweep until it ends and
   * the person is asked. Kept until it starts or its person is asked; kept in
   * memory, so after a restart such a refusal holds it again.
   */
  private readonly heldAfterNotNow = new Set<string>();

  private readonly settle: StartSettle;
  readonly reasoning: ReasoningHolds;
  readonly spent: SpentStarts;
  readonly cloud: CloudHolds;
  private readonly rooms: RoomRetries;
  private readonly startsBehind: StartsBehind;
  private readonly requested: RequestedStarts;
  readonly queued: QueuedStarts;

  constructor(private readonly core: CrewCore) {
    this.settle = new StartSettle(core, this.lostAt);
    this.reasoning = new ReasoningHolds(core);
    this.spent = new SpentStarts(core);
    this.cloud = new CloudHolds(core);
    this.rooms = new RoomRetries(core);
    this.startsBehind = new StartsBehind(core, this.settle, this.spent, this);
    this.requested = new RequestedStarts(core, this.settle, this.captainStarts, this);
    this.queued = new QueuedStarts(
      core,
      this.settle,
      this.reasoning,
      this.spent,
      this.cloud,
      this.captainStarts,
      this.lostAt,
      this,
    );
  }

  /**
   * The commit a branching task's working copy starts at, or undefined when
   * it names none. A task with no project (`repoDir` undefined) branches in
   * the default workspace, where its source's branch and kept ref live.
   */
  private async branchFromBase(
    record: TaskRecord | undefined,
    repoDir: string | undefined,
    restartRef?: string,
  ): Promise<{ base?: DispatchBase; fromSource: boolean }> {
    if (!record) return { fromSource: false };
    const repo = async () => repoDir ?? (await this.core.options.workspace.ensureDefaultRepo());
    // The saved commit already contains any work the original task branched from.
    if (restartRef)
      return {
        base: await this.core.options.workspace.baseAt(await repo(), restartRef),
        fromSource: false,
      };
    // A part that starts at an earlier part's approval begins on the version
    // the captain approved, before it merges (docs/task-graph.md).
    const approved = this.core.options.tasks.graph.approvedBase(record);
    if (approved) {
      const base = await this.core.options.workspace.approvedBaseAt(
        await repo(),
        approved.head,
        approved.branch,
      );
      this.core.options.tasks.placement.setBuiltOn(record.id, {
        task: approved.task.key || approved.task.id,
        branch: approved.branch,
        head: approved.head,
      });
      return { base, fromSource: false };
    }
    // A part that combines others starts at the branch work goes into once
    // each listed part's work is home; its brief names what to bring in.
    if (record.shape?.merge_from?.length) {
      this.checkMergeSources(record);
      return { fromSource: false };
    }
    const ref = record.shape?.branch_from;
    if (!ref) return { fromSource: false };
    // A source closed with its work still on another computer waits for it, never fails.
    stopForSourceHome(this.core, record);
    const at = await repo();
    const named = branchFromSource(this.core.options.tasks, ref, record.repoId, record.id);
    if ("refused" in named) throw new Error(named.refused);
    const source = await sourceCommitHere(
      this.core.options.tasks,
      (taskId) => this.core.settling.closing.workspaceRetired(taskId),
      at,
      named,
      record,
    );
    if ("refused" in source) throw new Error(source.refused);
    const base: DispatchBase = source.sha
      ? { sha: source.sha, ref: source.ref, fetch: "none" }
      : await this.core.options.workspace.baseAt(at, source.ref);
    return { base, fromSource: true };
  }

  /**
   * Stops the start of a part that combines others (`merge_from`) until
   * each listed part's work is home, waiting for the first that is not
   * (`stopForSourceHome`), and refuses it in words when a listed part is
   * still open or cannot be combined (`mergeFromSources`).
   */
  private checkMergeSources(record: TaskRecord): void {
    stopForSourceHome(this.core, record);
    const read = mergeFromSources(
      this.core.options.tasks,
      record.shape?.merge_from ?? [],
      record.repoId,
      record.id,
    );
    if ("refused" in read) throw new Error(read.refused);
  }

  /**
   * The approved commit a placed part starts on, in the working copy its
   * approved base keeps on `machine` (docs/task-graph.md, "A part that
   * starts at approval"), recorded as the part's `built_on`. Undefined when
   * the part has no approved base; refused in words when that base's work
   * is on another computer, where nothing here can reach it.
   */
  private placedApprovedBase(
    record: TaskRecord,
    machine: string,
  ): { task: string; headSha: string } | undefined {
    const approved = this.core.options.tasks.graph.approvedBase(record);
    if (!approved) return undefined;
    const key = approved.task.key || approved.task.id;
    if (approved.task.deviceId !== machine)
      throw new Error(
        `This task starts on ${key}'s approved version, whose working copy is on another computer, so it starts only where ${key} runs: set its Runs on to that computer.`,
      );
    this.core.options.tasks.placement.setBuiltOn(record.id, {
      task: key,
      branch: approved.branch,
      head: approved.head,
    });
    return { task: approved.task.id, headSha: approved.head };
  }

  /**
   * What a new task's branch is named from (docs/architecture.md, "A
   * task's branch"): the first mate's written name or `inf/` and its
   * title's slug, and the names its project's other tasks saved.
   */
  private branchStem(
    taskId: string,
    record: TaskRecord | undefined,
    title: string,
  ): TaskBranchStem {
    return {
      ...(record?.shape?.branch
        ? { name: record.shape.branch }
        : {
            stem: taskBranchStem({
              id: taskId,
              key: record?.key || taskId,
              title: record?.title ?? title,
            }),
          }),
      savedByAnother: (branch) =>
        this.core.options.tasks.starts.branchSavedByAnother(
          record?.repoId ?? null,
          branch,
          taskId,
        ) !== undefined,
    };
  }

  /**
   * Start (or dispatch) one task: worktree, routing, account, session,
   * first turn. Shared by immediate commissions and the ready sweep.
   */
  async startTask(spec: {
    taskId: string;
    title: string;
    brief: string | (() => string);
    repoId: string | null;
    routed: RouteResult | undefined;
    placementAccount?: string;
    /** A record born this instant (immediate commission) vs a dispatched queued row. */
    fresh: boolean;
    /**
     * A start the first mate asked for (INF-3060): one that fails keeps its
     * task open, and its working copy, for update_task start_now to retry.
     */
    asked?: boolean;
    /**
     * A start behind the first mate's answer that queued a backlog task
     * (`startBehind`), such as the captain's held Start: one that fails goes
     * back to the backlog with Could not start, as an asked one does.
     */
    backlog?: boolean;
    /**
     * The queue's own start, which nobody asked for: one that fails says so
     * in Activity, since no reply or note will.
     */
    swept?: boolean;
    /** Pictures the brief carries beyond those the task's messages keep (`TaskIntake.commission`). */
    messageFiles?: readonly MessageFile[];
    attachments?: readonly AttachmentRef[];
    /** A start the captain asked for: its brief makes a mark the host set theirs (`captainStarts`). */
    captainStart?: boolean;
  }): Promise<{ taskId: string; crewmate: string }> {
    const { taskId, title, brief } = spec;
    if (spec.repoId) await this.core.hostOps.projectChange?.inspect(spec.repoId);
    await sourcesPutAway(this.core, taskId);
    const repoDir = spec.repoId ? this.core.options.repos.get(spec.repoId)?.path : undefined;
    if (spec.repoId && !repoDir) {
      throw new Error(`The repository for task ${taskId} is no longer registered.`);
    }
    if (this.core.tasks.has(taskId)) {
      throw new Error(`Task ${taskId} already has a running crewmate.`);
    }
    const crewmate = this.core.sessions.nameCrewmate();
    const record = this.core.options.tasks.get(taskId);
    if (record && TaskService.isClosed(record))
      throw new Error("The task closed before it could start.");
    const reads = readsVersion(record, this.core.options.tasks);
    const task: TaskRuntime = {
      id: taskId,
      title,
      key: record?.key || taskId,
      crewmate,
      currentTurnText: "",
      lastCompleteText: "",
      turn: new CrewTurn("opening"),
      filedThisTurn: [],
      withdrawnThisTurn: [],
      lastEventAt: this.core.now(),
      turnStartedAt: this.core.now(),
      quietLevel: 0,
      wallClockEscalated: false,
      openCalls: new Map(),
      unreadSteers: [],
      queuedSteers: [],
      openReads: new OpenReads(this.core.now),
    };
    this.core.tasks.set(taskId, task);
    this.core.facts.broadcastCrewCounts();

    // Create workspace and session before resolving, so a spawn failure
    // returns as a loud tool error instead of a phantom task.
    const live = this.core.facts.isPersonalTask(taskId);
    const personal = live ? this.core.options.personal : undefined;
    const machine = this.core.facts.machineOf(taskId);
    const placed = machine !== LOCAL_MACHINE_ID;
    // Before any order of the start reaches that computer (`TaskStarts.beginStay`).
    this.core.options.tasks.starts.beginStay(taskId, record?.deviceId ?? null);
    // A folder repair (INF-549) works in its project's own folder, as the
    // personal workspace does, with none of that workspace's own rules.
    const inPlace = !live && !placed && this.core.facts.worksInPlace(taskId);
    const readerFolder = !spec.repoId && record?.shape?.unsafe_data_reader === true;
    // On a computer that runs work, its working copy is there, made by that
    // computer from where the project lives (docs/helper.md, "Its working
    // copies"). This Mac makes none, so the runtime holds no workspace a
    // failed start could remove here.
    let cwd: string | undefined;
    let elsewhere: PlacedCopy | undefined;
    let minted: BriefPart[];
    let briefRowId: number;
    let pictures: Awaited<ReturnType<CrewBrief["briefPictures"]>>;
    // Where the start is, so a start that loses a computer names the step (INF-5142 part 4).
    let step: StartStep = "checks";
    // Whether the working copy begins at its branch_from source (the brief says so).
    let fromSource = false;
    let restart: { id: string; ref: string } | undefined;
    const exact =
      !record?.branch && !live && !inPlace && !readerFolder ? record?.shape?.branch : undefined;
    const claim = exact && `${spec.repoId ?? ""}\0${exact}`;
    try {
      if (claim && exact) {
        if (this.startingBranches.has(claim))
          throw new Error(
            `Another task is starting on ${exact}. Give this task another branch name.`,
          );
        if (
          record?.shape?.into === exact ||
          (spec.repoId && this.core.options.repos.get(spec.repoId)?.workingBranch === exact)
        )
          throw new Error(
            `${exact} is the branch work goes into. Give this task another branch name.`,
          );
        this.startingBranches.set(claim, taskId);
      }
      if (record && deliverableOf(record) === "change") {
        const pending = await this.core.options.prepareContribution?.(taskId);
        if (pending) throw new Error(pending);
      }
      // Before the runtime's own default could stand in for the person's levels.
      if (spec.routed?.levelsWait) throw new LevelsWait();
      // Without a routed model or a model the local runtime serves in its
      // own right, do not open a session that cannot take the task.
      if (
        spec.routed &&
        !spec.routed.choice &&
        !placed &&
        (spec.routed.ownLevels || this.core.options.accountlessServes?.() === false)
      ) {
        throw noModelHere(spec.routed);
      }
      // A task on a computer that runs work takes a model only that
      // computer's own subscriptions serve; with none, it does not start,
      // and nothing is made there for it.
      if (placed && spec.routed && !spec.routed.choice)
        throw noModelThere(spec.routed, machine, this.core.options.machines?.placeOf(machine).who);
      const runsIn = record
        ? this.core.options.tasks.placement.settleRunsIn(
            taskId,
            spec.repoId ? this.core.options.repos.get(spec.repoId) : undefined,
          )
        : null;
      if (runsIn)
        await refuseUncontained(
          runsIn,
          spec.routed?.choice?.provider,
          placed ? undefined : this.core.options.environments,
          taskId,
        );
      if (record && !live && !inPlace && !readerFolder && !reads) {
        const work = restartWork(this.core.options.tasks, record);
        if (work?.ref) restart = { id: work.task.id, ref: work.ref };
        else if (work) stopForSourceHome(this.core, record);
      }
      if (placed) {
        const machines = this.core.options.machines;
        if (!machines?.folders(machine, taskId))
          throw new DeviceOutOfReachError("The computer this task runs on is out of reach.", {
            deviceId: machine,
          });
        if (
          record &&
          opensPullRequest(this.core.facts.taskDelivery(taskId)) &&
          deliverableOf(record) === "change" &&
          !machines.takesCheckDeclarations?.(machine)
        )
          throw new Error(
            `${machines.placeOf(machine).who ?? "That computer"} must be updated before it runs a change whose check and repair declarations it does not understand.`,
          );
        if (record?.shape?.result_schema && !machines.takesResults?.(machine))
          throw new Error(
            `${this.core.options.machines?.placeOf(machine).who ?? "That computer"} must be updated before it runs a task whose report carries a typed result.`,
          );
        // A part starting at an earlier part's approval begins on the approved
        // commit in that part's own working copy, so both run on one computer.
        const approved =
          record && !reads && !restart ? this.placedApprovedBase(record, machine) : undefined;
        // A task that branches from work kept here starts there all the
        // same: its brief carries that work across (INF-5142 part 5). One
        // whose source has nothing to branch from is refused as here. A
        // review's version or an approved base wins, as it does here.
        fromSource = !restart && !!record?.shape?.branch_from && !reads && !approved;
        if (fromSource && record?.shape?.branch_from) {
          stopForSourceHome(this.core, record);
          const source = branchFromSource(
            this.core.options.tasks,
            record.shape.branch_from,
            record.repoId,
            record.id,
          );
          if ("refused" in source) throw new Error(source.refused);
          if (!machines.sourceRef)
            throw new Error(
              `${machines.placeOf(machine).who ?? "That computer"} must be updated before it starts a task that branches from another.`,
            );
        }
        // A part that combines others starts there at the branch work goes
        // into, and its brief carries each listed part's work across.
        if (!restart && record?.shape?.merge_from?.length && !reads && !approved) {
          this.checkMergeSources(record);
          if (!machines.sourceRef)
            throw new Error(
              `${machines.placeOf(machine).who ?? "That computer"} must be updated before it starts a task that combines others.`,
            );
        }
        // Named before anything is reserved, so a name the project cannot
        // take leaves no preparation behind; the computer answers a copy it
        // already made on its own name, which the start saves.
        const branch =
          record?.branch ||
          (await this.core.options.workspace.taskBranchName(
            taskId,
            repoDir,
            this.branchStem(taskId, record, title),
          ));
        this.core.options.tasks.placement.beginPlacementPreparation(taskId);
        step = "working-copy";
        elsewhere = await machines.prepare(machine, taskId, spec.repoId, reads ?? approved, branch);
        cwd = elsewhere.cwd;
      } else if ((live || inPlace) && repoDir) {
        // The personal workspace (Step 4), or a folder repair: the crewmate
        // works in the repository itself. No worktree, no branch; the record's
        // workspace columns stay empty so no close ever tries to remove one.
        // Other work in the folder is refused while it is missing, as a task
        // needing it is below; only the repair bringing it back starts (INF-584).
        if (
          inPlace &&
          spec.repoId &&
          !isFolderRepair(record?.shape?.in_place) &&
          !existsSync(repoDir)
        ) {
          throw new Error(
            this.core.inPlaceWork.folderMissing(
              spec.repoId,
              "start",
              this.core.options.tasks.get(taskId),
            ),
          );
        }
        const cwd = inPlace ? this.core.inPlaceWork.inPlaceDir(taskId, repoDir) : repoDir;
        task.workspace = { taskId, cwd, branch: "", repoDir };
      } else if (readerFolder) {
        // An unsafe data reader with no project reads in an empty folder of
        // its own: a copy of the default workspace would hand it files other
        // tasks' work left there (docs/agents-reach.md, "An unsafe data reader").
        const cwd = crewmateReaderDir(this.core.options.paths, taskId);
        mkdirSync(cwd, { recursive: true });
        task.workspace = { taskId, cwd, branch: "", repoDir: cwd };
      } else {
        // A task that needs the project's folder here is refused while it
        // is missing, naming it and the repair that brings it back (INF-572).
        if (spec.repoId && repoDir && !existsSync(repoDir)) {
          throw new Error(
            this.core.inPlaceWork.folderMissing(
              spec.repoId,
              "start",
              this.core.options.tasks.get(taskId),
            ),
          );
        }
        const headSha = reads?.headSha;
        // A task that branches from another starts at that task's last commit (INF-799).
        const branchFrom = headSha
          ? { fromSource: false }
          : await this.branchFromBase(record, repoDir, restart?.ref);
        fromSource = branchFrom.fromSource;
        this.core.options.tasks.placement.beginPlacementPreparation(taskId);
        step = "working-copy";
        task.workspace = await this.core.options.workspace.createTaskWorktree(
          taskId,
          repoDir,
          headSha ? { headSha } : branchFrom.base,
          preparedPublicationRemote(this.core.options.tasks.get(taskId)),
          record?.branch || this.branchStem(taskId, record, title),
        );
      }
      cwd ??= task.workspace?.cwd ?? "";
      const routed = spec.routed;
      const routedModel = routed?.choice;
      // Routing placed it on no model here: a model its user named, or placed
      // in a level, that this Mac's account-less runtime serves is the one it
      // runs on.
      const namedHere = record?.shape?.override_model_id?.trim();
      const accountless = namedHere
        ? this.core.placement.accountlessNamed(namedHere, machine, routed)
        : routed?.runtimeModel;
      // Never silently downgrade intelligence (P7): a task served from a
      // lesser bucket than it called for says so in the feed.
      if (routed?.servedBucket && isDowngrade(routed.bucket, routed.servedBucket)) {
        const withheld = routed.withheld;
        const gateway =
          withheld && !withheld.place
            ? this.core.options.accounts?.gatewayRefusal?.(withheld.provider)
            : undefined;
        this.core.options.broadcastEvent({
          type: "firstmate_note",
          text: downgradeLine(title, routed.servedBucket, routed, gateway),
        });
      }
      // The account-selection step (broker phase 4): one rule on every computer
      // picks the account serving the routed model, a placed task's among that
      // computer's own, never this Mac's; while its sign-ins are unread, placement's stands.
      const selectingAccount = routedModel
        ? this.core.options.accounts?.selectForSpawn(
            taskId,
            routedModel.provider,
            { model: routedModel.id },
            placed ? machine : null,
          )
        : undefined;
      const picked =
        selectingAccount instanceof Promise ? await selectingAccount : selectingAccount;
      const unread =
        placed &&
        picked === undefined &&
        (await this.core.options.machines?.signInsOf(machine).catch(() => null)) == null;
      const accountId = unread ? spec.placementAccount : picked;
      if (
        routedModel &&
        !placed &&
        this.core.options.accounts &&
        !accountId &&
        this.core.options.accountlessServes?.(routedModel) !== true
      ) {
        const gateway = this.core.options.accounts.gatewayRefusal?.(routedModel.provider);
        if (gateway) throw new Error(gatewayCannotStartText(gateway));
        throw new Error(
          "No eligible account can serve the selected model now. Check your accounts and their allowance in Settings → Intelligence.",
        );
      }
      if (accountId) task.accountId = accountId;
      // Care must be stamped before opening the session: its first request
      // already carries the model's chosen effort.
      const rigor = this.core.briefs.deriveRigor(taskId);
      const servedLevel = routed?.servedBucket ?? routed?.bucket ?? "medium";
      // The captain's word on this task's effort outranks the model's
      // Settings choice, which outranks the level's default. Read as the
      // record stands now, as the requested speed is, never from the copy
      // taken before the working copy was prepared.
      const chosenReasoning = routedModel
        ? (this.core.options.tasks.get(taskId)?.shape?.override_reasoning ??
          this.core.options.router?.reasoningChoice?.(routedModel, servedLevel))
        : undefined;
      // A task with no project elsewhere merges into this Mac's default workspace.
      const workspaceRepoDir =
        task.workspace?.repoDir ??
        repoDir ??
        (elsewhere ? await this.core.options.workspace.ensureDefaultRepo() : "");
      // A close during the workspace lookup must not send an open to another computer.
      this.core.sessions.endIfLetGo(task);
      step = "conversation";
      const session = await this.core.sessions.openCrewmate(
        task,
        {
          taskId,
          machineId: machine,
          ...(rigor === "quick" && !chosenReasoning ? { quick: true } : {}),
          cwd,
          ...(routedModel ? { model: routedModel } : accountless ? { model: accountless } : {}),
          ...(routedModel
            ? {
                thinkingLevel: chosenReasoning ?? levelDefaultReasoning(servedLevel),
              }
            : {}),
          ...this.core.toolHooks.crewmateHooks(task, personal),
        },
        accountId,
        undefined,
        undefined,
        // The captain may have placed the part's model at premium while its
        // working copy, account and session were prepared: read last, at the open.
        (model) => stopUnaskedPremium(this.core, taskId, model),
      );
      task.session = session;
      // An effort named after the start read it waits for this first turn's end.
      this.core.moves.efforts.opened(taskId, task);
      // Done can close the task while its session opens. Check before the
      // dispatch write, with no await between the check and the write.
      this.core.sessions.endIfLetGo(task);
      // The record's dispatch facts, once the crewmate really exists: the
      // model the session runs on outranks the routing choice it came from.
      this.core.options.tasks.starts.dispatch(taskId, {
        workspace: {
          repoDir: workspaceRepoDir,
          worktreeDir: live || inPlace || readerFolder || !task.workspace ? "" : task.workspace.cwd,
          branch: task.workspace?.branch ?? elsewhere?.branch ?? "",
          ...(elsewhere ? { elsewhere: true } : {}),
        },
        accountId: accountId ?? null,
        assignee: crewmate,
        model: session.modelRef() ?? routedModel,
        reasoning: session.reasoning(),
      });
      // Only a part's script names a model this record has no routing row
      // for, and only the model the session says it opened on is recorded.
      const opened = session.modelRef();
      if (
        accountless &&
        routed &&
        record?.shape?.program_part?.model &&
        opened?.provider === accountless.provider &&
        opened.id === accountless.id
      )
        this.core.options.router?.recordNamedAccountless(taskId, opened, routed);
      this.core.sessions.recordCrewSession(task, session, task.conversationBegan ?? "start");
      // Right after `dispatched`, so the timeline reads in a fixed order:
      // where the working copy came from and the commit it starts at.
      const acquired = task.workspace?.acquired ?? elsewhere?.acquired;
      if (acquired) {
        const where = elsewhere ? this.core.options.machines?.nameOf(machine) : undefined;
        this.core.options.tasks.note(
          taskId,
          worktreeSaid(acquired, where, task.workspace?.branch ?? elsewhere?.branch),
          {
            news: false,
            data: {
              worktree: acquired.source,
              ms: acquired.ms,
              base: {
                ref: acquired.base.ref,
                sha: acquired.base.sha,
                fetch: acquired.base.fetch,
                ...(acquired.base.fetchError ? { fetchError: acquired.base.fetchError } : {}),
              },
            },
          },
        );
      }
      task.unsubscribe = await this.core.toolHooks.follow(task, session);
      // From here every save in the workspace carries the task (the
      // running dot), until the task closes.
      step = "brief";
      pictures = await this.core.briefs.briefPictures(
        taskId,
        spec.attachments ?? [],
        spec.messageFiles ?? [],
      );
      // The brief names each source's work, and one can have closed since this start began.
      await sourcesPutAway(this.core, taskId);
      minted = await this.core.briefs.mintBrief(
        taskId,
        typeof brief === "string" ? brief : brief(),
        spec.repoId,
        pictures,
        fromSource,
        restart,
      );
      if (this.core.tasks.get(taskId) !== task)
        throw new Error("The task closed while its source work was being copied.");
      // The brief rides the durable inbox as the task's first row (captain
      // refinement on review): the first turn gets the same retry ladder and
      // boot re-presentation as every later steer. Queued rows keep their
      // brief in tasks.prompt while gated; this row is minted only here, at
      // dispatch, so nothing is bookkept twice. Active repo notes append
      // here, origin-labeled (stage 0 / Q5).
      // The captain's pictures ride the row by reference, so a retried or
      // re-presented first turn still carries them (docs/inbox.md).
      // Who the answer is for is decided, worded and saved in the one write
      // that hands the brief to the inbox: a captain's start clears the
      // host's mark only there (`TaskCapture.commitBrief`). A failed write
      // rolls back and is a failed start like any other here.
      const ready = minted;
      briefRowId = this.core.options.tasks.capture.commitBrief(
        taskId,
        spec.captainStart === true,
        (crewAnswer) => {
          minted = this.core.briefs.withAudience(taskId, ready, crewAnswer);
          const rowId = this.core.options.inbox.enqueue(
            taskId,
            pictures.riding.length > 0
              ? withAttachmentsKept(briefText(minted), pictures.riding)
              : briefText(minted),
          );
          this.core.options.inbox.markDelivered([rowId]);
          return rowId;
        },
      );
      this.captainStarts.delete(taskId);
      this.heldAfterNotNow.delete(taskId);
      personal?.beginLiveTask(taskId);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      const current = this.core.tasks.get(taskId) === task;
      // The computer it runs on refused the start until it is updated: it
      // goes back in line with its computer and waits for that update, as a
      // turn it refused does (`CrewUpdates.waitForUpdate`); no loss is counted.
      // Only another computer refuses this way, so naming `machine` implies it is placed.
      const behind = current ? computerBehind(caught) : undefined;
      const updateFirst = behind?.deviceId === machine ? behind : undefined;
      // The computer it runs on waits for its person's yes, or they said Not
      // now (docs/managed-policy.md, "A yes on this computer"): nothing
      // began. While it waits, it goes back in line with the refusal's
      // words. After Not now, Automatic placement chooses another computer
      // for it; a task named for that computer waits in the backlog for the
      // captain's Start, so the person there is not asked again on its own
      // (`heldAfterNotNow`).
      const yes = current && placed && !updateFirst ? localYesRefusalOf(caught) : undefined;
      if (yes) {
        await task.unsubscribe?.();
        task.session?.dispose();
        this.core.tasks.delete(taskId);
        const refused = yes.refusal.state === "refused";
        const automatic = record !== undefined && this.core.placement.automaticFor(record);
        if (refused && automatic) {
          this.core.options.automaticPlacement?.refusedThere(taskId, machine);
          // Automatic leaves that computer out of this task's comparisons
          // now, so its choice there goes too, even once preparation began:
          // a commitment kept, ended or not, binds the next start to a
          // computer it no longer compares, and the task never starts. A
          // working copy made there goes by the leftover rule.
          if (record?.placement)
            this.core.options.tasks.placement.clearPlacement(
              taskId,
              record.placement.snapshot.orderId,
            );
        }
        // A Start after Not now that met it still standing tries again, unasked so far.
        const startedAgain = refused && this.heldAfterNotNow.has(taskId);
        const held = refused && !automatic && !startedAgain;
        if (held) this.heldAfterNotNow.add(taskId);
        else if (!refused) this.heldAfterNotNow.delete(taskId);
        const line = held
          ? saidLine(said("localYesHeldOn", { computer: yes.refusal.computer }))
          : refused && !startedAgain
            ? {
                text: yes.message,
                said: said("localYesRefusedOn", { computer: yes.refusal.computer }),
              }
            : saidLine(said("localYesWaitingOn", { computer: yes.refusal.computer }));
        this.core.options.tasks.starts.returnStart(taskId, {
          kind: "retry",
          ...line,
          ...(held ? { backlog: true as const } : {}),
        });
        // A Start from the backlog keeps its go: the next sweep starts it again.
        if (!held) this.core.options.tasks.starts.queueForStart(taskId);
        this.core.cards.scheduleBroadcast();
        this.core.facts.broadcastCrewCounts();
        return { taskId, crewmate: "queued" };
      }
      // A start that lost a computer it needs - the one it runs on, or the
      // one its brief reads from - goes back in line and waits for that
      // computer, once per step: lost again at the same step, it could not
      // start, and the first mate hears which step (INF-5142 part 4).
      const loss = current && !updateFirst ? lostComputer(caught) : undefined;
      const needs = loss ? (loss.deviceId ?? (placed ? machine : undefined)) : undefined;
      const prior = this.lostAt.get(taskId);
      const lostAgain = needs !== undefined && prior?.step === step && prior.device === needs;
      // An unconfirmed reply while an Automatic order is reconciled keeps
      // what an earlier loss recorded (below).
      const reconciling =
        needs === undefined &&
        record?.placement !== undefined &&
        caught instanceof PreparationUnknown;
      if (current && !reconciling) {
        if (needs !== undefined && !lostAgain)
          this.lostAt.set(taskId, {
            step,
            device: needs,
            ...(loss?.sourceId ? { source: loss.sourceId } : {}),
            backlog:
              spec.backlog === true ||
              record?.startPolicy === "on-request" ||
              prior?.backlog === true,
            ignoreAsk: prior?.ignoreAsk === true,
          });
        else this.lostAt.delete(taskId);
      }
      const who = needs
        ? (this.core.options.machines?.nameOf(needs) ?? `the ${COMPUTER.one} it needs`)
        : "";
      if (record?.placement && caught instanceof PreparationUnknown && current && !lostAgain) {
        // A missing reply proves neither success nor failure. Keep the choice,
        // order and demand; the next attempt reconciles this same preparation.
        // A typed loss counts toward the second-loss word above all the same.
        this.core.tasks.delete(taskId);
        this.core.options.tasks.starts.returnStart(taskId, {
          kind: "retry",
          text: UNCONFIRMED_START_RETURNED,
        });
        this.core.options.tasks.starts.markStartChecking(taskId);
        // A Start from the backlog keeps its go: the next sweep reconciles it.
        this.core.options.tasks.starts.queueForStart(taskId);
        this.core.placement.sayAutomaticWait(this.core.options.tasks.get(taskId) ?? record);
        return { taskId, crewmate: "queued" };
      }
      const backInLine = needs !== undefined && !lostAgain;
      // A start that goes back in line keeps its computer choice and order.
      if (
        record?.placement &&
        !backInLine &&
        !updateFirst &&
        (!placed ||
          elsewhere ||
          !this.core.options.tasks.get(taskId)?.placement?.preparationStarted)
      )
        this.core.options.tasks.placement.releasePlacement(
          taskId,
          record.placement.snapshot.orderId,
          "ended",
        );
      if (!current) throw new StartFailure(message, { cause: caught });
      const forge =
        caught instanceof ForgeAuthRequiredError || caught instanceof OrganizationBlocksError;
      // Its answer named the task, or the captain started it from the
      // backlog: the working copy stays for the start that tries again.
      const held =
        caught instanceof PremiumUnasked ||
        caught instanceof SourceNotHome ||
        caught instanceof LevelsWait
          ? caught
          : undefined;
      const keep = !forge && !held && (spec.asked || spec.backlog);
      if (spec.fresh && !forge && !keep && !backInLine && !held && !updateFirst) {
        await this.core.sessions.cleanupFailedSpawn(task);
        this.spent.failed(taskId, caught); // Asks the captain, as a queued start does; nothing is listed.
        throw new StartFailure(message, { cause: caught });
      }
      await task.unsubscribe?.();
      task.session?.dispose();
      this.core.tasks.delete(taskId);
      this.core.cards.deleteRowsForTask(taskId);
      if (task.workspace && !keep)
        await this.core.options.workspace.removeTaskWorktree(task.workspace).catch(() => {});
      if (held) {
        // Nothing began: it goes back in line, its reservation let go above, and waits.
        this.core.options.tasks.starts.returnStart(taskId, {
          kind: "retry",
          text: message,
          ...(held.wait.said ? { said: held.wait.said } : {}),
        });
        const now = this.core.options.tasks.get(taskId);
        if (now && caught instanceof SourceNotHome)
          heldForSourceHome(this.core, taskId, now, false, caught.wait);
        else if (now && caught instanceof PremiumUnasked)
          heldForPremium(this.core, taskId, now, false, caught.wait);
        else if (now) heldForLevels(this.core, now, spec.routed, false);
        return { taskId, crewmate: "queued" };
      }
      if (updateFirst) {
        const name = this.core.options.machines?.nameOf(machine) ?? machine;
        this.core.options.tasks.starts.returnStart(taskId, {
          kind: "behind",
          ...saidLine(said("updateStartReturned", { name })),
        });
        this.core.updates.waitForUpdate(taskId, updateFirst);
        this.core.cards.scheduleBroadcast();
        this.core.facts.broadcastCrewCounts();
        return { taskId, crewmate: "queued" };
      }
      if (backInLine) {
        // A working copy there stays for the start that tries again, which
        // the computer answers where it is; nothing began a crewmate turn.
        this.core.options.tasks.starts.returnStart(taskId, {
          kind: "lost",
          text: lostStartLine(who, step),
          step,
          keepWorkspace: placed,
        });
        this.core.cards.scheduleBroadcast();
        this.core.facts.broadcastCrewCounts();
        return { taskId, crewmate: "queued" };
      }
      const reason = lostAgain ? lostTwiceReason(who, step, startFailureReason(caught)) : undefined;
      this.settle.settleFailedStart(
        taskId,
        reason ? new StartFailure(reason) : caught,
        machine,
        spec.swept === true,
      );
      // A review held for its sign-in is queued: nobody waits on it to fail.
      if (forge && spec.fresh) return { taskId, crewmate: "queued" };
      throw new StartFailure(reason ?? message, { cause: caught });
    } finally {
      if (claim && this.startingBranches.get(claim) === taskId) this.startingBranches.delete(claim);
    }
    this.lostAt.delete(taskId);
    this.spent.started(taskId);
    this.core.options.broadcastEvent({
      type: "task_started",
      taskId,
      title,
      machineId: machine,
      crewmate,
    });
    this.core.facts.broadcastCrewCounts();
    void this.core.turns.prepareFirstTurn(task, minted, [briefRowId], pictures.images);
    return { taskId, crewmate };
  }

  /**
   * Dispatch one queued row through the shared start path; resolves true
   * when the start failed and its failure was told. `requested` is a start
   * someone asked for (`startQueuedNow`): its asker already knows, so no
   * queued-started wake follows, and a failure says who asked. `from` writes
   * the start on the history as the captain's task card click. `message` is
   * the spawning message's pictures and files, for a start made before that
   * message attaches to the task; a later one reads them from the record.
   */
  async dispatchQueuedTask(
    taskId: string,
    options: DispatchOptions = {},
  ): Promise<boolean | undefined> {
    // The ready sweep finds a row whose start is already running - one the
    // first mate started behind its answer, or the captain's Start - and
    // waits on that start instead of comparing computers for it again. A
    // start still waiting for its `after` it passes over: that wait lasts
    // as long as another task takes to stop, without limit on a computer
    // out of reach, and every row listed behind this one would wait with it.
    const running = this.dispatching.get(taskId);
    if (running && !options.requested) return this.waitingOnAfter.has(taskId) ? undefined : running;
    const run = () =>
      keepAskedGo(this.core, taskId, options, this.queued.dispatchOnce(taskId, options));
    if (options.after) this.waitingOnAfter.add(taskId);
    const dispatch = options.after
      ? options.after.finally(() => this.waitingOnAfter.delete(taskId)).then(run)
      : run();
    this.dispatching.set(taskId, dispatch);
    try {
      return await dispatch;
    } finally {
      if (this.dispatching.get(taskId) === dispatch) this.dispatching.delete(taskId);
      this.core.options.automaticPlacement?.startRan(taskId);
      this.startsBehind.startRan(taskId);
    }
  }

  /** A start the first mate asked for, run behind its answer (`startsBehind.ts`). */
  startBehind(taskId: string, options?: Parameters<StartsBehind["startBehind"]>[1]): Promise<void> {
    return this.startsBehind.startBehind(taskId, options);
  }

  /** The start running behind the first mate's answer, while it runs (`startsBehind.ts`). */
  startingBehind(taskId: string): Promise<void> | undefined {
    return this.startsBehind.startingBehind(taskId);
  }

  /** Every start running behind an answer now: the quit waits for them (`startsBehind.ts`). */
  runningBehind(): Iterable<Promise<void>> {
    return this.startsBehind.running();
  }

  /** Resolves once a start of the task has run (`startsBehind.ts`). */
  nextStart(taskId: string): Promise<void> {
    return this.startsBehind.nextStart(taskId);
  }

  /** A record born active whose start the first mate's answer did not wait for (`startsBehind.ts`). */
  startTaskBehind(
    taskId: string,
    title: string,
    start: () => Promise<unknown>,
    named?: string,
  ): Promise<void> {
    return this.startsBehind.startTaskBehind(taskId, title, start, named);
  }

  /**
   * An allowance reading for a computer: failed starts that found no room
   * there are weighed first (`RoomRetries`), so a task queued to start again
   * is no longer one a spent allowance's group tells the first mate to start.
   */
  async allowanceRead(deviceId: string): Promise<void> {
    await this.rooms.read(deviceId);
    await this.spent.allowanceRead(deviceId);
  }

  /** update_task start_now and the captain's Start (`requestedStarts.ts`). */
  startQueuedNow(
    taskRef: string,
    options?: Parameters<RequestedStarts["startQueuedNow"]>[1],
  ): Promise<string> {
    return this.requested.startQueuedNow(taskRef, options);
  }

  /** The captain's Start now on a task that waits for room (`requestedStarts.ts`). */
  startAnyway(...args: Parameters<RequestedStarts["startAnyway"]>): Promise<string> {
    return this.requested.startAnyway(...args);
  }

  /** Dropped work started again as a fresh record (`requestedStarts.ts`). */
  startAgain(
    taskRef: string,
    audience?: "tool" | "captain",
    panel?: string,
    captainAsked?: boolean,
  ): ReturnType<RequestedStarts["startAgain"]> {
    return this.requested.startAgain(taskRef, audience, panel, captainAsked);
  }

  /**
   * When a client-run backend (Claude, or any conversation a computer that
   * runs work holds) last reported background work, if it has any now: the
   * host cannot see those commands, so the reported count stands in for its
   * job list, bounded the same way.
   */
  clientJobStart(taskId: string): number | undefined {
    const runtime = this.core.tasks.get(taskId);
    if (!runtime?.session || (runtime.clientJobs ?? 0) <= 0) return undefined;
    return runtime.clientJobsSince ?? this.core.now();
  }

  /**
   * The host's longest-running job, or the client's work when it has no job
   * list: by the job its runner named (INF-1536), else by where it runs - a
   * Claude client here, or the computer that runs the task's work.
   */
  oldestJob(taskId: string): RunningJob | undefined {
    const host = this.core.options.oldestRunningJob?.(taskId);
    const since = this.clientJobStart(taskId);
    if (since === undefined || (host && host.startedAt <= since)) return host;
    const named = this.core.tasks.get(taskId)?.clientJob;
    if (named) return { jobId: named.id, command: named.command, startedAt: since };
    const machine = this.core.facts.machineOf(taskId);
    return {
      jobId: `client-${taskId}`,
      command: unnamedBackgroundWork(
        machine === LOCAL_MACHINE_ID
          ? undefined
          : (this.core.options.machines?.nameOf(machine) ?? `another ${COMPUTER.one}`),
      ),
      startedAt: since,
    };
  }
}
