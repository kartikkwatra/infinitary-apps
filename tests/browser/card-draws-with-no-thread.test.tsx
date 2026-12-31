import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * The captain's report on INF-23943, "this card is taking a long time to
 * load": on a slow link the answer that brings a card's thread waits behind a
 * long card list, and the card stood blank meanwhile. Here that answer never
 * comes. A card the home lists with no thread draws its body all the same; one
 * with a thread waits, so its width never changes under the captain
 * (docs/renderer.md, "Initial thread history").
 */
const FIRST = "Pick the release window";
const QUIET = "Keep the old branch name until the checks know the new one";
const TALKED = "Choose the berth for the night";
const berths = (n: number) =>
  Array.from({ length: n }, (_, i) => `<p>Berth ${i + 1} is free at high tide.</p>`).join("");

test("a card with no thread draws while its thread's read is out, and one with a thread waits", async () => {
  const home = subscribed(
    await seededHome({
      notes: [
        { id: "first", title: FIRST, body: berths(6) },
        { id: "quiet", title: QUIET, body: berths(60) },
        { id: "talked", title: TALKED, body: berths(6), line: "Which berth is deeper?" },
      ],
    }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:cards:thread", (() => new Promise(() => {})) as never);
  await page.viewport(1_347, 837);
  await openWindow(bridge);
  await bodyDrawn(FIRST);
  await stageAtRest();

  const next = page.getByRole("button", { name: "Next card", exact: true });
  await userEvent.click(next);
  await expect.element(page.getByRole("region", { name: QUIET, exact: true })).toBeVisible();
  await bodyDrawn(QUIET);
  await stageAtRest();

  await userEvent.click(next);
  await expect.element(page.getByRole("region", { name: TALKED, exact: true })).toBeVisible();
  expect(document.querySelector(`iframe[title="${TALKED} body"]`)).toBeNull();
});
