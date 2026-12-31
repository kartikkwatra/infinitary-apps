import type { BrowserInvite, BrowsersView } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import {
  BUILT_IN_OFF,
  CODE,
  invite,
  linkShown,
  NOT_STARTED,
  openedBrowsers,
  view,
} from "./browsersTab";
import { button, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the careful review of the steps to an address
 * (docs/browser-door.md, "At the built-in Tailscale device"): built-in
 * Tailscale's address takes no port on this computer, so another program at the
 * door's port keeps a browser on this computer out and never an address. The
 * panel said only to quit that program.
 */

const ADDRESS = "infinitary-studio.tail4f2a9c.ts.net";
const SIGN_IN = "https://login.tailscale.com/a/1b2c3d4e5f60";
const LINK = `https://${ADDRESS}/pair#${CODE}`;

test("with another program at the door's port, signing in to Tailscale still leads to an address", async () => {
  const { bridge, devices } = await openedBrowsers(
    view({ browsers: [], tailscale: { state: "none" } }),
    (answers) => answers.answer("inf:devices:own-name", { name: "studio.local", chosen: "Studio" }),
  );
  const made: string[] = [];
  const next = (link: Partial<BrowserInvite>): BrowserInvite => {
    const { handle, expiresAt } = invite(false);
    made.push(`${made.length}${handle.slice(1)}`);
    return { handle: made.at(-1) ?? "", expiresAt, ...link };
  };
  const says = (tailscale: BrowsersView["tailscale"]) =>
    bridge.push("inf:browsers", view({ browsers: [], tailscale }));
  bridge.answer("inf:browsers:invite", () => next({}));
  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.answer("inf:app:open-external", { ok: true });
  bridge.answer("inf:devices:tailscale:set", ({ enabled }) => ({ ...BUILT_IN_OFF, enabled }));
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);

  const panel = await shown('[data-browser-panel="sign-in"]');
  expect(linkShown()).toEqual({ step: "sign-in", ...NOT_STARTED });
  // Only the browser on this computer waits for that program to quit, and its Try again asks.
  const here = await shown("[data-browser-here]");
  expect(here.textContent).toContain(m.devicesBrowserHereHeld());
  await userEvent.click(button(here, m.devicesBrowserTryAgain()));
  await expect.poll(() => made).toHaveLength(2);
  await shown('[data-browser-panel="sign-in"]');

  await userEvent.click(button(panel, m.settingsDevicesTailscaleSignIn()));
  const on = { ...BUILT_IN_OFF, enabled: true };
  bridge.push("inf:devices:tailscale", { ...on, state: "needs-login", authUrl: SIGN_IN });
  await shown('[data-browser-panel="signing-in"]');
  bridge.answer("inf:browsers:tailscale-certificate", () =>
    view({ browsers: [], tailscale: { state: "ready", name: ADDRESS } }),
  );
  // As HomeBrowserDoor answers with no link open: the name is ready, and the new link has the
  // device's port opened first, while the home says the address is still being made.
  bridge.answer("inf:browsers:invite", async () => {
    const link = next({ tailscale: LINK });
    says({ state: "fetching", name: ADDRESS });
    await shown('[data-browser-panel="making"]');
    await new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn, 0)));
    says({ state: "ready", name: ADDRESS });
    return link;
  });
  bridge.push("inf:devices:tailscale", { ...on, state: "running", dnsName: ADDRESS });
  says({ state: "ask", name: ADDRESS });

  await shown('[data-browser-panel="address"]');
  expect(linkShown().links).toEqual([LINK]);
  expect(made).toHaveLength(3);
  await expect
    .poll(() => bridge.requests("inf:browsers:stop").map(([handle]) => handle))
    .toEqual(made.slice(0, 2));
  expect(unansweredOf(bridge)).toEqual([]);
});
