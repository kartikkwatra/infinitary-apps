import { createHash } from "node:crypto";
import type { Card } from "@shared/cards";
import { type SaidPart, said, saidPart } from "@shared/i18n/said";
import {
  isPlanCritique,
  type PlanCritiqueFinding,
  type PlanCritiqueVerdict,
  planCritiqueCounts,
  planCritiqueVerdictOf,
} from "@shared/planCritique";
import type { PlanPart } from "@shared/planParts";
import type { EmittedAction } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import type { PlanCritique, PlanCritiqueRun } from "../storage/taskRecordTypes";
import { TaskService } from "../tasks/taskService";
import type { CardService } from "./cardService";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import { drawnWithCritique } from "./planCritiqueDraw";
import type { PickTarget } from "./reviewModelMenu";
import {
  closeSecondRead,
  endAway,
  pressSecondRead,
  redrawSecondRead,
  type SecondRead,
  servedLabel,
  tellAuthor,
} from "./secondReads";
import { deliverableOf } from "./workShape";

type Tasks = Pick<TaskService, "get" | "delivery" | "graph">;

/** A critique's typed verdict, as the close line of the critique names it. */
const CRITIQUE_VERDICT_WORDS: Record<PlanCritiqueVerdict["verdict"], SaidPart> = {
  clear: saidPart("recordClosedReviewPlanClear"),
  findings: saidPart("recordClosedReviewPlanFindings"),
  blocked: saidPart("recordClosedReviewPlanBlocked"),
};

/**
 * The version of a plan card: a digest of what its planner wrote on it -
 * title, words, parts, steps and choices - never the host's own blocks, so
 * a host refresh of the Critique block is the same version and a planner's
 * revision is a new one.
 */
export function planCardVersion(card: {
  title: string;
  body: string;
  planParts?: readonly PlanPart[];
  requiredActions?: readonly unknown[];
  actions?: readonly { id: string; label?: string; default?: boolean }[];
}): string {
  const choices = (card.actions ?? []).map(({ id, label, default: chosen }) => [
    id,
    label,
    chosen === true,
  ]);
  return createHash("sha256")
    .update(
      JSON.stringify([
        card.title,
        card.body,
        card.planParts ?? [],
        card.requiredActions ?? [],
        choices,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * Whether a card is a ready plan its captain may have critiqued: an open
 * answer task's decision that is a plan (its task's shape, or parts it
 * declares), is no design-only preview, and has exactly one default and no
 * host effect, so its one choice is the approval. Parts settle it whatever
 * the planner declared in `asking`: pressing that default approves them and
 * answers the card's question at once. With no parts, `asking` means the
 * card only asks.
 */
export function isReadyPlanCard(
  task: TaskRecord | undefined,
  card: {
    planParts?: readonly unknown[];
    asking?: boolean;
    designOnly?: boolean;
    actions?: readonly { default?: boolean; effect?: unknown; care?: unknown; until?: unknown }[];
  },
): boolean {
  if (task?.kind !== "work" || TaskService.isClosed(task)) return false;
  if (deliverableOf(task) !== "answer" || task.shape?.kind === "review") return false;
  const parts = Boolean(card.planParts?.length);
  if (task.shape?.kind !== "plan" && !parts) return false;
  if (card.designOnly || (card.asking && !parts)) return false;
  const actions = card.actions ?? [];
  return (
    actions.filter((action) => action.default).length === 1 &&
    !actions.some((action) => action.effect || action.care || action.until)
  );
}

/** The planner's critique record. */
export function planCritiqueOf(record: TaskRecord | undefined): PlanCritique | undefined {
  return record?.delivery?.planCritique;
}

type PlanCardInput = Parameters<typeof planCardVersion>[0] & Parameters<typeof isReadyPlanCard>[1];

/** The card a plan's critique is drawn on, and the version there now. */
function critiqueDrawnOn(critique: PlanCritique | undefined): PlanCritique["drawnOn"] {
  return critique?.drawnOn ?? critique?.shown;
}

/** Whether a card is one the plan's critique read or was last drawn on, whatever its version asks now. */
function carriesCritique(critique: PlanCritique | undefined, cardId: string | undefined): boolean {
  if (!critique?.run || !cardId) return false;
  return critique.run.cardId === cardId || critiqueDrawnOn(critique)?.cardId === cardId;
}

/**
 * A crewmate's card as it goes up, with the plan's Critique button and block
 * when it is a ready plan; its version is what the planner declared, read
 * before the host added anything. A critiqued card revised into anything
 * else, such as one that only asks a question, still says what the critique
 * found.
 */
export function withPlanCritique<C extends { body: string; actions: EmittedAction[] }>(
  tasks: Tasks,
  taskId: string,
  cardId: string | undefined,
  declared: PlanCardInput,
  card: C,
): C {
  const critique = planCritiqueOf(tasks.get(taskId));
  const ready = isReadyPlanCard(tasks.get(taskId), declared);
  if (!ready && !carriesCritique(critique, cardId)) return card;
  const offered = ready ? { ...card, actions: withBuildSettings(declared, card.actions) } : card;
  return drawnWithCritique(offered, critique?.run, planCardVersion(declared), ready);
}

/**
 * The approval of a plan that declares parts, marked so its arrow opens the
 * settings its builds start with (docs/task-graph.md, "Settings picked at
 * approval"). A plan of steps alone files no build.
 */
function withBuildSettings(declared: PlanCardInput, actions: EmittedAction[]): EmittedAction[] {
  if (!declared.planParts?.length) return actions;
  return actions.map((action) => (action.default ? { ...action, builds: true as const } : action));
}

/**
 * Keep the plan card up now and its version, which the Critique press and
 * block read; a revision that is no ready plan any more takes `shown` back,
 * so nothing critiques a card that only asks a question, and keeps
 * `drawnOn`, so the block stays and follows a critique still running.
 */
export function keepPlanShown(
  tasks: Tasks,
  taskId: string,
  cardId: string,
  declared: PlanCardInput,
): void {
  const current = planCritiqueOf(tasks.get(taskId));
  const ready = isReadyPlanCard(tasks.get(taskId), declared);
  if (!ready && critiqueDrawnOn(current)?.cardId !== cardId) return;
  const here = { cardId, version: planCardVersion(declared) };
  tasks.delivery.recordChangeEvidence(taskId, {
    planCritique: {
      ...current,
      shown: ready ? here : undefined,
      drawnOn: ready || current?.run ? here : undefined,
    },
  });
}

/** Write the planner's critique run. */
export function recordCritiqueRun(tasks: Tasks, plannerId: string, run: PlanCritiqueRun): void {
  const current = planCritiqueOf(tasks.get(plannerId));
  tasks.delivery.recordChangeEvidence(plannerId, { planCritique: { ...current, run } });
}

/** A planner's critique as `secondReads.ts` keeps it: one run for its plan, drawn on the plan card up now. */
export const PLAN_CRITIQUE: SecondRead<PlanCritiqueRun> = {
  run: (tasks, { ownerId }) => planCritiqueOf(tasks.get(ownerId))?.run,
  write: (tasks, { ownerId }, run) => recordCritiqueRun(tasks, ownerId, run),
  kept: (record) => {
    const cardId = planCritiqueOf(record)?.run?.cardId;
    return cardId ? [{ ownerId: record.id, cardId }] : [];
  },
  cardOf: (tasks, { ownerId }) => critiqueDrawnOn(planCritiqueOf(tasks.get(ownerId)))?.cardId,
  drawn: (tasks, ownerId, card, run) => {
    const critique = planCritiqueOf(tasks.get(ownerId));
    const on = critiqueDrawnOn(critique);
    if (!on || card.taskId !== ownerId) return undefined;
    return drawnWithCritique(card, run, on.version, critique?.shown?.cardId === card.id);
  },
  words: {
    started: (words) =>
      words ? said("cardPlanCritiqueStartedWords", { words }) : said("cardPlanCritiqueStarted"),
    didNotStart: saidPart("recordNoteReviewPlanCritiqueDidNotStart"),
    notRun: (why) => said("recordNoteReviewPlanCritiqueNotRun", { why }),
    closeFailed: (error) => said("recordNoteReviewPlanCritiqueCloseFailed", { error }),
  },
};

/** End the Critique press's send-away of this card (`endAway`). */
export function endCritiqueAway(tasks: Tasks, card: Pick<Card, "id" | "taskId">): void {
  if (!card.taskId || planCritiqueOf(tasks.get(card.taskId))?.run?.cardId !== card.id) return;
  endAway(tasks, PLAN_CRITIQUE, { ownerId: card.taskId, cardId: card.id });
}

/** Draw the plan card's Critique block and button again from the record (`redrawSecondRead`). */
export function refreshPlanCard(
  tasks: Tasks,
  cards: Pick<CardService, "get" | "put">,
  plannerId: string,
): void {
  const cardId = critiqueDrawnOn(planCritiqueOf(tasks.get(plannerId)))?.cardId;
  if (cardId) redrawSecondRead(tasks, cards, PLAN_CRITIQUE, { ownerId: plannerId, cardId });
}

/**
 * The captain's Critique press on a ready plan card and the critique it
 * starts (#426, docs/delivery-rigor.md "Critiquing a plan"): the press
 * closes, approves and files nothing; the critique is a review child of the
 * planner whose one typed verdict goes to the planner once, and the card's
 * Critique block follows it.
 */
export class PlanCritiques {
  constructor(private readonly core: CrewCore) {}

  private get tasks(): TaskService {
    return this.core.options.tasks;
  }

  /** The planner whose ready plan card this is, while the card shown is the one its record names. */
  private plannerOf(card: Card): TaskRecord | undefined {
    const planner = card.taskId ? this.tasks.get(card.taskId) : undefined;
    const shown = planCritiqueOf(planner)?.shown;
    return shown?.cardId === card.id ? planner : undefined;
  }

  /** The press (`pressSecondRead`) on the ready plan card its planner's record names. */
  press(
    card: Card,
    words: string | undefined,
    /** Where the model picked on the button's menu leads; absent for Auto, the app's choice as before. */
    picked?: Promise<PickTarget>,
  ): Record<string, never> {
    const planner = this.plannerOf(card);
    const critique = planCritiqueOf(planner);
    if (!planner || !critique?.shown || critique.run?.state === "running") return {};
    const trimmed = words?.trim() || undefined;
    const now = this.core.now();
    const run: PlanCritiqueRun = {
      ...critique.shown,
      state: "running",
      ...(trimmed ? { words: trimmed } : {}),
      awayAt: now,
      at: now,
    };
    const at = { ownerId: planner.id, cardId: card.id };
    pressSecondRead(this.core, PLAN_CRITIQUE, at, run, picked, (model) =>
      this.core.intake.commissionCritique(planner.id, {
        started: "critique",
        ...(trimmed ? { words: trimmed } : {}),
        ...model,
      }),
    );
    return {};
  }

  /**
   * A critique reported: its typed verdict is its only answer. The findings
   * are kept on the planner's record, which the card's block draws from on
   * every later version, they go to the planner once, and the critique
   * closes. A report with no verdict, like a blocked one, closes it as not
   * run, so the card offers Critique again.
   */
  async settle(task: TaskRuntime, result: unknown): Promise<void> {
    const critique = this.tasks.get(task.id);
    const verdict = planCritiqueVerdictOf(result);
    const plannerId = critique?.parentId;
    if (!critique || !isPlanCritique(critique.shape) || !plannerId) return;
    const planner = this.tasks.get(plannerId);
    const run = planCritiqueOf(planner)?.run;
    const ours = run?.reviewId === critique.id ? run : undefined;
    if (planner && !TaskService.isClosed(planner) && ours) {
      if (!verdict) {
        recordCritiqueRun(this.tasks, plannerId, {
          ...ours,
          state: "not-run",
          notRun: "failed",
          // i18n-exempt: an English record note
          why: "it reported no typed verdict",
          at: this.core.now(),
        });
      } else if (verdict.verdict === "blocked") {
        recordCritiqueRun(this.tasks, plannerId, {
          ...ours,
          state: "not-run",
          notRun: "blocked",
          // i18n-exempt: an English record note
          why: verdict.blocked_reason.trim() || "it gave no reason",
          at: this.core.now(),
        });
      } else {
        const { findings } = verdict;
        const counts = planCritiqueCounts(findings);
        const toldVersion = critiqueDrawnOn(planCritiqueOf(planner))?.version;
        const told = ours.toldAt === undefined;
        // A critique started with no model routed names the one its session ran on.
        const model = ours.model ? undefined : servedLabel(this.core.options.router, task);
        recordCritiqueRun(this.tasks, plannerId, {
          ...ours,
          ...(model ? { model } : {}),
          state: "done",
          counts,
          findings,
          ...(toldVersion ? { toldVersion } : {}),
          at: this.core.now(),
          toldAt: ours.toldAt ?? this.core.now(),
        });
        this.tasks.note(
          plannerId,
          said("recordNoteReviewPlanCritiqueFinished", {
            serious: String(counts.serious),
            worthRaising: String(counts.worthRaising),
          }),
          { news: true, data: { reviewTaskId: critique.id } },
        );
        if (told) this.tellPlanner(planner, ours, verdict.verdict, findings);
      }
      refreshPlanCard(this.tasks, this.core.cards, plannerId);
    }
    await closeSecondRead(
      this.core,
      PLAN_CRITIQUE,
      critique.id,
      said("recordClosedReviewPlanCritiqued", {
        verdict: verdict
          ? CRITIQUE_VERDICT_WORDS[verdict.verdict]
          : saidPart("recordClosedReviewPlanNoVerdict"),
      }),
    );
  }

  private tellPlanner(
    planner: TaskRecord,
    run: PlanCritiqueRun,
    verdict: "clear" | "findings",
    findings: readonly PlanCritiqueFinding[],
  ): void {
    const shown = planCritiqueOf(planner)?.shown;
    // The planner is usually idle while its plan card waits, so the steer wakes
    // it with a turn of its own; a running turn hears it now.
    const wake = {
      facts: {
        kind: "plan-critique-findings" as const,
        task: { id: planner.id, key: planner.key, title: planner.title },
        cardId: run.cardId,
        earlier: shown?.version !== run.version,
        verdict,
        findings: [...findings],
        ...(run.model ? { model: run.model } : {}),
        ...(run.words ? { words: run.words } : {}),
      },
      once: `plan-critique:${run.reviewId ?? run.at}`,
    };
    const at = { ownerId: planner.id, cardId: run.cardId };
    tellAuthor(this.core, PLAN_CRITIQUE, at, planner.id, wake);
  }
}
