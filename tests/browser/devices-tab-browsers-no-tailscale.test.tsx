import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { invite, linkShown, NOT_STARTED, openedBrowsers, view } from "./browsersTab";
import { button, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the person's report of this very state: the panel
 * named no address and nothing to do, and counted ten minutes down beside Stop
 * it. With no Tailscale here yet, Control from a web browser gives one thing to
 * do, and offers a browser on this computer, which needs none
 * (docs/browser-door.md, "The steps to an address").
 */

test("with no Tailscale here, Control from a web browser says the one thing to do and counts nothing down", async () => {
  const { bridge, devices } = await openedBrowsers(view({ tailscale: { state: "none" } }));
  bridge.answer("inf:browsers:invite", invite(false));
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  const panel = await shown("[data-browser-panel]");
  expect(linkShown()).toEqual({ step: "sign-in", ...NOT_STARTED });
  expect(panel.textContent).toContain(m.devicesBrowserStepSignIn());
  expect(document.activeElement).toBe(button(panel, m.settingsDevicesTailscaleSignIn()));

  bridge.answer("inf:app:open-external", { ok: true });
  const here = await shown("[data-browser-here]");
  await userEvent.click(button(here, m.devicesBrowserOpen()));
  expect(bridge.requests("inf:app:open-external")).toEqual([[invite(false).here]]);
  expect(unansweredOf(bridge)).toEqual([]);
});
