/** What a card's body is made of, read from its markup alone, apart from the saved card's schema (cards.ts). */

/**
 * The tags `bodyShape` reads, in document order: a comment, a script or
 * style element with its raw text (so a `</figure>` inside a script string
 * closes nothing, as in the browser), or a figure or canvas tag.
 */
const PREVIEW_TAGS =
  /<!--[\s\S]*?(?:-->|$)|<(script|style)(?=[\s>/])[^>]*>(?:[\s\S]*?<\/\1\s*>|[\s\S]*$)|<(\/?)(figure|canvas)(?=[\s>/])[^>]*>/gi;

/**
 * What a body brings of its own: a style sheet, and controls of its own (a
 * `<canvas>` or a `<script>` outside every `<figure>`). A script inside a
 * figure only makes that figure move (FI3-796, the captain's yes), and a
 * canvas there only draws it (INF-16969).
 */
function bodyShape(body: string): { styled: boolean; playable: boolean } {
  let figures = 0;
  let styled = false;
  for (const [, raw, close, tag] of body.matchAll(PREVIEW_TAGS)) {
    const name = (raw ?? tag ?? "").toLowerCase();
    if (name === "style") styled = true;
    if (figures === 0 && ((name === "canvas" && !close) || name === "script")) {
      return { styled, playable: true };
    }
    if (name === "figure") figures = close ? Math.max(0, figures - 1) : figures + 1;
  }
  return { styled, playable: false };
}

/**
 * Whether a body lays out as a preview: a style sheet or controls of its
 * own. Only layout reads it - the card asks to be wide (core/pi/cardWidth.ts)
 * and, maximized, keeps the layout its author wrote (`data-inf-maximized`).
 * Everything that reads the body as copy asks `isPlayableBody`. A shape
 * test, never a kind.
 */
export function isPreviewBody(body: string): boolean {
  const shape = bodyShape(body);
  return shape.styled || shape.playable;
}

/**
 * Whether a body is a playable preview, running controls of its own: it is
 * markup first, so no change bar marks it (core/orchestrator/cardChanges.ts),
 * a revision compares it whole rather than by its questions
 * (`askedChange`, ./quietRevision), the first mate's context lines quote no
 * excerpt from it (core/orchestrator/firstmateContext.ts), a run card draws
 * it as no row (core/orchestrator/runCards.ts), and a press on one of its
 * drawings opens nothing unless the body's own script asks with
 * `inf.picture`. It decides nothing about questions: a named control is a
 * question on every card (INF-8777). A style sheet alone does not make a
 * body playable (INF-5452, INF-16969).
 */
export function isPlayableBody(body: string): boolean {
  return bodyShape(body).playable;
}

/** Host-derived, bounded destinations, never author selectors. */
export const REVISION_TARGETS_MAX = 512;
