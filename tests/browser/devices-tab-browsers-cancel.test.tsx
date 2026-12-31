import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { BUILT_IN_OFF, invite, openedBrowsers, view } from "./browsersTab";
import { button, gone, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the same ask as the steps to an address
 * (docs/browser-door.md): Cancel before signing in ended leaves this computer as
 * it was found, with built-in Tailscale off and the link stopped, and focus back
 * on the button that opened the panel (docs/keyboard.md). Cancel after it leaves
 * Tailscale on, from its careful review: Tailscale starts before it runs, and
 * Cancel in between undid a sign-in the person had finished.
 */

test("Cancel turns built-in Tailscale off again until signing in ended, and puts focus back", async () => {
  const { bridge, devices } = await openedBrowsers(view({ tailscale: { state: "none" } }));
  const link = invite(false);
  bridge.answer("inf:browsers:invite", link);
  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.answer("inf:app:open-external", { ok: true });
  bridge.answer("inf:devices:tailscale:set", ({ enabled }) => ({ ...BUILT_IN_OFF, enabled }));
  const add = devices.querySelector<HTMLElement>('[data-device-add="browser"]') as HTMLElement;
  add.focus();
  await userEvent.keyboard("{Enter}");
  const panel = await shown('[data-browser-panel="sign-in"]');
  await userEvent.keyboard("{Enter}");
  const waiting = {
    ...BUILT_IN_OFF,
    enabled: true,
    state: "needs-login",
    authUrl: "https://login.tailscale.com/a/1b2c3d4e5f60",
  } as const;
  bridge.push("inf:devices:tailscale", waiting);
  await shown('[data-browser-panel="signing-in"]');

  await userEvent.click(button(panel, m.settingsDevicesCancel()));
  await gone("[data-browser-panel]");
  expect(bridge.requests("inf:devices:tailscale:set")).toEqual([
    [{ enabled: true }],
    [{ enabled: false }],
  ]);
  expect(bridge.requests("inf:browsers:stop")).toEqual([[link.handle]]);
  await expect.poll(() => document.activeElement).toBe(add);

  bridge.push("inf:devices:tailscale", BUILT_IN_OFF);
  await userEvent.keyboard("{Enter}");
  const again = await shown('[data-browser-panel="sign-in"]');
  await userEvent.keyboard("{Enter}");
  bridge.push("inf:devices:tailscale", waiting);
  await shown('[data-browser-panel="signing-in"]');
  bridge.push("inf:devices:tailscale", { ...waiting, state: "starting" });
  await gone('[data-browser-panel="signing-in"]');
  await userEvent.click(button(again, m.settingsDevicesCancel()));
  await gone("[data-browser-panel]");
  expect(bridge.requests("inf:devices:tailscale:set")).toEqual([
    [{ enabled: true }],
    [{ enabled: false }],
    [{ enabled: true }],
  ]);
  expect(unansweredOf(bridge)).toEqual([]);
});
