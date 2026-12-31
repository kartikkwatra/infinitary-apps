import { ownStyleSchema } from "@shared/ambientOwn";
import * as m from "@shared/i18n/messages.generated";
import type { Appearance } from "@shared/preferences";
import { DEFAULT_AMBIENT_STYLE } from "@shared/preferences";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import lofi from "../../src/renderer/src/ambient/own-samples/lofi.json";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

const LOFI_STYLE = ownStyleSchema.parse(lofi);
const LATE_SHIFT = "own-late-shift";
const RAINY_DESK = "own-rainy-desk";
const REFUSAL = "The saved settings are locked. Try again.";
const row = (id: string) => document.querySelector<HTMLElement>(`[data-setting="${id}"]`)!;
const picker = () => row("ambient-style").querySelector("select")!;
const button = (name: string) =>
  [...row("ambient-own").querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const remove = () => button(m.settingsSoundOwnRemove())!;
const cancel = () => button(m.settingsProjectsRemoveCancel());

// Outside request #2688: Remove of an own ambient style deleted it from every
// computer with no question. The row asks first, and only the question's own
// Remove deletes.
test("Remove asks in its row before an own style goes from every computer", async () => {
  const home = freshHome();
  const prefs = home["inf:shell:preferences"];
  if (!prefs || typeof prefs === "function") throw new Error("The seed holds no preferences");
  const first: Appearance = {
    ...prefs.appearance,
    ambientStyle: LATE_SHIFT,
    ambientVolume: 55,
    ambientOwnStyles: [
      { id: LATE_SHIFT, ...LOFI_STYLE },
      { id: RAINY_DESK, ...LOFI_STYLE, name: "Rainy desk" },
    ],
  };
  let look = first;
  let refuse = false;
  const removals: unknown[] = [];
  const saves: Appearance[] = [];
  const bridge = fakeBridge(home);
  bridge.answer("inf:shell:preferences", () => ({ ...prefs, appearance: look }));
  bridge.answer("inf:settings:appearance:get", () => look);
  bridge.answer("inf:settings:appearance:set", (next) => {
    look = next as Appearance;
    saves.push(look);
    return look;
  });
  bridge.answer("inf:settings:own-list:remove", (removal) => {
    if (refuse) throw new Error(REFUSAL);
    removals.push(removal);
    const styles = (look.ambientOwnStyles ?? []).filter(
      (style) => style.id !== (removal as { id: string }).id,
    );
    look = { ...look, ambientOwnStyles: styles };
    return { styles, themes: [] };
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }));
  await userEvent.click(page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }));
  await expect.poll(() => row("ambient-own")).toBeTruthy();
  const settingsStays = () =>
    expect(document.querySelector("[data-screen-label]")?.getAttribute("data-screen-label")).toBe(
      "Settings",
    );

  picker().focus();
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(remove());
  await userEvent.keyboard("{Enter}");
  await expect.poll(cancel).toBeTruthy();
  expect(document.activeElement).toBe(cancel());
  expect(row("ambient-own").textContent).toContain(
    m.settingsSoundOwnRemoveAsk({ name: LOFI_STYLE.name }),
  );
  expect(removals).toEqual([]);

  await userEvent.keyboard("{Enter}");
  await expect.poll(cancel).toBeUndefined();
  expect(document.activeElement).toBe(remove());

  await userEvent.keyboard("{Enter}");
  await expect.poll(cancel).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  await expect.poll(cancel).toBeUndefined();
  settingsStays();
  expect(document.activeElement).toBe(remove());

  await userEvent.click(remove());
  await expect.poll(cancel).toBeTruthy();
  await userEvent.click(cancel()!);
  await expect.poll(cancel).toBeUndefined();
  expect(document.activeElement).toBe(remove());

  // The second click may land on Cancel or leave the question open; neither may delete.
  await userEvent.dblClick(remove());
  if (cancel()) await userEvent.click(cancel()!);
  await expect.poll(cancel).toBeUndefined();
  expect(removals).toEqual([]);

  await userEvent.click(remove());
  await expect.poll(cancel).toBeTruthy();
  await userEvent.selectOptions(picker(), RAINY_DESK);
  await expect.poll(cancel).toBeUndefined();
  await userEvent.selectOptions(picker(), LATE_SHIFT);
  await expect.poll(() => picker().value).toBe(LATE_SHIFT);
  expect(cancel()).toBeUndefined();

  // Another window's pick arrives as a preferences push.
  await userEvent.click(remove());
  await expect.poll(cancel).toBeTruthy();
  for (const ambientStyle of [RAINY_DESK, LATE_SHIFT]) {
    look = { ...look, ambientStyle };
    bridge.push("inf:shell:preferences", { ...prefs, appearance: look });
    await expect.poll(() => picker().value).toBe(ambientStyle);
    expect(cancel()).toBeUndefined();
  }
  expect(removals).toEqual([]);

  refuse = true;
  await userEvent.click(remove());
  await expect.poll(cancel).toBeTruthy();
  await userEvent.click(remove());
  await expect
    .poll(() => row("ambient-own").querySelector('[role="alert"]')?.textContent ?? "")
    .toContain(REFUSAL);
  await expect.poll(() => picker().value).toBe(LATE_SHIFT);
  refuse = false;

  saves.length = 0;
  await userEvent.click(remove());
  await expect.poll(cancel).toBeTruthy();
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(remove());
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => removals).toEqual([{ kind: "style", id: LATE_SHIFT }]);
  await expect.poll(() => picker().value).toBe(DEFAULT_AMBIENT_STYLE);
  expect(document.activeElement).toBe(picker());
  await expect.poll(() => saves.length).toBe(1);
  const { ambientStyle, ambientOwnStyles, ...others } = saves[0]!;
  const { ambientStyle: _style, ambientOwnStyles: _own, ...before } = first;
  expect(others).toEqual(before);
  expect(ambientStyle).toBe(DEFAULT_AMBIENT_STYLE);
  expect(ambientOwnStyles?.map((style) => style.id)).toEqual([RAINY_DESK]);

  // Outside the question Escape is Settings' own, as beside every other row question.
  await userEvent.selectOptions(picker(), RAINY_DESK);
  await userEvent.click(remove());
  await expect.poll(cancel).toBeTruthy();
  await userEvent.keyboard("{Tab}{Tab}");
  expect(document.activeElement).toBe(row("ambient-volume").querySelector("input"));
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => row("ambient-own")).toBeNull();
  expect(removals).toEqual([{ kind: "style", id: LATE_SHIFT }]);
});
