import * as m from "@shared/i18n/messages.generated";
import { type Said, type SaidPart, said, saidPart } from "@shared/i18n/said";
import {
  PLAN_CRITIQUE_ACTION,
  type PlanCritiqueFinding,
  planCritiqueCounts,
} from "@shared/planCritique";
import { CRITIQUE_BLOCK, CRITIQUE_LINE } from "@shared/quietRevision";
import type { PlanCritiqueRun } from "../storage/taskRecordTypes";
import {
  asSentence,
  type OutcomeBlock,
  type OutcomeRow,
  outcomeBlock,
  outcomeRows,
  quotedWords,
  shownReason,
} from "./outcomeBlock";
import { secondReadOffer, unfinishedFact } from "./secondReads";

/**
 * The Critique action a ready plan card offers, by the plan's critique as
 * it stands: none while a critique runs or once one is done at this very
 * version; Critique again once a finished critique read an earlier one.
 */
export function critiqueActionFor(
  run: PlanCritiqueRun | undefined,
  version: string,
): { id: string; label: string; critique: true } | undefined {
  const offer = secondReadOffer(run, version);
  if (!offer) return undefined;
  return {
    id: PLAN_CRITIQUE_ACTION,
    label: offer === "again" ? m.cardPlanCritiqueAgain() : m.cardPlanCritique(),
    critique: true,
  };
}

/** The model a sentence is about, or the critic where the record names none. */
const by = (run: PlanCritiqueRun): { model: string | SaidPart } => ({
  model: run.model ?? saidPart("cardCritiqueCritic"),
});

const unfinishedWords = (run: PlanCritiqueRun): Parameters<typeof unfinishedFact>[1] => ({
  running: (facts) => said("cardCritiqueRunning", facts),
  starting: said("cardCritiqueStarting"),
  noModel: said("cardCritiqueNoModel"),
  picked: (facts) => said("cardCritiquePickedMiss", facts),
  stopped: run.model ? said("cardCritiqueStoppedOn", by(run)) : said("cardCritiqueStopped"),
  blocked: ({ reason }) => said("cardCritiqueBlocked", { reason: asSentence(reason) }),
  failed: said("cardCritiqueFailed"),
});

/** Whether the plan on the card is the one the critique read, and when it changed if not. */
function versionFact(run: PlanCritiqueRun, version: string): Said {
  if (version === run.version) return said("cardCritiqueNotRevised");
  return said(version === run.toldVersion ? "cardCritiqueChangedWhileRead" : "cardCritiqueRevised");
}

const nameOf = (finding: PlanCritiqueFinding): Said =>
  said(finding.seriousness === "serious" ? "cardCritiqueSerious" : "cardCritiqueWorthRaising");

/** Serious first, each kind in the order the critic gave. */
function bySeriousness(findings: readonly PlanCritiqueFinding[]): PlanCritiqueFinding[] {
  const serious = findings.filter((finding) => finding.seriousness === "serious");
  return [...serious, ...findings.filter((finding) => finding.seriousness !== "serious")];
}

/** What it would do instead of one finding, after the rest of a sentence too long to show whole. */
function insteadRow(finding: PlanCritiqueFinding): OutcomeRow[] {
  const words = [shownReason(finding.sentence).rest, finding.instead].filter((part) => part.trim());
  return words.length > 0
    ? [{ name: nameOf(finding), words: words.map(quotedWords).join("<br>") }]
    : [];
}

function finishedBlock(run: PlanCritiqueRun, version: string): OutcomeBlock | undefined {
  // A critique kept before its findings were has only their counts.
  const counts = run.findings ? planCritiqueCounts(run.findings) : run.counts;
  if (!counts) return undefined;
  const { serious, worthRaising } = counts;
  if (serious + worthRaising === 0)
    return {
      state: "ok",
      headline: said("cardCritiqueClear", by(run)),
      rows: [],
      facts: version === run.version ? [] : [versionFact(run, version)],
    };
  const findings = bySeriousness(run.findings ?? []);
  return {
    state: "warn",
    headline:
      serious === 0
        ? said("cardCritiqueFoundWorth", { ...by(run), worthRaising })
        : worthRaising === 0
          ? said("cardCritiqueFoundSerious", { ...by(run), serious })
          : said("cardCritiqueFoundBoth", {
              ...by(run),
              serious,
              worthRaising: String(worthRaising),
            }),
    rows: findings.map((finding) => ({
      name: nameOf(finding),
      words: quotedWords(shownReason(finding.sentence).shown),
    })),
    facts: [versionFact(run, version)],
    fold: {
      summary: said("cardCritiqueInstead"),
      parts: [outcomeRows(findings.flatMap(insteadRow))].filter(Boolean),
    },
  };
}

function unfinishedBlock(run: PlanCritiqueRun, offered: boolean): OutcomeBlock | undefined {
  const fact = unfinishedFact(run, unfinishedWords(run));
  if (!fact) return undefined;
  if (run.state === "running") return { state: "running", headline: fact, rows: [], facts: [] };
  return {
    state: "warn",
    headline: said("cardCritiqueNotRun"),
    rows: [],
    facts: [fact, ...(offered ? [said("cardCritiquePressAgain")] : [])],
  };
}

/** A plan card's Critique block, in the app's words; empty while no critique was asked for. */
function critiqueBlock(run: PlanCritiqueRun | undefined, version: string, offered: boolean) {
  const block = run && (unfinishedBlock(run, offered) ?? finishedBlock(run, version));
  return block
    ? outcomeBlock(
        block,
        // i18n-exempt: attributes naming the block, never shown
        'class="inf-plan-critique-block" data-inf-plan-critique-block',
      )
    : "";
}

/**
 * A plan card with its Critique button and, above everything the planner
 * wrote, its Critique block, as the record has them; what the host drew
 * before goes first. `ready` says the card is a ready plan: any other
 * version of a critiqued card keeps the block and offers no Critique.
 */
export function drawnWithCritique<
  C extends { body: string; actions: { id: string; label?: string; critique?: true }[] },
>(card: C, run: PlanCritiqueRun | undefined, version: string, ready: boolean): C {
  const own = card.actions.filter((action) => !action.critique);
  // A planner's own choice named like the Critique keeps its place, and the card offers none.
  const taken = own.some((action) => action.id === PLAN_CRITIQUE_ACTION);
  const critique = ready && !taken ? critiqueActionFor(run, version) : undefined;
  const authored = card.body.replace(CRITIQUE_BLOCK, "").replace(CRITIQUE_LINE, "");
  return {
    ...card,
    body: `${critiqueBlock(run, version, critique !== undefined)}${authored}`,
    // Last, so the footer draws it left of the default and ⌘2 presses it.
    actions: critique ? [...own, critique] : own,
  };
}
