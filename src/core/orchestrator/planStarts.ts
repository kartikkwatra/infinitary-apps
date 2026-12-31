import type { PressedBuildSettings } from "@shared/buildSettings";
import { ANYTHING_ELSE_ANSWER } from "@shared/cards";
import { parseOfferingKey } from "@shared/modelSlots";
import { isAnswerPart, type PlanChange, type PlanEvent, type PlanPart } from "@shared/planParts";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import type { RequiredAction } from "@shared/requiredActions";
import { CLOUD } from "@shared/runsIn";
import { appTool } from "../axi/appToolWords";
import { formatServedLocalTime } from "../prompts/timeZone";
import { CardRefusedError } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import {
  answerPartRefusal,
  eventWaitRefusal,
  mergedNeedRefusal,
  missingKindRefusal,
  type PlanBranches,
  planChainRefusal,
  plannedStart,
  type StartedPlan,
  splitPlanDeclaration,
  startPlan,
  tagWaitRefusal,
} from "../tasks/planChain";
import { isWorkWait, momentMissingRefusal, STEP_MOMENT_FIELDS } from "../tasks/sideEffectMoment";
import { TaskGraphRefusal } from "../tasks/taskGraph";
import { TaskService } from "../tasks/taskService";
import type { CardService } from "./cardService";
import type { CrewSupervisorOptions, FirstmateHooks } from "./crewSupervisorOptions";
import type { TaskIntake } from "./intake";
import { carefulAskRefusal } from "./planPartsStrip";
import { planUnfiledWake } from "./startWakes";
import { checkPlanBranches } from "./taskInto";
import type { TaskPlacement } from "./taskPlacement";
import { choiceOrigin } from "./turnOrigins";

export { keepPlanSteps } from "../tasks/planSteps";

/**
 * An approved plan's chain where the supervisor meets it (docs/task-graph.md,
 * "An approved plan's chain"): a plan card's declaration checked before the
 * card goes up, the first mate's start_plan, and the one reminder when that
 * call never came.
 */
export type PlanStartHost = {
  options: Pick<CrewSupervisorOptions, "tasks" | "repos" | "machines" | "router">;
  cards: Pick<CardService, "newestResolutionForTask" | "holdStepsForTurn"> & {
    putOffs: Pick<CardService["putOffs"], "savedAnswers">;
  };
  intake: Pick<TaskIntake, "plan" | "announcePlanned" | "closeUnhandled" | "dropTask">;
  /** The captain's pending Starts (`HostOps.pendingStarts`), and ending one without a start. */
  pendingStarts: { has(taskId: string): boolean; forget(taskId: string): boolean };
  /** Where a part's settings put it (`TaskPlacement.resolveRunsOn`, `placeRefusal`). */
  placement: Pick<TaskPlacement, "resolveRunsOn" | "placeRefusal">;
  notifyOp: FirstmateHooks["notifyOp"];
  sweepGates: () => void;
  /** Automation for a part's outside event (`HoldRules.eventRefusal`, `HoldRules.watchStart`). */
  events?: {
    refusal(event: PlanEvent): string | undefined;
    watch(taskId: string, event: PlanEvent): { ok: boolean; text: string };
  };
  now: () => number;
};

/** Why Automation cannot watch for a plan part's outside event (`HoldRules.eventRefusal`). */
export type PlanEventCheck = { eventRefusal?(event: PlanEvent): string | undefined };

/**
 * Refuses a step's `when` on a card whose steps start_plan never reads: a
 * card on a task that is no answer, or any card of the first mate's, so no
 * step is filed whatever the captain answered. Its other waits - a tag, the
 * merge, an outside event - every filed step takes (`TaskDeliveries.fileStepWait`).
 */
export function refuseStepWhen(actions: readonly RequiredAction[] | undefined): void {
  const conditional = actions?.find((step) => step.when);
  if (conditional)
    throw new CardRefusedError(
      `Card refused: step ${conditional.id} carries when, which only a plan card's step takes, since only start_plan reads the captain's answers. Leave when out of a merge card's required actions.`,
      "shape",
      "a step's when on a task that is not an answer",
    );
}

/**
 * Refuses a step that waits on work and names no moment (`momentMissingRefusal`,
 * the one check every door that declares an outside action calls), and one
 * that names both a tag and the merge. `waitsOnWork` says whether a step
 * waits on work a merge or a tag could hold; a merge card's every step waits
 * on its merge. With `tell`, a step with no moment is not refused: its id is
 * answered, for a computer that cannot send one.
 */
export function refuseStepsWithoutMoment(
  steps: readonly RequiredAction[] | undefined,
  waitsOnWork: (step: RequiredAction) => boolean,
  tell = false,
): string[] {
  const unsaid: string[] = [];
  for (const step of steps ?? []) {
    if (step.at_merge && step.moment === "tag")
      throw new CardRefusedError(
        // i18n-exempt: served only to the card's author
        `Card refused: step ${step.id} names both at_merge and moment tag; name the one moment its card waits for.`,
        "shape",
        "a step with two moments",
      );
    const refusal = momentMissingRefusal(
      // i18n-exempt: served only to the card's author
      `step ${step.id}`,
      {
        moment: step.moment === "tag" ? "tag" : step.at_merge ? "merge" : undefined,
        event: step.waits_for !== undefined,
      },
      waitsOnWork(step),
      STEP_MOMENT_FIELDS,
    );
    if (!refusal) continue;
    if (!tell)
      throw new CardRefusedError(`Card refused: ${refusal}`, "shape", "a step with no moment");
    unsaid.push(step.id);
  }
  return unsaid;
}

/**
 * Refuses a plan card whose declaration start_plan could not file, before the
 * card goes up: parts on a task that is no answer, a chain with a cycle or
 * an unresolved reference, a step's `when` on a card that is no plan's, a
 * part that names no kind
 * (`missingKindRefusal`), a review or a merged need on an answer part
 * (`answerPartRefusal`), a merged need that does not say why
 * (`mergedNeedRefusal`), a part waiting for an outside event Automation
 * cannot watch, or careful review asked in the card's own words where the
 * app asks it on each part's row (`carefulAskRefusal`). A step's part
 * prerequisites wait in the chain; the rest name existing tasks, checked as
 * any required action's are.
 */

export function checkPlanDeclaration(
  { tasks, repos }: PlanStartHost["options"],
  taskId: string,
  isAnswer: boolean,
  input: {
    body?: string;
    planParts?: PlanPart[];
    requiredActions?: RequiredAction[];
    stepsNow?: readonly string[];
  },
  events?: PlanEventCheck,
  /** The card merges its task's change, so each step waits on that merge. */
  merges = false,
  /**
   * The computer the card came from cannot send a moment (`step-moment.md`):
   * a step with none is taken, and its id answered for the first mate to hear.
   */
  olderComputer = false,
): string[] {
  if (!isAnswer) refuseStepWhen(input.requiredActions);
  const parts = input.planParts ?? [];
  // Only a step something files is asked: a merge card's, a plan's, or one filed now.
  const filed = (step: RequiredAction) =>
    merges || isAnswer || (input.stepsNow ?? []).includes(step.id);
  const unsaidSteps = refuseStepsWithoutMoment(
    input.requiredActions?.filter(filed),
    (step) =>
      merges ||
      step.prerequisites.some((on) => {
        const part = parts.find((one) => one.id === on);
        if (part) return !isAnswerPart(part);
        if (input.requiredActions?.some((one) => one.id === on)) return false;
        return isWorkWait(tasks.resolve(on));
      }),
    olderComputer,
  );
  for (const step of input.requiredActions ?? []) {
    const unwatched = eventWaitRefusal(
      events?.eventRefusal ? { events: (event) => events.eventRefusal?.(event) } : {},
      // i18n-exempt: served only to the model that declared the plan card
      `step ${step.id}`,
      step.waits_for,
    );
    if (unwatched) throw new CardRefusedError(`Card refused: ${unwatched}`, "shape", unwatched);
    const untagged = tagWaitRefusal(
      // i18n-exempt: served only to the model that declared the plan card
      `step ${step.id}`,
      step,
      // A merge card's step waits on that merge, which a tag can hold.
      merges ? [...step.prerequisites, taskId] : step.prerequisites,
      input.planParts ?? [],
      (input.requiredActions ?? []).map((one) => one.id),
      (on) => on === taskId || isWorkWait(tasks.resolve(on)),
    );
    if (untagged) throw new CardRefusedError(`Card refused: ${untagged}`, "shape", untagged);
  }
  if (input.planParts === undefined) {
    if (input.requiredActions !== undefined)
      tasks.delivery.validateRequiredActions(taskId, input.requiredActions);
    return unsaidSteps;
  }
  if (!isAnswer)
    throw new CardRefusedError(
      `Card refused: parts are for an answer task's plan card, whose approval files them. File work you found with ${appTool("file_followup")} instead.`,
      "shape",
      "parts on a task that is not an answer",
    );
  const careful = carefulAskRefusal(input.planParts, input.body ?? "", input.requiredActions);
  if (careful) throw new CardRefusedError(`Card refused: ${careful}`, "shape", careful);
  const unsaid =
    missingKindRefusal(input.planParts) ??
    answerPartRefusal(input.planParts, input.planParts) ??
    mergedNeedRefusal(input.planParts);
  if (unsaid) throw new CardRefusedError(`Card refused: ${unsaid}`, "shape", unsaid);
  const steps = input.requiredActions ?? [];
  const split = splitPlanDeclaration(input.planParts, steps);
  const refusal = planChainRefusal(
    {
      tasks,
      repos,
      ...(events?.eventRefusal ? { events: (event) => events.eventRefusal?.(event) } : {}),
    },
    taskId,
    input.planParts,
    steps.map((step) => step.id),
    split.chain.stepNeeds,
  );
  if (refusal) throw new CardRefusedError(`Card refused: ${refusal}`, "shape", refusal);
  tasks.delivery.validateRequiredActions(taskId, split.actions);
  return unsaidSteps;
}

/** The captain's answer that closed the plan's card, which decides its conditional parts. */
function planResolution(host: Pick<PlanStartHost, "options" | "cards">, planId: string) {
  const offer = host.options.tasks.get(planId)?.delivery?.requiredActionOffer;
  return offer ? host.cards.newestResolutionForTask(planId, offer.cardId, true) : undefined;
}

/**
 * The answers that decide a plan's conditional parts. A saved plan is read from
 * its save, since a choice clicked on its card before that may be older; the
 * branch check and the filing must read the same ones, or a branch would be
 * checked or made for a part the filing leaves out.
 */
function planAnswers(
  host: Pick<PlanStartHost, "options" | "cards">,
  planId: string,
  resolution: ReturnType<typeof planResolution>,
) {
  const offer = host.options.tasks.get(planId)?.delivery?.requiredActionOffer;
  const saved = offer && host.cards.putOffs.savedAnswers(planId, offer.cardId);
  return saved ?? resolution?.answers ?? [];
}

/** What the filing and the check before it both read of the record. */
function planReads(host: PlanStartHost): Parameters<typeof plannedStart>[0] {
  return {
    tasks: host.options.tasks,
    repos: host.options.repos,
    computer: (handle, repoId, named) => {
      let id: string;
      try {
        id = host.placement.resolveRunsOn(named);
      } catch (caught) {
        return { refused: caught instanceof Error ? caught.message : String(caught) };
      }
      const refused = host.placement.placeRefusal(handle, { repoId: repoId ?? null }, id);
      return refused ? { refused } : { id };
    },
    ...(host.events ? { events: host.events.refusal } : {}),
  };
}

/**
 * The branches the parts this start would file go into, checked where each
 * project lives, with each one the plan declares new made there
 * (`checkPlanBranches`). It runs before the filing's write, which cannot
 * wait on git, and only once the record itself would file the chain, so a
 * refused call makes no branch.
 */
export async function planStartBranches(
  host: PlanStartHost,
  planId: string,
  input: { changes?: PlanChange[]; careful?: string[] },
): Promise<PlanBranches | { refused: string }> {
  const resolution = planResolution(host, planId);
  const ready = plannedStart(planReads(host), planId, {
    ...input,
    changes: input.changes ?? [],
    answers: planAnswers(host, planId, resolution),
    ...(resolution?.buildSettings ? { settings: resolution.buildSettings } : {}),
  });
  if ("refused" in ready) return ready;
  return checkPlanBranches(host.options, planId, ready.resolved.parts, {
    declared: ready.chain.parts,
  });
}

/**
 * The first mate's start of an approved plan (`startPlan`): its parts and
 * steps for the captain, filed in one write with the changes the words sent
 * with the approval make. The captain's answers on the plan's card, a saved
 * plan's as its save kept them (`planAnswers`), decide its conditional parts
 * and its careful ones, and what their press set for the builds is filed on
 * each (`settingsOfPart`). Each step's card goes up at the end of the first
 * mate's turn, once what it waits on is done, and one sweep starts each part
 * nothing holds. A saved build of the plan the captain
 * pressed Start on is their approval, so the parts take its place
 * (`giveWay`) and its Start ends with nothing started; other open work on
 * the plan stays for the first mate to read.
 */
export function startApprovedPlan(
  host: PlanStartHost,
  planId: string,
  input: { changes?: PlanChange[]; careful?: string[]; branches?: PlanBranches },
):
  | (StartedPlan & {
      replaced: TaskRecord[];
      standing: TaskRecord[];
      /** Each part's or step's event watch as made: ok, or why it waits only on its other waits. */
      watched: { id: string; ok: boolean; text: string }[];
      /** What the approval's button set on every build, in words for the first mate. */
      pressed?: string;
    })
  | { refused: string } {
  const resolution = planResolution(host, planId);
  const answers = planAnswers(host, planId, resolution);
  // The captain's click that approved the plan is each part's own origin
  // (docs/card-authoring.md, "The You asked line"); one that is no approval
  // of theirs leaves the parts the origin their walk reaches through the plan.
  const origin = choiceOrigin(resolution);
  const started = startPlan(
    {
      ...planReads(host),
      // Saved in the filing's write, before the sweep below can start a part
      // and mint its brief, which reads the origin.
      file: (filing) => {
        const part = host.intake.plan(filing, undefined, true);
        if (origin) host.options.tasks.capture.saveOrigin(part.id, origin);
        return part;
      },
    },
    planId,
    {
      changes: input.changes ?? [],
      answers,
      ...(input.careful ? { careful: input.careful } : {}),
      ...(resolution?.buildSettings ? { settings: resolution.buildSettings } : {}),
      ...(input.branches ? { branches: input.branches } : {}),
    },
  );
  if ("refused" in started) return started;
  const pressed = started.settings ? pressedWords(host, started.settings) : undefined;
  if (started.again)
    return { ...started, replaced: [], standing: [], watched: [], ...(pressed ? { pressed } : {}) };
  const filed = new Set(started.filed.map((entry) => entry.task.id));
  const open = host.options.tasks.graph
    .builtOn(planId)
    .filter((task) => task.status === "open" && task.kind === "work" && !filed.has(task.id));
  const parts = started.filed.flatMap((entry) => (entry.kind === "part" ? [entry.task] : []));
  host.cards.holdStepsForTurn(
    started.filed.flatMap((entry) => (entry.kind === "step" ? [entry.task.id] : [])),
  );
  // Each part's or step's event rule follows the write, which a rule could not join. A part's
  // gate held it meanwhile; a step's card waits for this turn's end (`holdStepsForTurn`) and
  // its watch sets its event gate here (`HoldRules.watchPlanned`).
  const watched = started.filed.flatMap((entry) =>
    entry.event
      ? [
          {
            id: entry.id,
            ...(host.events?.watch(entry.task.id, entry.event) ?? {
              ok: false,
              // i18n-exempt: a tool answer served to the first mate, not shown to a person
              text: `${entry.task.key} has nothing to watch for its event.`,
            }),
          },
        ]
      : [],
  );
  host.intake.announcePlanned(parts.map((part) => host.options.tasks.get(part.id) ?? part));
  // A plan of steps alone still needs its saved build, so only parts take its place.
  const replaced = parts.length
    ? open.filter((task) => host.pendingStarts.has(task.id) && giveWay(host, task, parts))
    : [];
  host.sweepGates();
  return {
    ...started,
    // As the watches and the sweep left them.
    filed: started.filed.map((entry) => ({
      ...entry,
      task: host.options.tasks.get(entry.task.id) ?? entry.task,
    })),
    replaced,
    standing: open.filter((task) => !replaced.includes(task)),
    watched,
    ...(pressed ? { pressed } : {}),
  };
}

/** The approval's picks as start_plan answers them, so the first mate sets none again by hand. */
function pressedWords(host: PlanStartHost, settings: PressedBuildSettings): string {
  const { machines, router } = host.options;
  const picks = [
    ...(settings.computer
      ? [
          // i18n-exempt: served to the first mate's tool, never shown to a person
          settings.computer === CLOUD
            ? "runs in a cloud sandbox"
            : `runs on ${settings.computer === RUNS_ON_THIS_MAC ? "the computer you live on" : (machines?.nameOf(settings.computer) ?? settings.computer)}`,
        ]
      : []),
    ...(settings.startAt === undefined
      ? []
      : // i18n-exempt: served to the first mate's tool, never shown to a person
        [`starts at ${formatServedLocalTime(settings.startAt)}`]),
    ...(settings.model
      ? // i18n-exempt: served to the first mate's tool, never shown to a person
        [`model ${router?.modelLabel(parseOfferingKey(settings.model)) ?? settings.model}`]
      : []),
    // i18n-exempt: served to the first mate's tool, never shown to a person
    ...(settings.priority ? [`${settings.priority} priority`] : []),
    ...(settings.merging
      ? // i18n-exempt: served to the first mate's tool, never shown to a person
        [settings.merging === "own" ? "merges on its own" : "asks before merging"]
      : []),
  ];
  // i18n-exempt: served to the first mate's tool, never shown to a person
  return `The captain's button set every build this filed, already on each: ${picks.join(", ")}. A build your changes set apart keeps its own.`;
}

/**
 * The saved build the captain started gives way to the plan's parts: each
 * live wait on it becomes a wait on every part, keeping its merge mark, and
 * a waiter that named the build in needs_merge names every part there too,
 * as a wait on a later plan moves to what it files, so no moved wait starts
 * its waiter at an approval the filer ruled out; the build is dropped,
 * carried on by the first part. Its Start ends either way: a build the close
 * rule holds, such as one with open work under it, stays open and unstarted,
 * since starting it whole would build the plan beside its parts.
 */
function giveWay(host: PlanStartHost, build: TaskRecord, parts: TaskRecord[]): boolean {
  const { tasks } = host.options;
  const [carrier, ...rest] = parts;
  host.pendingStarts.forget(build.id);
  if (!carrier || tasks.graph.closeRefusal(build.id)) return false;
  for (const link of tasks.graph.linksFrom(build.id)) {
    const waiter = tasks.get(link.toId);
    if (link.type !== "blocks" || !waiter || TaskService.isClosed(waiter)) continue;
    const linked: TaskRecord[] = [];
    for (const part of rest) {
      try {
        tasks.graph.link(part.id, waiter.id, "blocks", "host", link.holdsMerge);
        linked.push(part);
      } catch (caught) {
        // A wait whose move would close a cycle stays where it is, as a replaced-by move leaves it.
        if (!(caught instanceof TaskGraphRefusal)) throw caught;
      }
    }
    const declared = waiter.shape?.needs_merge ?? [];
    // The build's own entry moves to the carrier with the drop's replaced-by move.
    if (
      linked.length &&
      waiter.startedAt === null &&
      declared.some((ref) => tasks.resolve(ref)?.id === build.id)
    )
      tasks.updateFields(
        waiter.id,
        { needsMerge: [...declared, ...linked.map((part) => part.key ?? part.id)] },
        "host",
      );
  }
  host.intake.dropTask(build.id, {
    // i18n-exempt: recorded as the drop's reason, as the first mate's own drop reasons are
    reason: "its plan's parts were filed in its place",
    replacedBy: carrier.id,
  });
  return tasks.get(build.id)?.status !== "open";
}

/**
 * The one reminder for an approved plan whose chain start_plan never filed:
 * only after a default-choice approval with no words sent beside it, since
 * any other choice or words are the first mate's to read, and only once its
 * turn on the plan's close has ended, since that turn is where it files.
 * Every plan it reads is marked, so none is read twice.
 */
export function remindUnfiledPlans(host: PlanStartHost): void {
  const { tasks } = host.options;
  for (const plan of tasks.listUnfiledPlans()) {
    const offer = plan.delivery?.requiredActionOffer;
    const chain = offer?.chain;
    if (!offer || !chain || host.intake.closeUnhandled(plan.id)) continue;
    const resolution = host.cards.newestResolutionForTask(plan.id, offer.cardId, true);
    const actions = resolution?.offer?.actions ?? resolution?.card.actions ?? [];
    const approved =
      resolution !== undefined &&
      actions.find((action) => action.id === resolution.action)?.default === true &&
      !resolution.carried?.notes?.length &&
      !(resolution.answers ?? []).some(
        (answer) =>
          answer.name === ANYTHING_ELSE_ANSWER &&
          (Boolean(answer.written?.trim()) || answer.values.some((value) => value.trim())),
      );
    tasks.delivery.recordPermissionRecords(plan.id, {
      requiredActionOffer: { ...offer, chain: { ...chain, remindedAt: host.now() } },
    });
    if (approved)
      host.notifyOp(
        planUnfiledWake(plan, {
          parts: chain.parts.map((part) => part.title),
          steps: offer.actions.map((step) => step.title),
        }),
        "agent",
        plan.id,
      );
  }
}
