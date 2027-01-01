/**
 * The composer's room on the stage (docs/composer.md, "Growth and reflow").
 * The input is pinned by its bottom and grows upward; the Firstmate's frame
 * lifts by half the growth. The input's top may come down to the frame's
 * bottom and no further.
 */

/** The input's bottom sits this far above the floor (`--space-5`). */
export const PROMPT_FLOOR = 24;
/** The air the stage's centre is measured with, whatever the floor (`STAGE_TOP`, `--space-9`). */
export const STAGE_AIR = 96;
/** How far a card reaches down into its air above the input (`--stage-yield-lane`, design/styles.css). */
export const stageYieldLane = (windowHeight: number) =>
  34 + Math.min(6, Math.max(0, (712 - windowHeight) / 2));
/** One line: the pill (`--prompt-height`). */
export const PROMPT_HEIGHT = 52;
/** The Firstmate and the card are centred this far above the stage's middle. */
export const STAGE_LIFT = 60;
/** The Firstmate's frame (HomeMate's `size`). */
export const MATE_FRAME = 300;
/**
 * One round of the last turn above the input (./LastTurn, docs/composer.md
 * "The last turn"): the captain's 22 px bubble, the 2 px under it, and the
 * reply's 20 px line.
 */
export const LAST_TURN_ROUND = 22 + 2 + 20;
/** The room between a round's own rows. */
export const LAST_TURN_ROW_GAP = 2;
/**
 * A press of a card's button, or a line typed under a card, on the strip
 * (INF-6337's plan): one 22 px row with the card's name and the bubble.
 */
export const LAST_TURN_CARD_ROW = 22;
/** The room between the two rounds, and between the newest and the input's top edge. */
export const LAST_TURN_GAP = 10;

/** The room the last turn takes above the input with rounds of these heights shown. */
export function lastTurnLane(heights: readonly number[]): number {
  return heights.reduce((lane, height) => lane + height + LAST_TURN_GAP, 0);
}

/** The whole lane, with two message rounds shown: what sits above the input must clear it. */
export const LAST_TURN_LANE = lastTurnLane([LAST_TURN_ROUND, LAST_TURN_ROUND]);

/**
 * The last turn sits 6 px under a tall card's pager, in the stage's air above
 * the input; the last turn takes the rest of its height from the card,
 * published with the composer's growth in `--prompt-rise` while a turn
 * shows. The Firstmate and the card lift by half of it, a tall card's cap
 * shrinks by all of it, and the input's own growth gives up as much. A card
 * shows only the newest round, so it gives up one round's share.
 */
export function lastTurnRise(heights: readonly number[]): number {
  return heights.length === 0 ? 0 : Math.max(0, lastTurnLane(heights) - 6);
}

/** The air the input keeps from the docked rails, both sides together (2 × `--space-4`). */
export const PROMPT_RAIL_MARGIN = 32;
/**
 * The narrowest the input is drawn between docked rails: its width in the
 * smallest window at 100% with Activity and Tasks both expanded (960 px less
 * two 300 px rails less `PROMPT_RAIL_MARGIN`), where every hint has a form
 * that fits its one line beside Add files (docs/composer.md).
 */
export const PROMPT_MIN_WIDTH = 328;

/**
 * Whether the docked rails would leave the input narrower than
 * `PROMPT_MIN_WIDTH` in a page `windowWidth` wide, with `left` and `right`
 * the px the rails ask for (`--rail-docked-*`, 0 for a rail with no expanded
 * panel, held panel or create slot). Then they fold for it, as they do for a card (docs/renderer.md,
 * "Docked rails and the input's room"). A larger Size makes the page
 * narrower, so it holds only above 100%: at 100% the smallest window leaves
 * exactly this width.
 */
export function promptFoldsRails(windowWidth: number, left: number, right: number): boolean {
  return left + right > 0 && windowWidth - left - right - PROMPT_RAIL_MARGIN < PROMPT_MIN_WIDTH;
}

/**
 * The tallest the input's shell may be in a window `windowHeight` tall.
 *
 * With the shell `h` tall its top is at `H - PROMPT_FLOOR - h`, and the
 * frame's bottom at `H/2 - STAGE_LIFT + (STAGE_AIR - PROMPT_FLOOR +
 * stageYieldLane(H) - (h - PROMPT_HEIGHT))/2 + MATE_FRAME/2` (`STAGE_TOP`).
 * Keeping the first at or below the second gives this bound: 414 px in an
 * 800 px window (8 lines fit), 248 px at the 640 px minimum (about 7).
 * A window a larger size makes shorter than that gives back the stage's air
 * (design/styles.css): the input's foot comes down and the frame's centre
 * follows only half of it, so this bound stays clear of the frame there too.
 * A foot that collapsed panel headers lift (./promptFoot) goes up by more
 * than the frame does, so HomePrompt takes the lift off this bound.
 */
export function promptShellMax(windowHeight: number): number {
  const air = PROMPT_FLOOR + STAGE_AIR + stageYieldLane(windowHeight);
  return windowHeight - air + 2 * STAGE_LIFT - MATE_FRAME - PROMPT_HEIGHT;
}
