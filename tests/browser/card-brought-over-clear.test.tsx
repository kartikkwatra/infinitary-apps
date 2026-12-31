import type { FrameAnswer } from "@shared/plugins/bridge";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { bodyDrawn, inCardBody, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Clear on answers brought over from a card that ended applies at once
 * (docs/card-authoring.md, "A question asked again": "Clear is an ordinary
 * change of the draft"), even with the caret in the question's own Something
 * else field, where another window's change would wait.
 */
const TITLE = "Choose where the survey starts";
const WORDS = "The old fish market";
const WRITTEN: FrameAnswer = { name: "harbour", values: [], changed: true, written: WORDS };
const BODY = `<fieldset><legend>Which harbour?</legend>
    <label><input type="radio" name="harbour" value="north"> North Basin</label>
    <label><input type="radio" name="harbour" value="other" data-inf-write-in> Something else</label>
  </fieldset>`;

const answered = () =>
  inCardBody(TITLE, () => {
    const row = document.querySelector("input[data-inf-write-in]") as HTMLInputElement;
    const field = document.querySelector("[data-inf-write-in-field]") as HTMLTextAreaElement | null;
    return { picked: row.checked, words: field?.value ?? "" };
  });

test("the Clear key empties an answer brought over at once while the caret stands in its field", async () => {
  const home = subscribed(
    await seededHome({
      title: TITLE,
      body: BODY,
      actions: [{ id: "go", label: "Start the survey", default: true }],
      answer: WRITTEN,
      options: ["north"],
    }),
  );
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  await openSize();
  await openWindow(bridge);
  const frame = page.frameLocator(page.elementLocator(await bodyDrawn(TITLE)));
  await stageAtRest();
  await expect.poll(answered).toEqual({ picked: true, words: WORDS });
  const line = () => document.querySelector("[data-card-brought-over]");
  await expect.poll(line).not.toBeNull();

  await frame.getByRole("textbox").click();
  // The key as the main process sends it on, which moves the caret nowhere.
  bridge.push("inf:keyboard:command", { command: "cards.clear-brought-over" });
  await expect.poll(line).toBeNull();
  await expect.poll(answered).toEqual({ picked: false, words: "" });
  await expect
    .poll(() => bridge.requests("inf:cards:draft").at(-1)?.[1]?.answers)
    .toEqual([{ name: "harbour", values: [], changed: false }]);
});
