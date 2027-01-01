import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { afterEach, expect, test } from "vitest";
import { lastTurnLane, lastTurnRise } from "../../src/renderer/src/app/promptGeometry";
import { CARD_LEAD_AIR, CARD_MAX_HEIGHT } from "../../src/renderer/src/design/cards/ResponseCard";
import styles from "../../src/renderer/src/design/styles.css?inline";

/**
 * The captain's ask for laptop windows ("we can better squeeze the top and
 * bottom white space ... so we can free up more real estate for the card
 * body") and the approved rule for it: for every page height from 400 px to
 * 1,600 px, read from the app's own stylesheet in a real page of that
 * height,
 * - a taller window never gives a card less room;
 * - a card never gets less room than the earlier rule gave it, which gave
 *   its air back only below 864 px;
 * - from 1,248 px tall the room is exactly what it was;
 * - our message box stands lower than the release's (docs/renderer.md, "Short
 *   windows"), so a card never gets less room than the release's shares give.
 * - at the smallest window the last message over the box leaves the card no
 *   less than the release's does, so a tall draft never hides the whole body.
 * The room is the card's, and what the air over its title leaves of it.
 */
const FROM = 400;
const TO = 1600;
const EARLIER = "clamp(0px, 864px - 100vh, 144px)";
/** The release's own shares: 14 px over the message box, and 84 of the 96 px under it. */
const RELEASE_SHARES = {
  "--stage-yield-lane": "calc(var(--stage-squeeze) * 14 / 144)",
  "--prompt-floor-base": "calc(var(--space-9) - var(--stage-squeeze) * 84 / 144)",
};
/** Chromium lays boxes out in 1/64 px, and the words' room is the difference of two. */
const LAYOUT_ROUNDING = 2 / 64;

const pages: HTMLIFrameElement[] = [];
afterEach(() => {
  for (const page of pages.splice(0)) page.remove();
});

function roomOf(
  rules: Record<string, string> = {},
): (height: number) => { card: number; words: number } {
  const page = document.createElement("iframe");
  page.style.cssText = "position: fixed; top: 0; left: 0; width: 1200px; border: 0;";
  document.body.append(page);
  pages.push(page);
  const inside = page.contentDocument as Document;
  const sheet = inside.createElement("style");
  sheet.textContent = styles;
  const card = inside.createElement("div");
  card.style.cssText = `position: absolute; width: 1px; height: ${CARD_MAX_HEIGHT};`;
  const air = inside.createElement("div");
  air.style.cssText = `position: absolute; width: 1px; height: ${CARD_LEAD_AIR};`;
  inside.head.append(sheet);
  inside.body.append(card, air);
  for (const [name, value] of Object.entries(rules))
    inside.documentElement.style.setProperty(name, value);
  return (height) => {
    page.style.height = `${height}px`;
    const room = card.getBoundingClientRect().height;
    return { card: room, words: room - air.getBoundingClientRect().height };
  };
}

test("a card's room follows the window at every height", () => {
  const now = roomOf();
  const earlier = roomOf({ "--stage-squeeze": EARLIER });
  const release = roomOf(RELEASE_SHARES);
  const wrong: string[] = [];
  const shorter = { card: 0, words: 0 };
  for (let height = FROM; height <= TO; height += 1) {
    const rooms = now(height);
    const before = earlier(height);
    const theirs = release(height);
    for (const part of ["card", "words"] as const) {
      const room = rooms[part];
      const was = before[part];
      if (room < shorter[part] - LAYOUT_ROUNDING)
        wrong.push(`${part} at ${height}: ${room} after ${shorter[part]}`);
      if (room < was - LAYOUT_ROUNDING) wrong.push(`${part} at ${height}: ${room}, was ${was}`);
      if (room < theirs[part] - LAYOUT_ROUNDING)
        wrong.push(`${part} at ${height}: ${room}, the release gives ${theirs[part]}`);
      if (height >= 1248 && Math.abs(room - was) > LAYOUT_ROUNDING)
        wrong.push(`${part} at ${height}: ${room}, not ${was}`);
      shorter[part] = room;
    }
  }
  expect(wrong).toEqual([]);
  // The captain's own window, 915 px at Size 110%: 832 px to the page. The
  // release gives back all 144 px there, and our card has 20 px more than that.
  const releaseEarlier = roomOf({ ...RELEASE_SHARES, "--stage-squeeze": EARLIER });
  expect(release(832).card - releaseEarlier(832).card).toBeCloseTo(112, 1);
  expect(now(832).card - release(832).card).toBeCloseTo(20, 1);
});

test("the last message leaves a card at the smallest window no less room than the release's does", () => {
  // The release hides 32 px of the message's lane in the air over the box.
  const round = [44];
  const release = roomOf({ ...RELEASE_SHARES, "--prompt-rise": `${lastTurnLane(round) - 32}px` });
  const now = roomOf({ "--prompt-rise": `${lastTurnRise(round)}px` });
  expect(now(SMALLEST_WINDOW.height).card).toBeGreaterThanOrEqual(
    release(SMALLEST_WINDOW.height).card - LAYOUT_ROUNDING,
  );
});
