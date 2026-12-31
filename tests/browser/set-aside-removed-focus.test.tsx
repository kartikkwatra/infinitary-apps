import * as m from "@shared/i18n/messages.generated";
import type { SetAsideView } from "@shared/setAside";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The last old copy removed from the keyboard (docs/devices.md, "What a move
 * set aside") goes at the press, as the captain's ask "almost every action i
 * take has a delay" wants, with focus on the words that took its place. One
 * that is not removed comes back with why, and focus is on its Remove again,
 * with nothing left that says it went. The list is read again after a
 * refusal, which a computer slow to answer can hold for seconds.
 */

const WORK: SetAsideView[number] = {
  move: "joined-1797193890000",
  at: 1_797_193_890_000,
  bytes: 3_145_728,
  record: false,
  needed: false,
  deviceId: "office",
  computer: "Office PC",
};
const LAST: SetAsideView[number] = {
  move: "joined-1797280290473",
  at: 1_797_280_290_473,
  bytes: 5_242_880,
  record: false,
  needed: false,
  deviceId: "studio",
  computer: "Studio Mac",
};
const LEFT = "Some files could not be removed.";
const LATE = "Studio Mac did not answer.";

test("a copy leaves at the press with focus on what is left, and a refusal says only itself and takes focus back", async () => {
  let copies: SetAsideView = [WORK, LAST];
  let answer: (refused: string | null) => void = () => {};
  let slow: Promise<void> | null = null;
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:retention:set-aside:get", async () => {
    await slow;
    return copies;
  });
  bridge.answer("inf:retention:set-aside:remove", async () => {
    const refused = await new Promise<string | null>((resolve) => {
      answer = resolve;
    });
    if (refused !== null) throw new Error(refused);
    copies = [];
    return copies;
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  const row = () => document.querySelector<HTMLElement>('[data-setting="set-aside"]');
  const removeOf = ({ move }: SetAsideView[number]) =>
    document.querySelector<HTMLElement>(`[data-set-aside="${move}"] [data-set-aside-remove]`);
  const said = () => row()?.querySelector<HTMLElement>('[role="status"]') ?? null;
  /** Removes a copy by its keys, and ends while the answer is still held. */
  const removeByKeys = async (copy: SetAsideView[number], times: number) => {
    removeOf(copy)?.focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => document.activeElement?.textContent)
      .toBe(m.settingsGeneralSetAsideKeep());
    await userEvent.keyboard("{Tab}{Enter}");
    await expect.poll(() => bridge.requests("inf:retention:set-aside:remove").length).toBe(times);
    await expect.poll(() => removeOf(copy)).toBeNull();
    expect(said()?.textContent).toBe(m.settingsGeneralSetAsideRemoved());
  };
  await expect.poll(() => removeOf(WORK)).not.toBeNull();

  // One that left something behind is off the list too, and says only that.
  await removeByKeys(WORK, 1);
  expect(document.activeElement).toBe(removeOf(LAST));
  copies = [LAST];
  answer(LEFT);
  await expect.poll(() => row()?.textContent).toContain(LEFT);
  await expect.poll(() => removeOf(WORK)).toBeNull();
  expect(said()).toBeNull();

  await removeByKeys(LAST, 2);
  expect(document.activeElement).toBe(said());
  let answerSlow = () => {};
  slow = new Promise((resolve) => {
    answerSlow = resolve;
  });
  answer(LATE);
  await expect.poll(() => row()?.textContent).toContain(LATE);
  await expect.poll(() => document.activeElement === removeOf(LAST)).toBe(true);
  expect(said()).toBeNull();
  slow = null;
  answerSlow();

  await removeByKeys(LAST, 3);
  answer(null);
  await expect.poll(() => row()?.textContent).not.toContain(LATE);
  expect(document.activeElement).toBe(said());
});
