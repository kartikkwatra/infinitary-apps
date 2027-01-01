import type { BrowsersView } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import type { TailscaleStatus } from "@shared/tailscale";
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
 * Settings -> Devices, from the person's ask to be just given an address, with
 * a code for a phone: Control from a web browser leads from no Tailscale to
 * that address in two presses, sign in and allow, each opening Tailscale's own
 * page, and goes on by itself in between (docs/browser-door.md, "The steps to
 * an address").
 */

const DEVICE = "infinitary-studio";
const ADDRESS = `${DEVICE}.tail4f2a9c.ts.net`;
const SIGN_IN = "https://login.tailscale.com/a/1b2c3d4e5f60";
const SIGN_IN_AGAIN = "https://login.tailscale.com/a/7f8e9d0c1b2a";
const ALLOW = "https://login.tailscale.com/f/serve?node=nQ8vJ2kL4mCNTRL";
const LINK = `https://${ADDRESS}/pair#${CODE}`;

const device = (status: Partial<TailscaleStatus>): TailscaleStatus => ({
  ...BUILT_IN_OFF,
  enabled: true,
  ...status,
});
const running = device({ state: "running", dnsName: ADDRESS, account: "sam@example.com" });

const none = (tailscale: BrowsersView["tailscale"]) => view({ browsers: [], tailscale });

test("two presses lead from no Tailscale to the address with its code, and nothing counts down before it", async () => {
  const { bridge, devices } = await openedBrowsers(none({ state: "none" }), (answers) => {
    answers.answer("inf:devices:own-name", { name: "studio.local", chosen: "Studio" });
  });
  bridge.answer("inf:browsers:invite", invite(false));
  bridge.answer("inf:app:open-external", { ok: true });
  bridge.answer("inf:devices:tailscale:set", device({ state: "starting" }));
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);

  // The name goes into public lists later with no press of its own, so this press stands beside it.
  const panel = await shown('[data-browser-panel="sign-in"]');
  expect(panel.querySelector("[data-browser-public-name]")?.textContent).toBe(
    m.devicesBrowserPublicStart({ name: DEVICE }),
  );
  await userEvent.click(button(panel, m.settingsDevicesTailscaleSignIn()));
  expect(bridge.requests("inf:devices:tailscale:set")).toEqual([[{ enabled: true }]]);

  // No page is on its way until Tailscale asks for a sign-in: one that kept its key opens none.
  bridge.push("inf:devices:tailscale", device({ state: "starting" }));
  await shown('[data-browser-panel="starting"]');
  expect(linkShown()).toEqual({ step: "starting", ...NOT_STARTED });
  bridge.push("inf:devices:tailscale", device({ state: "needs-login" }));
  await shown('[data-browser-panel="opening"]');
  expect(linkShown()).toEqual({ step: "opening", ...NOT_STARTED });
  bridge.push("inf:devices:tailscale", device({ state: "needs-login", authUrl: SIGN_IN }));
  await shown('[data-browser-panel="signing-in"]');
  expect(linkShown()).toEqual({ step: "signing-in", ...NOT_STARTED });
  expect(bridge.requests("inf:app:open-external")).toEqual([[SIGN_IN]]);

  // Tailscale stopped by itself, its page is of no more use: Try again brings the next one.
  bridge.push("inf:devices:tailscale", device({ state: "error" }));
  await shown('[data-browser-panel="stopped"]');
  await userEvent.click(button(panel, m.devicesBrowserTryAgain()));
  bridge.push("inf:devices:tailscale", device({ state: "starting" }));
  await shown('[data-browser-panel="starting"]');
  bridge.push("inf:devices:tailscale", device({ state: "needs-login", authUrl: SIGN_IN_AGAIN }));
  await shown('[data-browser-panel="signing-in"]');
  const opened = () => bridge.requests("inf:app:open-external").map(([page]) => page);
  expect(opened()).toEqual([SIGN_IN, SIGN_IN_AGAIN]);

  // Signed in, Tailscale starts before it runs: the page it opened is done with.
  bridge.push("inf:devices:tailscale", device({ state: "starting", authUrl: SIGN_IN_AGAIN }));
  await shown('[data-browser-panel="making"]');
  expect(linkShown()).toEqual({ step: "making", ...NOT_STARTED });

  bridge.push("inf:devices:tailscale", running);
  bridge.push("inf:browsers", none({ state: "no-certificates" }));
  await shown('[data-browser-panel="allow"]');
  expect(linkShown()).toEqual({ step: "allow", ...NOT_STARTED });
  bridge.answer("inf:browsers:tailscale-permission", { page: ALLOW });
  await userEvent.click(button(panel, m.devicesBrowserOpenTailscale()));
  await expect.poll(opened).toEqual([SIGN_IN, SIGN_IN_AGAIN, ALLOW]);

  bridge.answer("inf:browsers:tailscale-certificate", none({ state: "fetching", name: ADDRESS }));
  bridge.push("inf:browsers", none({ state: "ask", name: ADDRESS }));
  await expect.poll(() => bridge.requests("inf:browsers:tailscale-certificate")).toEqual([[]]);
  await shown('[data-browser-panel="making"]');
  expect(linkShown()).toEqual({ step: "making", ...NOT_STARTED });

  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.answer("inf:browsers:invite", { ...invite(true), tailscale: LINK });
  bridge.push("inf:browsers", none({ state: "ready", name: ADDRESS }));
  await shown('[data-browser-panel="address"]');
  expect(linkShown()).toEqual({
    step: "address",
    links: [LINK],
    code: true,
    clock: m.settingsDevicesWorksOnce({ left: "10:00" }),
    stops: true,
    localhost: false,
  });
  expect(panel.querySelector("[data-browser-not-opening]")?.textContent).toBe(
    m.devicesBrowserNotOpeningAs({ account: "sam@example.com" }),
  );
  expect(document.activeElement).toBe(button(panel, m.devicesBrowserCopy()));
  expect(unansweredOf(bridge)).toEqual([]);
});
