import type { BrowserInvite } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import {
  BUILT_IN_OFF,
  invite,
  linkShown,
  NAME,
  NOT_STARTED,
  openedBrowsers,
  view,
} from "./browsersTab";
import { shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the browser door's review (stopped-link-countdown):
 * when another program holds the door's port and Tailscale serves no link, the
 * home stops the pairing as it makes it, so the panel offers no countdown and
 * nothing to stop. Without a built-in Tailscale only the Tailscale app could give
 * an address, and that one needs the port; once the program quits, Try again goes
 * on. A port held at the Tailscale address alone leaves a link open for this
 * computer, and each new one stops the one before it. The keyboard goes on from
 * Try again to the next step's press, and stays on Try again while the port is
 * still held (docs/keyboard.md, "Lists and Settings").
 */

test("with no link served and no built-in Tailscale, Control from a web browser says another program is in the way and counts nothing down", async () => {
  const { bridge, devices } = await openedBrowsers(
    view({ tailscale: { state: "none" } }),
    (answers) => answers.answer("inf:devices:tailscale:get", { ...BUILT_IN_OFF, available: false }),
  );
  const { handle, expiresAt } = invite(false);
  bridge.answer("inf:browsers:invite", { handle, expiresAt });
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  const panel = await shown("[data-browser-panel]");
  expect(panel.querySelector("[data-browser-port-held]")?.textContent).toBe(
    m.devicesBrowserPortHeld(),
  );
  expect(linkShown()).toEqual({ step: "held", ...NOT_STARTED });

  const made: string[] = [];
  bridge.answer("inf:browsers:invite", (): BrowserInvite => {
    made.push(`${made.length}${handle.slice(1)}`);
    return { ...invite(false), handle: made.at(-1) ?? "" };
  });
  bridge.answer("inf:browsers:stop", { ok: true });
  const pressed = () => document.activeElement?.textContent;
  await expect.poll(pressed).toBe(m.devicesBrowserTryAgain());
  await userEvent.keyboard("{Enter}");
  await shown('[data-browser-panel="unavailable"]');
  await expect.poll(pressed).toBe(m.devicesBrowserGetTailscale());

  bridge.push("inf:browsers", view({ tailscale: { state: "ready", name: NAME } }));
  await shown('[data-browser-panel="held"]');
  expect(linkShown()).toEqual({ step: "held", ...NOT_STARTED });
  expect(made).toHaveLength(2);
  await expect.poll(pressed).toBe(m.devicesBrowserTryAgain());
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => made).toHaveLength(3);
  await shown('[data-browser-panel="held"]');
  await expect.poll(pressed).toBe(m.devicesBrowserTryAgain());
  const stopped = () => bridge.requests("inf:browsers:stop").map(([each]) => each);
  await expect.poll(stopped).toEqual([handle, ...made.slice(0, -1)]);
  expect(unansweredOf(bridge)).toEqual([]);
});
