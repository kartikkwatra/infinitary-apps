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
 * A control pressed from the keyboard in Settings → Intelligence → Models
 * keeps focus through its save (a defect found while repairing a held merge
 * batch), so the person keeps their place and the next Escape closes the
 * model's open levels, not Settings. It shows its new value while the save is
 * still on its way (the captain's ask "almost every action i take has a
 * delay", primitives/predicted-changes.md). Each save here is held until the
 * test lets it go.
 */

const TERRA = "GPT-6.1 Terra";

const screenLabel = () =>
  document.querySelector("[data-screen-label]")?.getAttribute("data-screen-label");

/** One answer the test lets go of when it chooses, as a save still on its way. */
function held<T>() {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    answer: async (value: T) => {
      await gate;
      return value;
    },
  };
}

test("a level and Try first pressed by keys keep focus through their saves, so Escape closes the levels", async () => {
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
  let routing: RoutingSettings = { dynamicRouting: true, pins: [] };
  const levelSave = held<ModelSlotsView>();
  const pinSave = held<RoutingSettings>();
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
    return levelSave.answer(slots);
  });
  bridge.answer("inf:settings:routing:get", () => routing);
  bridge.answer("inf:settings:routing:set", (next) => {
    routing = next;
    return pinSave.answer(routing);
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Intelligence", exact: true }));
  const head = page.getByRole("button", { name: /^Models/ });
  await expect.element(head).toBeVisible();
  if (head.element().getAttribute("aria-expanded") !== "true") await userEvent.click(head);
  await expect.element(head).toHaveAttribute("aria-expanded", "true");

  // The keyboard's way into a model's levels: Enter on its pill, with focus on the first level.
  const pill = page.getByRole("button", { name: TERRA, exact: true });
  (pill.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const panel = page.getByRole("complementary", {
    name: m.settingsLevelsPanelLabel({ model: TERRA }),
  });
  const premium = panel.getByRole("checkbox", {
    name: m.settingsLevelsPanelUseAt({ model: TERRA, level: levelList(["premium"]) }),
    exact: true,
  });
  await expect.element(premium).toHaveFocus();

  // A level: Space ticks it before its save has answered, and focus stays on it throughout.
  await userEvent.keyboard(" ");
  await expect.poll(() => bridge.requests("inf:models:slots:set").length).toBe(1);
  await expect.element(premium).toHaveAttribute("aria-checked", "true");
  await expect.element(premium).toHaveFocus();
  levelSave.release();
  await expect.element(premium).toHaveAttribute("aria-checked", "true");
  await expect.element(premium).toHaveFocus();
  expect(premium.element().matches(":focus-visible")).toBe(true);

  // Try first, reached by Tab, the same way.
  const tryFirst = panel.getByRole("switch", {
    name: m.settingsLevelsAlwaysUseLabel({ model: TERRA }),
    exact: true,
  });
  for (let stops = 0; stops < 12 && document.activeElement !== tryFirst.element(); stops++)
    await userEvent.tab();
  await expect.element(tryFirst).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.poll(() => bridge.requests("inf:settings:routing:set").length).toBe(1);
  await expect.element(tryFirst).toHaveAttribute("aria-checked", "true");
  await expect.element(tryFirst).toHaveFocus();
  pinSave.release();
  await expect.element(tryFirst).toHaveAttribute("aria-checked", "true");
  await expect.element(tryFirst).toHaveFocus();
  expect(tryFirst.element().matches(":focus-visible")).toBe(true);

  // The next Escape closes the levels alone; Settings stays open.
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
  expect(screenLabel()).toBe("Settings");
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
