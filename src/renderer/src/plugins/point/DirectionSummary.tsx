import { FACT_GAP } from "@shared/factGap";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { KnowledgeDirectionRef } from "@shared/knowledge";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import "../../character/crew/summary.css";
import "./directionSummary.css";

/** Fewer whole lines than this says too little to be worth cutting to. */
const MIN_LINES = 2;

/** Who a direction is for, as Knowledge names it (`directionScopeName`, src/panels/knowledge/words.ts), in the window's own catalog, which holds no panel's words. */
function scopeWords({ scope, scopeName }: KnowledgeDirectionRef): string {
  if (scope === "everywhere") return m.cardDirectionEverywhere();
  return scope === "captain" ? m.cardDirectionFirstMate() : scopeName;
}

/** A direction's facts beside its id: who it is for, what it is, its revision, and whether it stands. */
export function directionFacts(direction: KnowledgeDirectionRef): string[] {
  return [
    scopeWords(direction),
    direction.authority === "instruction" ? m.cardDirectionInstruction() : m.cardDirectionAdvice(),
    m.cardDirectionRevision({ revision: formatNumber(direction.revision) }),
    ...(direction.retired ? [m.cardKnowledgeRetired()] : []),
    ...(direction.revised ? [m.cardDirectionRevised()] : []),
  ];
}

/** The summary as assistive technology hears it, whole however much the window shows. */
export function directionSpoken(direction: KnowledgeDirectionRef): string {
  return [`d:${direction.id}`, ...directionFacts(direction), direction.text].join(". ");
}

/**
 * A standing direction's words beside the card that names it (docs/
 * knowledge.md, "Directions a card names"): whole, or past `height`, the
 * room the window leaves, cut at a line with an ellipsis and where the rest is.
 */
export function DirectionSummary({
  direction,
  height,
}: {
  direction: KnowledgeDirectionRef;
  height: () => number;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useCutWords(panel, words, height, direction, cut, setCut);
  return (
    <div
      ref={panel}
      className="fm-crew-summary fm-direction-summary"
      // PeekSummary's live line says the same words once, whole.
      aria-hidden="true"
      data-direction-id={direction.id}
    >
      <div className="head">
        <span className="key">{`d:${direction.id}`}</span>
        <span className="facts" data-direction-facts="">
          {directionFacts(direction).join(FACT_GAP)}
        </span>
      </div>
      <div ref={words} className="words" data-direction-words="">
        {direction.text}
      </div>
      {cut && (
        <div className="foot" data-direction-rest="">
          {m.cardDirectionRest()}
        </div>
      )}
      <div className="foot">{m.cardDirectionOpens()}</div>
    </div>
  );
}

function useCutWords(
  panelRef: RefObject<HTMLDivElement | null>,
  wordsRef: RefObject<HTMLDivElement | null>,
  height: () => number,
  direction: KnowledgeDirectionRef,
  cut: boolean,
  setCut: (cut: boolean) => void,
): void {
  // Before the first paint, and again once the line saying so has taken its room.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the refs' boxes follow the direction shown.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const words = wordsRef.current;
    if (!panel || !words) return;
    words.style.webkitLineClamp = "";
    const room = height() - (panel.offsetHeight - words.offsetHeight);
    const over = words.offsetHeight > room;
    if (over) {
      const line = Number.parseFloat(getComputedStyle(words).lineHeight);
      words.style.webkitLineClamp = String(Math.max(MIN_LINES, Math.floor(room / line)));
    }
    if (over && !cut) setCut(true);
  }, [direction, cut, height]);
}
