import {
  AFTER_MERGE_DOER_WORDS,
  type AfterMergeShown,
  afterMergeWaitLine,
} from "@shared/afterMerge";
import { mergeEffectOf } from "@shared/cardActionEffects";
import type { Card, CardAction } from "@shared/cards";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import type { NamedLine } from "@shared/namedList";
import type { RequiredAction } from "@shared/requiredActions";
import { escapeHtml } from "./prototypeSrcdoc";

/**
 * What happens after a merge card's merge (INF-3149, the captain's direction
 * C): one strip the host writes inside the card's body, so it scrolls with
 * the body and never takes the body's room. It is part of the body's own
 * document, not chrome beside the frame, because a frame scrolled wholly out
 * of sight never draws (docs/renderer.md). Where it sits is
 * `afterMergeParts`.
 * The captain's own required actions come first, under a lead in the
 * warning color - work only the captain can do - then the steps the crew
 * starts on its own (INF-2796), each naming who does it: a crewmate, or the
 * first mate for a change in the app itself, a task assigned to it (INF-3060's
 * finding 4). A card with neither has no strip: the empty string.
 * A card that merges nothing, such as a plan, declares steps only the
 * captain can do that wait for no merge, so its lead says that instead
 * (docs/required-actions.md, "A plan's steps"). A plan card whose body the
 * host drew them in, beside when each part starts, skips them here
 * (`planStepsInBody`); a card shown before that keeps them at the top.
 * Its look is `AFTER_MERGE_STYLE` in the card's stylesheet, its margin
 * toward the body by `place`, the end of the body it sits at.
 */
export function afterMergeStrip(
  shownActions: readonly RequiredAction[] = [],
  steps: readonly AfterMergeShown[] = [],
  merges = true,
  body = "",
  place: "start" | "end" = "start",
): string {
  const actions = !merges && planStepsInBody(body) ? [] : shownActions;
  if (!actions.length && !steps.length) return "";
  const text = (words: string) => escapeHtml(words);
  const requiredLead = merges ? m.cardRequiredActionsLead() : m.cardCaptainStepsLead();
  const lead = (who: "captain" | "crew", words: string) =>
    `<p data-inf-after-merge-lead="${who}">${text(words)}</p>`;
  const yours = actions.length
    ? `<section aria-label="${text(requiredLead)}" data-inf-required-actions="">${lead("captain", requiredLead)}<ul>${actions
        .map(
          (action) =>
            `<li><span>${text(`${action.title}${FACT_GAP}${action.target}`)}</span><p>${text(action.consequence)}</p>${action.whyOnlyYou ? `<p>${text(m.cardWhyOnlyYou({ reason: action.whyOnlyYou }))}</p>` : ""}${stepMomentLines(action)}</li>`,
        )
        .join("")}</ul></section>`
    : "";
  const crews = steps.length
    ? `<section aria-label="${text(m.cardAfterMergeLead())}" data-inf-after-merge-steps="">${lead("crew", m.cardAfterMergeLead())}<ul>${steps
        .map((step) => {
          const doer = step.doer ?? "crewmate";
          const key = step.key ? `<span class="inf-mono">${text(step.key)}</span> ` : "";
          const goal = step.goal ? `<p>${text(step.goal)}</p>` : "";
          const waits = step.waitsFor?.length ? waitLine(afterMergeWaitLine(step.waitsFor)) : "";
          // What the captain's own merge click allows this step (INF-4574).
          const uses = step.uses
            ? `<p data-inf-after-merge-uses="">${text(m.cardAfterMergeUses({ uses: step.uses }))}</p>`
            : "";
          return `<li><span>${key}${text(step.title)}</span>${goal}${waits}${uses}<p data-inf-after-merge-doer="${doer}">${text(AFTER_MERGE_DOER_WORDS[doer])}</p></li>`;
        })
        .join("")}</ul></section>`
    : "";
  return `<div class="inf-panel" data-inf-after-merge="${place}">${yours}${crews}</div>`;
}

/** What a step waits for; the body's own fold opens every key where the line leaves some out. */
function waitLine({ text, rows }: NamedLine): string {
  const line = `<p>${escapeHtml(text)}</p>`;
  if (!rows) return line;
  const summary = `<summary><span>${escapeHtml(m.uiNamesShowAll({ count: rows.length }))}</span><span>${escapeHtml(m.uiListShowFewer())}</span></summary>`;
  const names = `<ul>${rows.map((row) => `<li>${escapeHtml(row)}</li>`).join("")}</ul>`;
  // i18n-exempt: not shown (markup); its words are the catalog's
  return `${line}<details data-inf-after-merge-names="">${summary}${names}</details>`;
}

/**
 * When a step for the captain asks beyond the merge the lead names: a tag
 * holding the merged work, or an outside event, in the plan card's words
 * (docs/required-actions.md, "A step's waits"). A step that waits only for
 * the merge draws nothing more, since the lead already says it.
 */
function stepMomentLines(action: RequiredAction): string {
  const needs = [
    ...(action.moment === "tag"
      ? [
          action.moment_tag
            ? m.planNeedTagMatching({ expression: action.moment_tag })
            : m.planNeedTag(),
        ]
      : []),
    ...(action.waits_for ? [m.planNeedEvent({ event: action.waits_for.why })] : []),
  ];
  return needs
    .map((need) => `<p data-inf-step-moment="">${escapeHtml(m.planStepAsksAfter({ need }))}</p>`)
    .join("");
}

/**
 * Where a card's after-merge strip sits in its body. A merge card ends its
 * body with it, after the change's own account and beside Merge (INF-8391,
 * the captain's "it should be close to the bottom"): what happens after the
 * merge reads once the change itself has. A card that merges nothing leads
 * its body with the steps only the captain can do, which wait for no merge.
 */
export function afterMergeParts(
  card: Pick<Card, "requiredActions" | "afterMerge" | "body" | "risk"> & {
    actions: readonly Pick<CardAction, "id" | "effect">[];
  },
): { lead?: string; trail?: string } {
  const merges = stepsWaitForMerge(card);
  const strip = afterMergeStrip(
    card.requiredActions,
    card.afterMerge,
    merges,
    card.body,
    merges ? "end" : "start",
  );
  if (!strip) return {};
  return merges ? { trail: strip } : { lead: strip };
}

/**
 * Whether a card's steps for the captain wait for its merge, so its strip
 * leads them with the merge's words (docs/required-actions.md, "A plan's
 * steps"): a merge button, or the risk only a merge card carries, which it
 * keeps once its buttons go - the app merging on its own, or a past card,
 * which keeps no button's effect. The phone's `PhoneCardPane` reads the same
 * rule.
 */
export function stepsWaitForMerge(
  card: { actions: readonly Pick<CardAction, "id" | "effect">[] } & Pick<Card, "risk">,
): boolean {
  return card.risk !== undefined || card.actions.some((action) => mergeEffectOf(action));
}

/**
 * Whether the host drew a plan card's steps for the captain in its body,
 * beside when each part starts (`planStepsPanel` in the core's
 * planPartsStrip.ts). The phone's `PhoneCardPane` reads the same mark.
 */
export function planStepsInBody(body: string): boolean {
  return /<section\b[^>]*\sdata-inf-plan-steps[\s=>]/.test(body);
}
