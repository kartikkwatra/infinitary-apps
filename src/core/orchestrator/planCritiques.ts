import { createHash } from "node:crypto";
import type { Card } from "@shared/cards";
import { type FactDotState, factDotSvg } from "@shared/factDot";
import * as m from "@shared/i18n/messages.generated";
import {
  englishOf,
  type SaidPart,
  said,
  saidLine,
  saidMark,
  saidPart,
  wordedLine,
} from "@shared/i18n/said";
import { SWITCH_MISS_MESSAGES, type SwitchMiss } from "@shared/modelSwitch";
import {
  isPlanCritique,
  PLAN_CRITIQUE_ACTION,
  type PlanCritiqueFinding,
  type PlanCritiqueVerdict,
  planCritiqueVerdictOf,
} from "@shared/planCritique";
import type { PlanPart } from "@shared/planParts";
import { CRITIQUE_LINE } from "@shared/quietRevision";
import type { EmittedAction } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import type { PlanCritique, PlanCritiqueRun } from "../storage/taskRecordTypes";
import { TaskService } from "../tasks/taskService";
import type { CardService } from "./cardService";
import type { CrewCore } from "./crewCore";
import { SUPERVISOR_STEER, type TaskRuntime } from "./crewRuntime";
import type { PickTarget } from "./reviewModelMenu";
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
 * title, words, parts, steps and choices - never the host's own lines, so
 * a host refresh of the Critique line is the same version and a planner's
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
 * declares), asks nothing more, is no design-only preview, and has exactly
 * one default and no host effect, so its one choice is the approval.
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
  if (task.shape?.kind !== "plan" && !card.planParts?.length) return false;
  if (card.asking || card.designOnly) return false;
  const actions = card.actions ?? [];
  return (
    actions.filter((action) => action.default).length === 1 &&
    !actions.some((action) => action.effect || action.care || action.until)
  );
}

/**
 * The Critique action a ready plan card offers, by the plan's critique as
 * it stands: none while a critique runs or once one is done at this very
 * version; Critique again once a finished critique read an earlier one.
 */
export function critiqueActionFor(
  run: PlanCritiqueRun | undefined,
  version: string,
): { id: string; label: string; critique: true } | undefined {
  if (run?.state === "running") return undefined;
  if (run?.state === "done" && run.version === version) return undefined;
  const again = run?.state === "done";
  return {
    id: PLAN_CRITIQUE_ACTION,
    label: again ? m.cardPlanCritiqueAgain() : m.cardPlanCritique(),
    critique: true,
  };
}

/** The actions with the plan's Critique where it belongs: after every other, so it sits left of the default and takes ⌘2. */
export function withCritiqueAction<A extends { critique?: true }>(
  actions: readonly A[],
  critique: A | undefined,
): A[] {
  const others = actions.filter((action) => !action.critique);
  return critique ? [...others, critique] : others;
}

// i18n-exempt: the Critique line's markup attributes, never words
const LINE_ATTRIBUTES = 'class="inf-plan-critique" data-inf-plan-critique';

/** The line's state dot: running, done with nothing serious, done with something serious, read an earlier version, or not run. */
function critiqueDot(run: PlanCritiqueRun, version: string): FactDotState {
  if (run.state === "running") return "running";
  if (run.state === "not-run") return "warn";
  if (run.version !== version) return "idle";
  return (run.counts?.serious ?? 0) > 0 ? "warn" : "ok";
}

/**
 * The card's one Critique line, in the app's words, with its state dot;
 * empty while no critique was asked for.
 */
export function critiqueLine(run: PlanCritiqueRun | undefined, version: string): string {
  if (!run) return "";
  const fact = (() => {
    if (run.state === "running")
      return run.model
        ? said("cardPlanCritiqueRunning", { model: run.model })
        : said("cardPlanCritiqueStarting");
    if (run.state === "done") {
      const model = run.model ?? "";
      return run.version === version
        ? said("cardPlanCritiqueDone", {
            model,
            serious: String(run.counts?.serious ?? 0),
            worthRaising: String(run.counts?.worthRaising ?? 0),
          })
        : said("cardPlanCritiqueEarlier", { model });
    }
    switch (run.notRun) {
      case "no-model":
        return said("cardPlanCritiqueNoModel");
      case "picked":
        return said("cardPlanCritiquePickedMiss", {
          model: run.model ?? "",
          reason: { m: SWITCH_MISS_MESSAGES[run.miss ?? "unserved"] },
        });
      case "stopped":
        return said("cardPlanCritiqueStopped");
      case "blocked":
        return said("cardPlanCritiqueBlocked", { reason: run.why ?? "" });
      default:
        return said("cardPlanCritiqueFailed");
    }
  })();
  const state = critiqueDot(run, version);
  return `<p ${LINE_ATTRIBUTES} data-state="${state}">${factDotSvg(state)}${saidMark(fact)}</p>`;
}

/**
 * A plan card's body with its Critique line as given, at the body's end,
 * where it sits just above the card's reply field and buttons; a line drawn
 * elsewhere before moves there.
 */
export function withCritiqueLine(body: string, line: string): string {
  const rest = body.replace(CRITIQUE_LINE, "");
  return line ? `${rest.replace(/\s+$/, "")}${line}` : rest;
}

/** The planner's critique record. */
export function planCritiqueOf(record: TaskRecord | undefined): PlanCritique | undefined {
  return record?.delivery?.planCritique;
}

type PlanCardInput = Parameters<typeof planCardVersion>[0] & Parameters<typeof isReadyPlanCard>[1];

function readyVersion(tasks: Tasks, taskId: string, declared: PlanCardInput): string | undefined {
  return isReadyPlanCard(tasks.get(taskId), declared) ? planCardVersion(declared) : undefined;
}

/**
 * A crewmate's card as it goes up, with the plan's Critique button and line
 * when it is a ready plan; its version is what the planner declared, read
 * before the host added anything.
 */
export function withPlanCritique<C extends { body: string; actions: EmittedAction[] }>(
  tasks: Tasks,
  taskId: string,
  declared: PlanCardInput,
  card: C,
): C {
  const version = readyVersion(tasks, taskId, declared);
  // A planner's own choice named like the Critique keeps its place, and the card offers none.
  if (version === undefined || card.actions.some((action) => action.id === PLAN_CRITIQUE_ACTION))
    return card;
  const run = planCritiqueOf(tasks.get(taskId))?.run;
  return {
    ...card,
    actions: withCritiqueAction(card.actions, critiqueActionFor(run, version)),
    body: withCritiqueLine(card.body, critiqueLine(run, version)),
  };
}

/**
 * Keep the plan card up now and its version, which the Critique press and
 * line read; a revision that is no ready plan any more takes it back, so
 * nothing critiques a card that asks a question.
 */
export function keepPlanShown(
  tasks: Tasks,
  taskId: string,
  cardId: string,
  declared: PlanCardInput,
): void {
  const version = readyVersion(tasks, taskId, declared);
  const current = planCritiqueOf(tasks.get(taskId));
  if (version === undefined && current?.shown?.cardId !== cardId) return;
  tasks.delivery.recordChangeEvidence(taskId, {
    planCritique: { ...current, shown: version === undefined ? undefined : { cardId, version } },
  });
}

/** The planner's critique as a running one stands now: one whose task closed without a verdict did not run. */
function settledRun(tasks: Tasks, run: PlanCritiqueRun | undefined): PlanCritiqueRun | undefined {
  if (run?.state !== "running" || !run.reviewId) return run;
  const critique = tasks.get(run.reviewId);
  if (critique && !TaskService.isClosed(critique)) return run;
  return { ...run, state: "not-run", notRun: "stopped" };
}

/** Write the planner's critique run. */
export function recordCritiqueRun(tasks: Tasks, plannerId: string, run: PlanCritiqueRun): void {
  const current = planCritiqueOf(tasks.get(plannerId));
  tasks.delivery.recordChangeEvidence(plannerId, { planCritique: { ...current, run } });
}

/**
 * End the Critique press's send-away for good: the card reached the stage,
 * or the findings never reached the planner, so no turn of his answers them.
 * Its record change rechecks the held card (`CardService.recheckHeld`).
 */
export function endCritiqueAway(tasks: Tasks, card: Pick<Card, "id" | "taskId">): void {
  const record = card.taskId ? tasks.get(card.taskId) : undefined;
  const run = planCritiqueOf(record)?.run;
  if (!record || run?.awayAt === undefined || run.cardId !== card.id) return;
  const { awayAt: _away, ...rest } = run;
  recordCritiqueRun(tasks, record.id, rest);
}

/** A critique routed to no model names the one its session opened on, while it still runs. */
export function nameRunningModel(
  tasks: Tasks,
  cards: Pick<CardService, "get" | "put">,
  plannerId: string,
  critiqueId: string,
  model: string | undefined,
): void {
  const run = planCritiqueOf(tasks.get(plannerId))?.run;
  if (!model || run?.state !== "running" || run.reviewId !== critiqueId || run.model) return;
  recordCritiqueRun(tasks, plannerId, { ...run, model });
  refreshPlanCard(tasks, cards, plannerId);
}

/**
 * Draw the plan card's Critique line and button again from the record: the
 * one host refresh after a press, a start, a verdict or a critique's close.
 * A card no longer up, or one the planner replaced, is left alone.
 */
export function refreshPlanCard(
  tasks: Tasks,
  cards: Pick<CardService, "get" | "put">,
  plannerId: string,
): void {
  const planner = tasks.get(plannerId);
  const critique = planCritiqueOf(planner);
  const shown = critique?.shown;
  if (!planner || !shown || TaskService.isClosed(planner)) return;
  const run = settledRun(tasks, critique.run);
  if (run !== critique.run && run) recordCritiqueRun(tasks, plannerId, run);
  const card = cards.get(shown.cardId);
  if (!card || card.taskId !== plannerId) return;
  const actions = withCritiqueAction(card.actions, critiqueActionFor(run, shown.version));
  const body = withCritiqueLine(card.body, critiqueLine(run, shown.version));
  const sameActions =
    actions.length === card.actions.length &&
    actions.every(
      (action, index) => JSON.stringify(action) === JSON.stringify(card.actions[index]),
    );
  if (sameActions && body === card.body) return;
  cards.put({ ...card, actions, body }, { revise: true });
  // What was kept with the offer the card showed - the plan's parts and a
  // marked yes - stays the card's at the new one.
  const delivery = tasks.get(plannerId)?.delivery;
  const offerId = cards.get(shown.cardId)?.offerId;
  if (!offerId) return;
  const offer = delivery?.requiredActionOffer;
  if (offer?.cardId === shown.cardId && offer.offerId !== offerId)
    tasks.delivery.recordPermissionRecords(plannerId, {
      requiredActionOffer: { ...offer, offerId },
    });
  const allowance = delivery?.allowanceOffers?.find((entry) => entry.card === shown.cardId);
  if (allowance && allowance.offer !== offerId) {
    const { card: _card, ...kept } = allowance;
    tasks.delivery.offerAllowance(plannerId, shown.cardId, { ...kept, offer: offerId });
  }
}

/**
 * The captain's Critique press on a ready plan card and the critique it
 * starts (#426, docs/delivery-rigor.md "Critiquing a plan"): the press
 * closes, approves and files nothing; the critique is a review child of the
 * planner whose one typed verdict goes to the planner once, and the card's
 * Critique line follows it.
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

  /**
   * The press: records the critique as starting, draws the card again with
   * its line and without the button, sends it off the stack, writes its
   * started line in the card's thread and on the feed, and starts the
   * critique behind it. The card comes back once the critique is in
   * (`critiqueHolds`); one that cannot start says why on the line and comes
   * back at once. Its choices stay the captain's either way, and the press
   * resolves nothing: its click answers with no choice.
   */
  press(
    card: Card,
    words: string | undefined,
    /** Where the model picked on the button's menu leads; absent for Auto, the app's choice as before. */
    picked?: Promise<PickTarget>,
  ): Record<string, never> {
    const planner = this.plannerOf(card);
    const shown = planCritiqueOf(planner)?.shown;
    if (!planner || !shown) return {};
    const open = planCritiqueOf(planner)?.run;
    if (open?.state === "running") return {};
    const trimmed = words?.trim() || undefined;
    const now = this.core.now();
    recordCritiqueRun(this.tasks, planner.id, {
      cardId: shown.cardId,
      version: shown.version,
      state: "running",
      ...(trimmed ? { words: trimmed } : {}),
      awayAt: now,
      at: now,
    });
    refreshPlanCard(this.tasks, this.core.cards, planner.id);
    this.core.cards.sendAwayForCritique(card.id);
    const line = saidLine(
      trimmed
        ? said("cardPlanCritiqueStartedWords", { words: trimmed })
        : said("cardPlanCritiqueStarted"),
    );
    this.core.cards.addMessage(card.id, "host", wordedLine(line));
    this.tasks.note(planner.id, line.text, {
      news: false,
      feed: true,
      data: { said: line.said, feedLine: true },
    });
    // Only a started critique records its task on the run, which its close
    // settles; a start that ends any other way leaves a run nothing settles.
    const unstarted = (why: string | SaidPart) => {
      const run = planCritiqueOf(this.tasks.get(planner.id))?.run;
      if (run?.state === "running" && !run.reviewId && run.version === shown.version)
        this.notRun(planner.id, shown, "failed", why, trimmed);
    };
    // A picked model that cannot take the critique now starts none, and the line says why.
    const start = async (target: PickTarget | undefined) => {
      if (target && "miss" in target) {
        const why = saidPart(SWITCH_MISS_MESSAGES[target.miss]);
        this.notRun(planner.id, shown, "picked", why, trimmed, {
          model: target.name,
          miss: target.miss,
        });
        return;
      }
      await this.core.intake.commissionCritique(planner.id, {
        started: "critique",
        ...(trimmed ? { words: trimmed } : {}),
        ...(target && "named" in target ? { named: target.named } : {}),
        ...(target && "level" in target ? { level: target.level } : {}),
      });
      unstarted(saidPart("recordNoteReviewPlanCritiqueDidNotStart"));
    };
    void Promise.resolve(picked)
      .then(start)
      .catch((caught: unknown) =>
        unstarted(caught instanceof Error ? caught.message : String(caught)),
      );
    return {};
  }

  private notRun(
    plannerId: string,
    shown: { cardId: string; version: string },
    notRun: NonNullable<PlanCritiqueRun["notRun"]>,
    why: string | SaidPart,
    words?: string,
    picked?: { model: string; miss: SwitchMiss },
  ): void {
    const planner = this.tasks.get(plannerId);
    if (!planner || TaskService.isClosed(planner)) return;
    const run = planCritiqueOf(planner)?.run;
    recordCritiqueRun(this.tasks, plannerId, {
      ...(run?.version === shown.version ? run : {}),
      cardId: shown.cardId,
      version: shown.version,
      state: "not-run",
      notRun,
      // The English why the record keeps; the card's line words it from notRun.
      why: typeof why === "string" ? why : englishOf(why),
      ...(picked ?? {}),
      ...(words ? { words } : {}),
      at: this.core.now(),
    });
    this.tasks.note(plannerId, said("recordNoteReviewPlanCritiqueNotRun", { why }), {
      news: true,
    });
    refreshPlanCard(this.tasks, this.core.cards, plannerId);
  }

  /**
   * A critique reported: its typed verdict is its only answer. The counts go
   * on the planner's record and line, the findings go to the planner once,
   * and the critique closes. A report with no verdict, like a blocked one,
   * closes it as not run, so the card offers Critique again.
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
        const counts = {
          serious: verdict.findings.filter((finding) => finding.seriousness === "serious").length,
          worthRaising: verdict.findings.filter((finding) => finding.seriousness !== "serious")
            .length,
        };
        const told = ours.toldAt === undefined;
        // A critique started with no model routed names the one its session ran on.
        const served = ours.model ? undefined : task.session?.modelRef();
        const model = served
          ? (this.core.options.router?.modelLabel(served) ?? served.id)
          : undefined;
        recordCritiqueRun(this.tasks, plannerId, {
          ...ours,
          ...(model ? { model } : {}),
          state: "done",
          counts,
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
        if (told) this.tellPlanner(planner, ours, verdict.verdict, verdict.findings);
      }
      refreshPlanCard(this.tasks, this.core.cards, plannerId);
    }
    await this.core.settling.closing
      .closeTask(critique.id, {
        status: "done",
        reason: "finished",
        actor: "host",
        said: said("recordClosedReviewPlanCritiqued", {
          verdict: verdict
            ? CRITIQUE_VERDICT_WORDS[verdict.verdict]
            : saidPart("recordClosedReviewPlanNoVerdict"),
        }),
        feed: false,
      })
      .catch((caught: unknown) => {
        const message = caught instanceof Error ? caught.message : String(caught);
        if (this.tasks.get(critique.id))
          this.tasks.note(
            critique.id,
            said("recordNoteReviewPlanCritiqueCloseFailed", { error: message }),
            { news: true, data: { closeFailed: message } },
          );
      });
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
    void this.core.steer
      .steerInternal(planner.id, wake, SUPERVISOR_STEER)
      .catch((caught: unknown) => {
        console.warn("[crew] the plan critique's findings were not delivered:", caught);
        endCritiqueAway(this.tasks, { id: run.cardId, taskId: planner.id });
      });
  }
}
