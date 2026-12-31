import type { AppCostLimitView, CostLimit } from "@shared/costLimit";
import * as m from "@shared/i18n/messages.generated";
import { LOST_ANSWER } from "@shared/lostAnswer";
import type { ModelSlotsView, Slot } from "@shared/modelSlots";
import { PRIVATE_SITES_WORDS } from "@shared/privateSites";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CostLimitRow } from "../../src/renderer/src/settings/CostLimitRow";
import { COST_LIMIT_WORDS } from "../../src/renderer/src/settings/costLimitWords";
import { PrivateSitesSection } from "../../src/renderer/src/settings/PrivateSitesSection";
import { ProjectCostLimit } from "../../src/renderer/src/settings/ProjectCostLimit";
import { PROJECT_COST_WORDS } from "../../src/renderer/src/settings/projectCostWords";
import { WebsiteSignInsSection } from "../../src/renderer/src/settings/WebsiteSignInsSection";
import { fakeBridge } from "./bridge";
import { refusedAs } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// The approved plan for instant presses in Settings: "a refusal puts the control back with the home's
// words beside it", and a press lost in a drop goes back "with words". So one control's accepted press
// never takes another's words away, and an amount that was refused stays typed to be tried again.

const REFUSAL = "The saved settings are locked. Try again.";
const SONNET = "claude-sonnet-5-6";
const KEY = `claude-code/${SONNET}`;

function mounted(node: React.ReactNode) {
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  root.render(node);
  return {
    mount,
    close: () => {
      root.unmount();
      mount.remove();
    },
  };
}

test("a refused cost limit stays typed, and saves when Enter is pressed again", async () => {
  let view: AppCostLimitView = {
    limit: { usd: 50 },
    recent: { asked: 0, tasks: 3, days: 30 },
  };
  let refuse = true;
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:cost-limit:get", () => view);
  bridge.answer("inf:settings:cost-limit:set", (limit) => {
    if (refuse) throw refusedAs("inf:settings:cost-limit:set", REFUSAL);
    view = { ...view, limit };
    return view;
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const { mount, close } = mounted(<CostLimitRow />);
  try {
    const amount = page.getByRole("spinbutton", { name: COST_LIMIT_WORDS.amountLabel });
    await expect.element(amount).toHaveValue(50);
    await userEvent.fill(amount, "8");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => mount.querySelector('[role="alert"]')?.textContent).toContain(REFUSAL);
    await expect.element(amount).toHaveValue(8);

    refuse = false;
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => mount.querySelector('[role="alert"]')).toBeNull();
    await expect.element(amount).toHaveValue(8);
    expect(view.limit).toEqual({ usd: 8 });
  } finally {
    close();
  }
});

test("a project's refused cost limit stays typed", async () => {
  const asked: (CostLimit | null)[] = [];
  const { close } = mounted(
    <ProjectCostLimit
      id="project-1"
      limit={{ usd: 25 }}
      onChange={async (limit) => {
        asked.push(limit);
        return false;
      }}
    />,
  );
  try {
    const amount = page.getByRole("spinbutton", { name: PROJECT_COST_WORDS.amount });
    await expect.element(amount).toHaveValue(25);
    await userEvent.fill(amount, "40");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => asked).toEqual([{ usd: 40 }]);
    await expect.element(amount).toHaveValue(40);
  } finally {
    close();
  }
});

test("a private site's refused removal says why while the add form is open", async () => {
  const site = "wiki.corp.example";
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:browser:private-sites", { available: true, sites: [site] });
  bridge.answer("inf:browser:private-sites:remove", { ok: false, text: REFUSAL });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const { mount, close } = mounted(<PrivateSitesSection />);
  try {
    await userEvent.click(page.getByRole("button", { name: PRIVATE_SITES_WORDS.openLabel }));
    const field = page.getByRole("textbox", { name: PRIVATE_SITES_WORDS.field });
    await userEvent.fill(field, "git.corp.example");
    await userEvent.click(
      page.getByRole("button", { name: `${PRIVATE_SITES_WORDS.remove} ${site}` }),
    );
    await expect.element(page.getByText(REFUSAL, { exact: true })).toBeVisible();
    await expect.poll(() => mount.querySelector(`[data-private-site="${site}"]`)).not.toBeNull();
    // The words are the list's: the form keeps what was typed, and its own hint.
    await expect.element(field).toHaveValue("git.corp.example");
    await expect.element(field).not.toHaveAttribute("aria-invalid", "true");
    await expect.element(page.getByText(PRIVATE_SITES_WORDS.hint, { exact: true })).toBeVisible();
  } finally {
    close();
  }
});

test("a website sign-in whose removal is refused stays, with the refusal's own words", async () => {
  const site = "example.com";
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:browser:sign-ins", { available: true, signIns: [{ site, savedAt: 1 }] });
  bridge.answer("inf:browser:sign-ins:remove", () => {
    throw refusedAs("inf:browser:sign-ins:remove", REFUSAL);
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const { mount, close } = mounted(<WebsiteSignInsSection />);
  const row = () => mount.querySelector(`[data-website-sign-in="${site}"]`);
  try {
    await expect.poll(row).not.toBeNull();
    await userEvent.click(row()?.querySelector("summary") as HTMLElement);
    await userEvent.click(row()?.querySelector("button") as HTMLElement);
    await expect.poll(() => row()?.querySelector('[role="alert"]')?.textContent).toBe(REFUSAL);
  } finally {
    close();
  }
});

/** Drags the model's pill from one level's lane to another's, as a pointer does. */
function drag(from: Slot, to: Slot): void {
  const lane = (slot: Slot) => document.querySelector(`[data-drop-level="${slot}"]`) as Element;
  const middle = (element: Element) => {
    const box = element.getBoundingClientRect();
    return { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  };
  const pill = lane(from).querySelector(`[data-model-row="${KEY}"] button`) as Element;
  const start = middle(pill);
  const end = middle(lane(to));
  const at = { bubbles: true, button: 0 };
  pill.dispatchEvent(new PointerEvent("pointerdown", { ...at, ...start }));
  window.dispatchEvent(new PointerEvent("pointermove", { ...at, ...end }));
  window.dispatchEvent(new PointerEvent("pointerup", { ...at, ...end }));
}

test("a model's levels keep why one was not made while another is, and a move lost in a drop says so", async () => {
  let slots: ModelSlotsView = {
    usingDefaults: false,
    byName: [],
    models: [
      {
        provider: "claude-code",
        providerLabel: "Claude",
        id: SONNET,
        label: SONNET,
        slots: ["low"],
      },
    ],
  };
  let next: "refused" | "lost" | null = "refused";
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:models:slots", () => slots);
  bridge.answer("inf:models:slots:set", (key, slot, on) => {
    const outcome = next;
    next = null;
    if (outcome === "refused") throw refusedAs("inf:models:slots:set", REFUSAL);
    if (outcome === "lost")
      throw new Error(
        `Error invoking remote method 'inf:models:slots:set': ${LOST_ANSWER}: The connection went.`,
      );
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
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Intelligence", exact: true }));
  const head = page.getByRole("button", { name: /^Models/ });
  await expect.element(head).toBeVisible();
  if (head.element().getAttribute("aria-expanded") !== "true") await userEvent.click(head);
  const words = () => document.querySelector('[data-settings-error="model-slots"]')?.textContent;
  const lanes = () =>
    [...document.querySelectorAll(`[data-drop-level] [data-model-row="${KEY}"]`)].map((pill) =>
      pill.closest("[data-drop-level]")?.getAttribute("data-drop-level"),
    );
  await expect.poll(lanes).toEqual(["low"]);

  // Joining one level is refused; joining another is then made, and the first still says why.
  await userEvent.click(page.getByRole("button", { name: SONNET, exact: true }));
  const panel = page.getByRole("complementary", {
    name: m.settingsLevelsPanelLabel({ model: SONNET }),
  });
  const level = (at: number) => panel.getByRole("checkbox").nth(at);
  await userEvent.click(level(0));
  await expect.poll(words).toContain(REFUSAL);
  await expect.element(level(0)).toHaveAttribute("aria-checked", "false");
  await userEvent.click(level(1));
  await expect.poll(() => slots.models[0]?.slots.length).toBe(2);
  await expect.poll(() => document.querySelector("[data-models-saving]")?.textContent).toBe("");
  expect(words()).toContain(REFUSAL);

  // The same level made at last takes its own words away.
  await userEvent.click(level(0));
  await expect.poll(words).toBeUndefined();
  await userEvent.click(level(0));
  await userEvent.click(level(1));
  await expect.poll(() => slots.models[0]?.slots).toEqual(["low"]);

  // A move whose join was lost: nothing is made, and the board says so.
  await userEvent.keyboard("{Escape}");
  next = "lost";
  const sent = bridge.requests("inf:models:slots:set").length;
  drag("low", "premium");
  await expect.poll(words).toBe(m.phoneJoinUnconfirmed());
  await expect.poll(lanes).toEqual(["low"]);
  // The leave means nothing without the join, so it was never sent.
  expect(bridge.requests("inf:models:slots:set")).toHaveLength(sent + 1);
});
