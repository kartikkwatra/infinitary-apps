import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * Clear on answers brought over from a card that ended applies at once on a
 * phone too (docs/card-authoring.md, "A question asked again"). The phones'
 * own card page (`cardHost.ts`) mounts the body in this page beside a
 * stand-in for the phone's native code, which sends it what
 * `PhoneCardDrafts.clearBroughtOver` sends on both.
 */
const WORDS = "The old fish market";
const BODY = `<fieldset><legend>Which harbour?</legend>
    <label><input type="radio" name="harbour" value="north"> North Basin</label>
    <label><input type="radio" name="harbour" value="other" data-inf-write-in> Something else</label>
  </fieldset>`;

const inBody = <T>(read: () => T): Promise<T> =>
  commands.evaluateInFrame({ title: "Card body" }, read.toString()) as Promise<T>;
const words = () =>
  inBody(
    () =>
      (document.querySelector("[data-inf-write-in-field]") as HTMLTextAreaElement | null)?.value,
  );
const picked = () =>
  inBody(() => (document.querySelector("[data-inf-write-in]") as HTMLInputElement).checked);

test("the phone's Clear empties an answer brought over at once while the caret stands in its field", async () => {
  window.webkit = { messageHandlers: { cardHost: { postMessage: async () => null } } };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  await window.phoneCard.mount({
    body: BODY,
    theme: "dark",
    fill: [{ name: "harbour", values: [], changed: true, written: WORDS }],
    readOnly: false,
    actions: [],
    width: "regular",
  });
  await expect.poll(words).toBe(WORDS);
  await inBody(() =>
    (document.querySelector("[data-inf-write-in-field]") as HTMLTextAreaElement).focus(),
  );

  const clear = { name: "harbour", values: [], changed: false, skipped: true, cleared: true };
  expect(window.phoneCard.fill([clear])).toBe(true);
  await expect.poll(picked).toBe(false);
  expect(await words()).toBe("");
});
