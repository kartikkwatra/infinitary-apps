import * as m from "@shared/i18n/messages.generated";
import { levelList } from "@shared/levelWords";
import type { ModelSlotsView } from "@shared/modelSlots";
import type { RoutingSettings } from "@shared/quota";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Escape in a model's open levels (Settings → Intelligence → Models) puts
 * focus back on that model's pill, so a keyboard user keeps their place
 * (docs/keyboard.md, "Lists and Settings"). A defect found in a browser
 * test: turning on a level for a model in Not in use moves its pill to that
 * level's lane, where the board draws it anew, and Escape then closed the
 * levels with focus on the page.
 */

const TERRA = "GPT-6.1 Terra";

/** The lane holding focus, `off` for Not in use. */
const focusedLane = () =>
  document.activeElement?.closest("[data-slot-group]")?.getAttribute("data-slot-group");

test("Escape in a model's levels goes back to its pill, in its new lane once a level moved it", async () => {
  let slots: ModelSlotsView = {
    usingDefaults: false,
    byName: [],
    models: [
      {
        provider: "openai-codex",
        providerLabel: "Codex",
        id: "gpt-6.1-terra",
        label: TERRA,
        slots: [],
      },
      {
        provider: "openai-codex",
        providerLabel: "Codex",
        id: "gpt-6-luna",
        label: "gpt-6-luna",
        slots: ["low"],
      },
    ],
  };
  const routing: RoutingSettings = { dynamicRouting: true, pins: [] };
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:models:slots", () => slots);
  bridge.answer("inf:models:slots:set", (key, slot, on) => {
    slots = {
      ...slots,
      models: slots.models.map((model) =>
        `${model.provider}/${model.id}` === key
          ? { ...model, slots: on ? [...model.slots, slot] : model.slots.filter((s) => s !== slot) }
          : model,
      ),
    };
    return slots;
  });
  bridge.answer("inf:settings:routing:get", routing);
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Intelligence", exact: true }));
  const head = page.getByRole("button", { name: /^Models/ });
  await expect.element(head).toBeVisible();
  if (head.element().getAttribute("aria-expanded") !== "true") await userEvent.click(head);
  await expect.element(head).toHaveAttribute("aria-expanded", "true");

  const pill = page.getByRole("button", { name: TERRA, exact: true });
  const panel = page.getByRole("complementary", {
    name: m.settingsLevelsPanelLabel({ model: TERRA }),
  });
  const premium = panel.getByRole("checkbox", {
    name: m.settingsLevelsPanelUseAt({ model: TERRA, level: levelList(["premium"]) }),
    exact: true,
  });

  // Enter on the pill in Not in use opens its levels; Escape with nothing changed goes back to it.
  (pill.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(premium).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(pill).toHaveFocus();
  expect(focusedLane()).toBe("off");

  // Space turns on the On demand level, and the pill leaves Not in use for its lane.
  await userEvent.keyboard("{Enter}");
  await expect.element(premium).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.element(premium).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(() => document.querySelector(`[data-slot-group="premium"] [aria-label="${TERRA}"]`))
    .not.toBeNull();
  await expect.element(premium).toHaveFocus();

  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(pill).toHaveFocus();
  expect(focusedLane()).toBe("premium");
  expect(pill.element().matches(":focus-visible")).toBe(true);
  // Escape closed the levels alone: Settings is still open.
  expect(document.querySelector("[data-screen-label]")?.getAttribute("data-screen-label")).toBe(
    "Settings",
  );
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
