import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { chooseAtWelcome, shown } from "./devicesTab";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * First launch fits the window (INF-17677): the message box, which nobody can
 * type in yet, waits until a subscription is connected, so at the window's
 * opening size every line of the welcome shows with nothing to scroll, and the
 * box comes back once a subscription can answer. The welcome stands clear of
 * the collapsed side panels at the window's foot, which still open by a press
 * (docs/first-launch.md).
 */

const messageBox = () => document.querySelector<HTMLElement>("[data-prompt-dock] textarea");
const seen = (part: HTMLElement | null) => part?.checkVisibility({ visibilityProperty: true });

test("the welcome fits the opening window without the message box, which returns with the subscription", async () => {
  const home = freshHome();
  const bridge = fakeBridge(home);
  await openSize();
  await openWindow(bridge);
  const gate = await shown('[data-first-run-gate="open"]');
  const overflow = () => gate.scrollHeight - gate.clientHeight;

  // Section: the three choices and the line under them show whole.
  const later = await shown("[data-gate-later]");
  expect(overflow()).toBeLessThanOrEqual(0);
  expect(later.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    gate.getBoundingClientRect().bottom,
  );
  expect(seen(messageBox())).toBe(false);

  // Section: every collapsed panel's header drawn at the foot takes its own press.
  const chevrons = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[data-side-panel][data-side-panel-collapsed] [data-side-panel-chevron]",
      ),
    ].filter(seen);
  await expect.poll(() => chevrons().length).toBeGreaterThan(0);
  const covered = () =>
    chevrons()
      .filter((chevron) => {
        const box = chevron.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !chevron.contains(top);
      })
      .map((chevron) => chevron.getAttribute("aria-label"));
  await expect.poll(covered).toEqual([]);

  // Section: One already running and This computer show whole too, and This computer says what to do.
  await chooseAtWelcome("running");
  await shown("[data-join-chip]");
  expect(overflow()).toBeLessThanOrEqual(0);
  expect(seen(messageBox())).toBe(false);
  (await shown('[data-gate-back="running"]')).click();
  await chooseAtWelcome("here");
  await shown("[data-connect-provider]");
  expect(gate.querySelector("[data-mac-choice]")?.textContent).toBe(m.shellGateTitle());
  expect(overflow()).toBeLessThanOrEqual(0);

  // Section: a subscription that can answer closes the gate, and the box opens.
  const ready = subscribed(home)["inf:app:first-run"];
  if (!ready) throw new Error("The subscribed home answers no first run");
  bridge.answer("inf:app:first-run", ready);
  bridge.push("inf:models:changed", { ok: true });
  await expect.poll(() => seen(messageBox())).toBe(true);
  expect(messageBox()).toHaveProperty("disabled", false);
});
