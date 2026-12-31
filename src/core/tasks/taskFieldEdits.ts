import { decisionCardsFor } from "@shared/decisionCards";
import { fixedHoldWords } from "@shared/holds";
import { type SaidPart, said, saidLine, saidPart } from "@shared/i18n/said";
import { savedPick } from "@shared/modelSlots";
import { placementRequirementsSchema } from "@shared/placement";
import { tagExpressionRefusal } from "@shared/tagExpression";
import { savedShortTitle, shortTitleRefusal, taskTitleRefusal } from "@shared/taskTitle";
import { cutText } from "@shared/textCut";
import { amendBriefGoal } from "../orchestrator/intentBrief";
import { KIND_SOURCE } from "../routing/kindClassifier";
import { tierFor } from "../routing/policy";
import type { ProjectStore } from "../storage/projectStore";
import type { TaskEventActor } from "../storage/taskEventStore";
import type { TaskRecord, TaskStore } from "../storage/taskRecords";
import type { TaskReferenceKind } from "../storage/taskReferenceStore";
import {
  changeWords,
  decisionCardsChange,
  deliveryChange,
  fieldEditSaid,
  mergingChange,
  reasoningChange,
  rigorChange,
} from "./fieldChanges";
import { refuseApartFromParent } from "./projectMove";
import { eventStartWait, waitingStep } from "./queueWait";
import { repositoryName } from "./repositoryMove";
import {
  isSideEffectWait,
  MOMENT_TAG_WITHOUT_TAG,
  MOMENT_WITHOUT_SIDE_EFFECT,
  momentMissingRefusal,
  UPDATE_MOMENT_FIELDS,
} from "./sideEffectMoment";
import { TaskGraphRefusal } from "./taskGraph";
import { MERGE_FROM_BESIDE_BRANCH_FROM, referenceRefusal } from "./taskRelationships";
import type { TaskService, UpdateTaskPatch } from "./taskService";
import { keyOrId, type TaskWriter, withShapeKey } from "./taskWriter";

export type TaskFieldEditContext = {
  writer: TaskWriter;
  projects: ProjectStore;
  service: Pick<
    TaskService,
    | "moveToProject"
    | "moveWithinProject"
    | "resolve"
    | "setParent"
    | "policiesOf"
    | "repoOf"
    | "isClosed"
    | "capture"
  >;
};

/**
 * The refusal when start_at_approval names a task that is not one of the
 * task's own blocked_by: the mark is on that wait, so filing and editing
 * refuse it in the same words.
 */
export function startAtApprovalNotABlocker(named: string): string {
  return `start_at_approval names ${named}, which is not one of this task's blocked_by: name the prerequisite whose approved merge starts it, and list it in blocked_by too.`;
}

/**
 * The refusal when a side-effect task names a wait whose approval starts it
 * (docs/task-graph.md, "A side-effect task"): its every wait needs the merge.
 */
// i18n-exempt: served to the first mate, never shown to a person
export const SIDE_EFFECT_START_AT_APPROVAL =
  "A side-effect task starts only once all its work merged, so it takes no start_at_approval: clear one or the other.";

/**
 * The refusal when a task that combines others names a wait whose approval
 * starts it (docs/task-graph.md, "A part that starts at approval"): it
 * starts only once each listed task has closed.
 */
// i18n-exempt: served to the first mate, never shown to a person
export const MERGE_FROM_START_AT_APPROVAL =
  "A task that combines others starts only once each has closed, so it takes no start_at_approval: clear one or the other.";

/**
 * The refusal when needs_merge names a task that is not one of the task's
 * own blocked_by, or the one its start_at_approval names: filing and
 * editing refuse it in the same words.
 */
export function needsMergeRefusal(named: string, startMark: boolean): string {
  // i18n-exempt: a tool answer served to the first mate, not shown to a person
  return startMark
    ? `needs_merge names ${named}, which start_at_approval names too: a task starts at a wait's approval or needs its merge, not both.`
    : `needs_merge names ${named}, which is not one of this task's blocked_by: name only waits whose merge it needs, and list each in blocked_by too.`;
}

/**
 * The waits a task needs merged, by key, from the names given: each one of
 * its own `blocks` prerequisites (`isWait`) and not the one its start mark
 * names. Refused in words otherwise.
 */
export function needsMergeKeys(
  names: readonly string[],
  resolve: (ref: string) => { id: string; key: string } | undefined,
  isWait: (id: string) => boolean,
  startMark: string | undefined,
): string[] {
  const marked = startMark ? resolve(startMark)?.id : undefined;
  const keys: string[] = [];
  for (const name of names.map((entry) => entry.trim()).filter(Boolean)) {
    const task = resolve(name);
    if (!task || !isWait(task.id)) throw new TaskGraphRefusal(needsMergeRefusal(name, false));
    if (task.id === marked) throw new TaskGraphRefusal(needsMergeRefusal(name, true));
    const key = task.key || task.id;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Edit the plain fields of a record; one `note` event lists what changed. */
export function updateTaskFields(
  { writer, projects, service }: TaskFieldEditContext,
  id: string,
  patch: UpdateTaskPatch,
  actor: TaskEventActor,
): string[] {
  // A new title is its author's words: past the room it is refused whole, never cut.
  const titleRefused = patch.title !== undefined ? taskTitleRefusal(patch.title) : undefined;
  if (titleRefused) throw new TaskGraphRefusal(titleRefused);
  const shortRefused = patch.shortTitle ? shortTitleRefusal(patch.shortTitle) : undefined;
  if (shortRefused) throw new TaskGraphRefusal(shortRefused);
  const at = writer.now();
  const run = writer.write((): string[] => {
    let record = writer.mustGet(id);
    const changes: string[] = [];
    // The note's list beside the tool answer's English, item for item.
    const items: SaidPart[] = [];
    const direction = patch.direction?.trim() ? cutText(patch.direction.trim(), 80) : undefined;
    const from = direction ? `, from ${direction}` : "";
    const change = (part: SaidPart, cited = false) => {
      items.push(part);
      changes.push(changeWords(part, cited ? from : ""));
    };
    if (patch.correctRequiredAction) {
      const action = record.delivery?.captainAction;
      if (
        !action ||
        record.status !== "done" ||
        (action.state !== "confirmed" && action.state !== "checked")
      )
        throw new TaskGraphRefusal("Only a completed required action can be corrected.");
      writer.patch(id, {
        status: "open",
        closedAt: null,
        closedReason: null,
        gate: { kind: "captain", ref: action.cardId },
        delivery: writer.mergeDelivery(record, {
          captainAction: {
            ...action,
            state: "blocked",
            generation: action.generation + 1,
            completedAt: undefined,
          },
        }),
        updatedAt: at,
      });
      const line = saidLine(said("recordNoteTaskConfirmationCorrected"));
      writer.addEvent({
        taskId: id,
        at,
        actor,
        kind: "note",
        text: line.text,
        data: { previous: action, said: line.said },
        feed: true,
      });
      change(saidPart("recordChangeActionReopened"));
      record = writer.mustGet(id);
    }
    const unmoved = record;
    // into is checked against the repository the task is in when the call is made (`checkTaskInto`).
    if (patch.into?.trim() && (patch.project !== undefined || patch.repository !== undefined))
      // i18n-exempt: a tool answer served to the first mate, not shown to a person
      throw new TaskGraphRefusal(
        "into is checked in the repository the task is in, so it cannot be set in the same update as a move; move the task first, then set into.",
      );
    const project =
      patch.project !== undefined
        ? (projects.byKey(patch.project) ?? projects.get(patch.project))
        : undefined;
    if (patch.project !== undefined && !project)
      throw new TaskGraphRefusal(`Unknown project "${patch.project}".`);
    if (project && project.id !== record.projectId) {
      const moved = service.moveToProject(id, project.id, actor, patch.repository);
      if (moved.key !== record.key)
        change(saidPart("recordChangeMovedToProject", { project: project.name, key: moved.key }));
      record = writer.mustGet(id);
    } else if (patch.repository !== undefined) {
      // Another repository of its own project: its key stays.
      const moved = service.moveWithinProject(id, patch.repository, actor);
      if (moved) change(saidPart("recordChangeMovedToRepository", { repository: moved }));
      record = writer.mustGet(id);
    }
    if (patch.parent !== undefined) {
      const parent = patch.parent.trim() ? service.resolve(patch.parent.trim()) : undefined;
      if (patch.parent.trim() && !parent)
        throw new TaskGraphRefusal(`Unknown parent "${patch.parent}".`);
      service.setParent(id, parent?.id ?? null, actor);
      change(
        parent
          ? saidPart("recordChangeParent", { key: keyOrId(parent) })
          : saidPart("recordChangeParentCleared"),
      );
      record = writer.mustGet(id);
    }
    // After the parent edit, so one update may move a part and clear or
    // replace its parent.
    if (record.projectId !== unmoved.projectId) refuseApartFromParent(writer, record, unmoved);
    const unstarted =
      record.status === "open" &&
      record.startedAt === null &&
      !record.placement &&
      record.kind === "work";
    if (patch.basis !== undefined && !unstarted) {
      throw new TaskGraphRefusal("A basis can only change on open work that has not started.");
    }
    if (patch.internalStep !== undefined && !unstarted) {
      throw new TaskGraphRefusal(
        "internal_step can only change on open work that has not started.",
      );
    }
    const handOff = [patch.resultSchema, patch.branchFrom, patch.branch];
    if (handOff.some((field) => field !== undefined) && !unstarted) {
      throw new TaskGraphRefusal(
        "A result shape, branch_from or branch can only change on open work that has not started.",
      );
    }
    if (patch.mergeFrom !== undefined && !unstarted) {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      throw new TaskGraphRefusal("merge_from can only change on open work that has not started.");
    }
    // A task that combines others starts at the branch work goes into, so it
    // never also branches from one (`handOffShape` checks a single call).
    const branchesFrom = patch.branchFrom ?? record.shape?.branch_from ?? "";
    const combines = patch.mergeFrom ?? record.shape?.merge_from ?? [];
    const naming = patch.branchFrom !== undefined || patch.mergeFrom !== undefined;
    if (naming && branchesFrom.trim() && combines.length > 0)
      throw new TaskGraphRefusal(MERGE_FROM_BESIDE_BRANCH_FROM);
    const startMark =
      patch.startAtApproval !== undefined
        ? patch.startAtApproval.trim()
        : (record.shape?.start_at_approval ?? "");
    const marking = patch.mergeFrom !== undefined || patch.startAtApproval !== undefined;
    if (marking && startMark && combines.some((ref) => ref.trim()))
      throw new TaskGraphRefusal(MERGE_FROM_START_AT_APPROVAL);
    if (patch.into !== undefined && !unstarted) {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      throw new TaskGraphRefusal("into can only change on open work that has not started.");
    }
    if (patch.startAtApproval !== undefined && !unstarted) {
      throw new TaskGraphRefusal(
        "start_at_approval can only change on open work that has not started.",
      );
    }
    if (patch.needsMerge !== undefined && !unstarted) {
      // i18n-exempt: a tool answer served to the first mate, not shown to a person
      throw new TaskGraphRefusal("needs_merge can only change on open work that has not started.");
    }
    // A step for the captain is an outside action waiting on work, so it
    // takes the side-effect task's tag wait while its card waits
    // (docs/required-actions.md, "A step's waits").
    const stepWaiting = waitingStep(record);
    if (patch.sideEffect !== undefined && !unstarted && !stepWaiting) {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      throw new TaskGraphRefusal(
        "side_effect can only change on open work that has not started, or on a step for the captain still waiting.",
      );
    }
    if (patch.moment !== undefined && !unstarted && !stepWaiting) {
      // i18n-exempt: served to the first mate's tool, never shown to a person
      throw new TaskGraphRefusal(
        "moment can only change on open work that has not started, or on a step for the captain still waiting.",
      );
    }

    if (
      patch.programBound !== undefined &&
      (record.status !== "open" ||
        !record.shape?.program ||
        !Number.isInteger(patch.programBound) ||
        patch.programBound < 1)
    ) {
      throw new TaskGraphRefusal(
        "program_bound changes only an open program's bound, to a whole number of at least 1.",
      );
    }
    if (
      patch.speed !== undefined &&
      (record.kind !== "work" || record.status === "done" || record.status === "dropped")
    ) {
      throw new TaskGraphRefusal("Crew speed can only change on unfinished work.");
    }
    if (patch.model !== undefined && (record.status !== "open" || record.kind !== "work")) {
      throw new TaskGraphRefusal(
        "A model can only be named on open work that no crewmate has taken.",
      );
    }
    // Started work takes it too: every reopen reads the task's own effort,
    // and the crew reopens a running conversation at it when its turn ends
    // (`EffortSwitches`).
    if (
      patch.reasoning !== undefined &&
      (record.kind !== "work" || record.status === "done" || record.status === "dropped")
    ) {
      throw new TaskGraphRefusal(
        "A reasoning effort can only be named on work that is open or started, never on finished or dropped work or on a question, decision or operation.",
      );
    }

    if (
      patch.runsOn !== undefined &&
      (record.status !== "open" || record.placement || record.kind !== "work")
    ) {
      throw new TaskGraphRefusal(
        "Where a task runs can change only before it starts; a started task finishes where it started.",
      );
    }

    const update: Parameters<TaskStore["update"]>[1] = {};
    // Relationships change through their checks once the row is written.
    const referenceEdits: [TaskReferenceKind, string | undefined, TaskRecord | undefined][] = [];
    if (patch.placementRequirements !== undefined) {
      if (
        record.status !== "open" ||
        record.kind !== "work" ||
        record.branch ||
        record.sessionFile ||
        record.placement
      )
        throw new TaskGraphRefusal("Computer requirements can change only before the task starts.");
      update.shape = withShapeKey(
        record.shape,
        "placement_requirements",
        patch.placementRequirements
          ? placementRequirementsSchema.parse(patch.placementRequirements)
          : undefined,
      );
      change(saidPart("recordChangeComputerRequirements"));
    }
    if (patch.basis !== undefined) {
      const basis = patch.basis.trim() ? service.resolve(patch.basis.trim()) : undefined;
      if (patch.basis.trim() && !basis)
        throw new TaskGraphRefusal(`Unknown basis "${patch.basis}".`);
      if (basis?.id === id) throw new TaskGraphRefusal("A task cannot be its own basis.");
      const ref = basis ? keyOrId(basis) : undefined;
      if (ref !== record.shape?.basis) {
        referenceEdits.push(["basis", ref, basis]);
        change(ref ? saidPart("recordChangeBasis", { ref }) : saidPart("recordChangeBasisCleared"));
      }
    }
    if (patch.resultSchema !== undefined) {
      update.shape = withShapeKey(
        update.shape ?? record.shape,
        "result_schema",
        patch.resultSchema || undefined,
      );
      change(
        saidPart(
          patch.resultSchema ? "recordChangeResultShapeSet" : "recordChangeResultShapeCleared",
        ),
      );
    }
    if (patch.internalStep !== undefined) {
      // Marking a step the host marked records the first mate's own
      // declaration, which a captain's later Start keeps (`hostMarked`).
      if (
        patch.internalStep !== (record.shape?.internal_step === true) ||
        (patch.internalStep && service.capture.hostMarked(id))
      ) {
        update.shape = withShapeKey(
          update.shape ?? record.shape,
          "internal_step",
          patch.internalStep ? true : undefined,
        );
        change(
          saidPart(
            patch.internalStep ? "recordChangeInternalStep" : "recordChangeInternalStepCleared",
          ),
        );
      }
    }
    if (patch.branchFrom !== undefined) {
      const branchFrom = patch.branchFrom.trim() || undefined;
      if (branchFrom !== record.shape?.branch_from) {
        referenceEdits.push([
          "branch-source",
          branchFrom,
          branchFrom ? service.resolve(branchFrom) : undefined,
        ]);
        change(
          branchFrom
            ? saidPart("recordChangeBranchesFrom", { ref: branchFrom })
            : saidPart("recordChangeBranchFromCleared"),
        );
      }
    }
    if (patch.mergeFrom !== undefined) {
      const keys = patch.mergeFrom.map((ref) => ref.trim()).filter(Boolean);
      const before = record.shape?.merge_from ?? [];
      if (keys.join("\n") !== before.join("\n")) {
        update.shape = withShapeKey(
          update.shape ?? record.shape,
          "merge_from",
          keys.length ? keys : undefined,
        );
        change(
          keys.length
            ? saidPart("recordChangeCombines", { keys: keys.join(", ") })
            : saidPart("recordChangeMergeFromCleared"),
        );
      }
    }
    if (patch.startAtApproval !== undefined) {
      const named = patch.startAtApproval.trim();
      const prerequisite = named ? service.resolve(named) : undefined;
      // The mark is on one of the task's own waits (docs/task-graph.md, "A
      // part that starts at approval"), as filing checks it.
      if (
        named &&
        (!prerequisite ||
          !writer.links.listTo(id, "blocks").some((link) => link.fromId === prerequisite.id))
      )
        throw new TaskGraphRefusal(startAtApprovalNotABlocker(named));
      if (named && (update.shape ?? record.shape)?.side_effect)
        throw new TaskGraphRefusal(SIDE_EFFECT_START_AT_APPROVAL);
      const mark = prerequisite ? keyOrId(prerequisite) : undefined;
      const current = update.shape ?? record.shape;
      if (mark !== current?.start_at_approval) {
        update.shape = withShapeKey(current, "start_at_approval", mark);
        change(
          mark
            ? saidPart("recordChangeStartsAtApproval", { key: mark })
            : saidPart("recordChangeStartAtApprovalCleared"),
        );
      }
    }
    if (patch.sideEffect !== undefined) {
      const current = update.shape ?? record.shape;
      const mark = patch.sideEffect || undefined;
      if (mark && current?.start_at_approval)
        throw new TaskGraphRefusal(SIDE_EFFECT_START_AT_APPROVAL);
      if (mark !== current?.side_effect) {
        update.shape = withShapeKey(current, "side_effect", mark);
        change(saidPart(mark ? "recordChangeSideEffect" : "recordChangeSideEffectCleared"));
      }
      // A moment belongs to the mark, so clearing the mark clears it.
      if (!mark && patch.moment === undefined && update.shape?.side_effect_moment)
        update.shape = withShapeKey(update.shape, "side_effect_moment", undefined);
    }
    if (patch.moment !== undefined) {
      const current = update.shape ?? record.shape;
      if (!current?.side_effect) throw new TaskGraphRefusal(MOMENT_WITHOUT_SIDE_EFFECT);
      // An explicit merge is saved too, so a reader tells it from a moment never named.
      if (patch.moment !== current.side_effect_moment) {
        update.shape = withShapeKey(current, "side_effect_moment", patch.moment);
        change(
          saidPart(
            patch.moment === "tag" ? "recordChangeStartsAtTag" : "recordChangeStartsAtMerge",
          ),
        );
      }
    }
    if (patch.momentTag !== undefined) {
      const current = update.shape ?? record.shape;
      const expression = patch.momentTag.trim() || undefined;
      if (expression && current?.side_effect_moment !== "tag")
        throw new TaskGraphRefusal(MOMENT_TAG_WITHOUT_TAG);
      const refused = tagExpressionRefusal(expression);
      if (refused) throw new TaskGraphRefusal(refused);
      if (expression !== current?.side_effect_tag) {
        update.shape = withShapeKey(current, "side_effect_tag", expression);
        change(
          expression
            ? saidPart("recordChangeWaitsForTag", { expression })
            : saidPart("recordChangeMomentTagCleared"),
        );
      }
    }
    // Marking work a side-effect task declares an outside action, so it names its moment too.
    if (patch.sideEffect === true && !record.shape?.side_effect) {
      const unsaid = momentMissingRefusal(
        // i18n-exempt: served to the first mate's tool, never shown to a person
        "This side-effect task",
        {
          moment: (update.shape ?? record.shape)?.side_effect_moment,
          event:
            eventStartWait(record) !== undefined ||
            record.delivery?.captainAction?.requirements.some((entry) => entry.action.waits_for) ===
              true,
        },
        writer.links
          .listTo(id, "blocks")
          .some((link) => isSideEffectWait(writer.resolve(link.fromId))),
        UPDATE_MOMENT_FIELDS,
      );
      if (unsaid) throw new TaskGraphRefusal(unsaid);
    }
    // An expression belongs to the tag moment, so leaving that moment clears it.
    if (
      (update.shape ?? record.shape)?.side_effect_moment !== "tag" &&
      (update.shape ?? record.shape)?.side_effect_tag
    )
      update.shape = withShapeKey(update.shape ?? record.shape, "side_effect_tag", undefined);
    if (patch.needsMerge !== undefined || patch.startAtApproval !== undefined) {
      const current = update.shape ?? record.shape;
      const waits = new Set(writer.links.listTo(id, "blocks").map((link) => link.fromId));
      // Checked again when only the start mark moves, so the two never name one wait.
      const keys = needsMergeKeys(
        patch.needsMerge ?? current?.needs_merge ?? [],
        (ref) => service.resolve(ref),
        (wait) => waits.has(wait),
        current?.start_at_approval,
      );
      const before = current?.needs_merge ?? [];
      if (keys.join("\n") !== before.join("\n")) {
        update.shape = withShapeKey(current, "needs_merge", keys.length ? keys : undefined);
        change(saidPart("recordChangeNeedsMerge", { keys: keys.length ? keys.join(", ") : "[]" }));
      }
    }
    const branch = patch.branch || undefined;
    if (patch.branch !== undefined && branch !== record.shape?.branch) {
      update.shape = withShapeKey(update.shape ?? record.shape, "branch", branch);
      change(
        branch ? saidPart("recordChangeBranch", { branch }) : saidPart("recordChangeBranchCleared"),
      );
    }
    const into = patch.into?.trim() || undefined;
    if (patch.into !== undefined && into !== record.shape?.into) {
      update.shape = withShapeKey(update.shape ?? record.shape, "into", into);
      change(
        into ? saidPart("recordChangeGoesInto", { into }) : saidPart("recordChangeIntoCleared"),
      );
    }
    if (patch.programBound !== undefined) {
      const current = update.shape ?? record.shape;
      if (current?.program && current.program.bound !== patch.programBound) {
        update.shape = { ...current, program: { ...current.program, bound: patch.programBound } };
        change(saidPart("recordChangeBound", { bound: String(patch.programBound) }));
      }
    }
    if (patch.speed !== undefined) {
      update.shape = withShapeKey(
        update.shape ?? record.shape,
        "override_speed",
        patch.speed === null ? undefined : patch.speed,
      );
      change(
        patch.speed === null
          ? saidPart("recordChangeSpeedDefault")
          : saidPart("recordChangeSpeed", { speed: patch.speed }),
        true,
      );
    }
    if (patch.reasoning !== undefined) {
      // Persistent is kept as Max with its mark, so a version that knows no Persistent runs Max.
      const saved = patch.reasoning ? savedPick(patch.reasoning) : undefined;
      const current = update.shape ?? record.shape;
      const wasPersistent =
        current?.override_persistent === true && current.override_reasoning === "max";
      if (
        saved?.level !== current?.override_reasoning ||
        (saved?.persistent ?? false) !== wasPersistent
      ) {
        let shape = withShapeKey(current, "override_reasoning", saved?.level);
        shape = withShapeKey(shape, "override_persistent", saved?.persistent ? true : undefined);
        // Naming Persistent anew starts a new time budget; any other effort ends it.
        shape = withShapeKey(shape, "persistent_since", undefined);
        update.shape = shape;
        change(reasoningChange(saved), true);
      }
    }
    if (patch.model !== undefined) {
      const model = patch.model.trim() || undefined;
      const current = update.shape ?? record.shape;
      if (model !== current?.override_model_id) {
        // The rest of the shape stays: only the model the captain named
        // changes, and with it the tier the record computes from it. A
        // kind skipped only because a model was named is asked for again
        // once none is.
        const shape = withShapeKey(
          withShapeKey(current, "placement_fallback_accepted", undefined),
          "override_model_id",
          model,
        );
        update.shape =
          !model && shape.kind_source === `${KIND_SOURCE.skipped}override`
            ? { ...shape, kind_source: "none" }
            : shape;
        update.difficulty = tierFor(update.shape).bucket ?? null;
        change(
          model ? saidPart("recordChangeModel", { model }) : saidPart("recordChangeModelCleared"),
          true,
        );
      }
    }
    if (patch.runsOn !== undefined) {
      const ask = patch.runsOn.ask ?? undefined;
      const current = update.shape ?? record.shape;
      if (ask !== current?.runs_on_ask) {
        update.shape = withShapeKey(current, "runs_on_ask", ask || undefined);
        change(
          patch.runsOn.said ?? saidPart("recordChangeRunsOnWords", { words: patch.runsOn.words }),
          true,
        );
      }
    }
    // Decision cards (docs/fleet.md, "Decision cards") follow a task of any
    // kind in a project, an answer's plan card included, so its own setting
    // is not one of the merge policies below and moves no policy revision,
    // which only invalidates merge attempts.
    const { decisionCards, ...mergePolicies } = patch.policies ?? {};
    if (decisionCards !== undefined) {
      const repo = record.repoId ? service.repoOf(record.repoId) : undefined;
      if (service.isClosed(record) || !repo || repo.kind === "personal")
        throw new TaskGraphRefusal(
          // i18n-exempt: a tool answer served to the first mate, not shown to a person
          "Decision cards can only change on an open task in a project; the personal workspace and tasks with no project always ask.",
        );
      const shape = update.shape ?? record.shape ?? { kind: "unclear" as const };
      const own = shape.policies ?? { revision: 0 };
      update.shape = { ...shape, policies: { ...own, decisionCards } };
      const next = decisionCardsFor({ task: decisionCards, repo });
      change(decisionCardsChange(next.value, next.source), true);
    }
    if (Object.keys(mergePolicies).length > 0) {
      if (service.isClosed(record) || !service.policiesOf(record)) {
        throw new TaskGraphRefusal(
          `Policies can only change on open work that ships a change; answers, reviews and the personal workspace have no merge policy. ${fixedHoldWords("nothing-to-merge")}`,
        );
      }
      const shape = update.shape ?? record.shape ?? { kind: "unclear" as const };
      const policies = {
        ...shape.policies,
        ...mergePolicies,
        revision: (shape.policies?.revision ?? 0) + 1,
      };
      // A direction cited at start stands only beside the autonomy edit it came
      // with: the captain's own words, or a reset, set it without one.
      if (mergePolicies.autonomy !== undefined && mergePolicies.autonomyDirection === undefined)
        delete policies.autonomyDirection;
      update.shape = { ...shape, policies };
      const next = service.policiesOf({ ...record, shape: update.shape });
      if (!next) throw new TaskGraphRefusal("This task has no delivery policies.");
      for (const key of ["delivery", "autonomy", "rigor"] as const) {
        if (mergePolicies[key] === undefined) continue;
        change(
          key === "delivery"
            ? deliveryChange(next.delivery.value, next.delivery.source)
            : key === "autonomy"
              ? mergingChange(next.autonomy.value, next.autonomy.source)
              : rigorChange(next.rigor.value, next.rigor.source),
          true,
        );
      }
      // Cancel pending attempts in this same transaction. The revision also
      // invalidates attempts already reading asynchronous checks.
      const cancel =
        mergePolicies.delivery !== undefined ||
        (mergePolicies.autonomy !== undefined && !next.autonomy.value);
      const approval = record.delivery?.mergeAuthorization;
      if (cancel) {
        update.pendingSettle = null;
        if (approval?.status === "standing") {
          update.delivery = writer.mergeDelivery(record, {
            mergeAuthorization: {
              ...approval,
              status: "invalidated",
              endedAt: at,
              generation: approval.generation + 1,
              reason: "the task's policy changed",
              // Policy reversal is not an explicit withdrawal hold. A merge
              // sent whose outcome is unknown stays (`endedAuthorization`).
              retryAt: undefined,
              waiting: undefined,
              // Approvals of its other pull requests end with it once the
              // supervisor hears the change, which tells its crewmate
              // (INF-2746, `CrewSupervisor.policiesChanged`).
            },
          });
        }
      }
    }
    if (patch.title !== undefined && patch.title !== record.title) {
      update.title = patch.title;
      change(saidPart("recordChangeTitle", { title: patch.title }));
    }
    const shortTitle =
      patch.shortTitle !== undefined
        ? (savedShortTitle(patch.shortTitle) ?? null)
        : "title" in update
          ? null
          : (record.shortTitle ?? null);
    if (shortTitle !== (record.shortTitle ?? null)) {
      update.shortTitle = shortTitle;
      change(
        shortTitle
          ? saidPart("recordChangeShortTitle", { title: shortTitle })
          : saidPart("recordChangeShortTitleCleared"),
      );
    }
    if (
      patch.goal !== undefined &&
      (patch.goal !== record.goal ||
        (record.intent && record.intent.goal !== (patch.goal ?? patch.title ?? record.title)))
    ) {
      update.goal = patch.goal;
      // Goal edits amend host scope, never the captain's verbatim words.
      // Both intent and the stored template must change in this transaction.
      if (record.intent)
        update.intent = { ...record.intent, goal: patch.goal ?? patch.title ?? record.title };
      const previousGoal = record.intent?.goal ?? record.goal;
      if (previousGoal != null) {
        update.prompt = amendBriefGoal(
          record.prompt,
          previousGoal,
          patch.goal ?? patch.title ?? record.title,
          record.intent?.userWords,
        );
      }
      change(
        patch.goal
          ? saidPart("recordChangeGoal", { goal: patch.goal })
          : saidPart("recordChangeGoalCleared"),
      );
    }
    if (patch.priority !== undefined && patch.priority !== record.priority) {
      update.priority = patch.priority;
      change(saidPart("recordChangePriority", { priority: String(patch.priority) }));
    }
    if (patch.startPolicy !== undefined && patch.startPolicy !== record.startPolicy) {
      update.startPolicy = patch.startPolicy;
      change(saidPart("recordChangeStartPolicy", { policy: patch.startPolicy }));
    }
    if (patch.verdict !== undefined) {
      const verdict = cutText(patch.verdict?.trim() ?? "", 280) || null;
      if (verdict !== (record.verdict ?? null)) {
        update.verdict = verdict;
        change(
          verdict
            ? saidPart("recordChangeVerdict", { verdict })
            : saidPart("recordChangeVerdictCleared"),
        );
      }
    }
    if (changes.length === 0) return changes;
    // A step whose card now waits for a tag leaves Not now's deferral, so the
    // sweep brings its card back once a tag holds the work
    // (docs/required-actions.md, "A step's waits").
    const action = record.delivery?.captainAction;
    if (
      stepWaiting &&
      action &&
      action.state !== "blocked" &&
      update.shape?.side_effect &&
      update.shape.side_effect_moment === "tag"
    )
      update.delivery = writer.mergeDelivery(record, {
        captainAction: { ...action, state: "blocked" },
      });
    // A reference is read with the shape, so a task gains one before its first.
    if (referenceEdits.some(([, ref]) => ref) && !update.shape && !record.shape)
      update.shape = { kind: "unclear" };
    writer.patch(id, { ...update, updatedAt: at });
    // New words: automatic tagging asks again the tags it judged on the old
    // ones (docs/task-tags.md, "Automatic tagging").
    if ("title" in update || "goal" in update) writer.store.tags.forgetJudgments(id);
    for (const [kind, ref, target] of referenceEdits) {
      if (ref) recordReference(writer, writer.mustGet(id), kind, ref, target, actor, at);
      else writer.references.delete(id, kind);
    }
    // A verdict is the first mate's own words; any other edit names its changes.
    const line = update.verdict
      ? { text: update.verdict }
      : saidLine(fieldEditSaid(items, direction) ?? said("recordNoteTaskUpdated", { changes: "" }));
    writer.addEvent({
      taskId: id,
      at,
      actor,
      kind: "note",
      text: line.text,
      data: {
        changes: patch,
        // `changes` is the whole patch, which can carry the start policy the
        // task already had; this marks an edit that moved it
        // (`TaskEventStore.startMoves`).
        ...("startPolicy" in update ? { startPolicyChanged: true } : {}),
        ...(("goal" in update || "prompt" in update || "intent" in update) &&
        writer.store.specifications.exists()
          ? {
              specificationRevision: writer.store.specifications.revision(id),
              journal: true,
            }
          : {}),
        ...(update.verdict ? { ledger: "verdict" } : {}),
        news: true,
        ...("said" in line ? { said: line.said } : {}),
      },
      feed: Boolean(update.verdict || patch.policies || patch.runsOn),
    });
    return changes;
  });
  return run();
}

/**
 * The one writer of a task's references (INF-1296 piece 2): each kind's
 * rule is checked (`referenceRefusal`), and a refusal is a graph refusal
 * that rolls the write back. The task must already have a shape, which
 * reads it under its older field.
 */
export function recordReference(
  writer: TaskWriter,
  task: TaskRecord,
  kind: TaskReferenceKind,
  ref: string,
  target: TaskRecord | undefined,
  actor: TaskEventActor,
  at: number,
): void {
  const refused = referenceRefusal(kind, {
    task,
    ref,
    target,
    repositoryName: (record) => repositoryName({ writer }, record.projectId, record.repoId),
  });
  if (refused) throw new TaskGraphRefusal(refused);
  writer.references.set(task.id, {
    kind,
    ref,
    targetId: target?.id ?? null,
    actor,
    recordedAt: at,
  });
  writer.touch(task.id);
}
