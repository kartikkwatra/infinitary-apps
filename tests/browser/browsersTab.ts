import type { BrowserInvite, BrowsersView } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import type { TailscaleStatus } from "@shared/tailscale";
import { type FakeBridge, fakeBridge } from "./bridge";
import { openDevices, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Settings -> Devices' browsers, from the approved plan for opening the first
 * mate in a browser (docs/browser-door.md). Each file under tests/browser opens
 * one window, so each of its stories has its own file over these answers.
 */

export const NAME = "studio-mac.tail4f2a9c.ts.net";
export const CODE = "q3v8Jm0xV2kT9eYbW4nR7aLp1sDf6gHc5zXu0iOyEw8";

export const CHROME = {
  id: "browser-4b7d1e2a-9c3f-4e6a-8d21-5f0c7b9a3e14",
  name: "Chrome on a Mac",
  pairedAt: Date.parse("2026-12-20T15:04:00Z"),
  connected: true,
};

/** Built-in Tailscale as an install that never turned it on answers. */
export const BUILT_IN_OFF: TailscaleStatus = {
  enabled: false,
  state: "off",
  available: true,
  ips: [],
};

export function view(overrides: Partial<BrowsersView> = {}): BrowsersView {
  return {
    browsers: [CHROME],
    tailscale: { state: "ask", name: NAME },
    allowed: true,
    ...overrides,
  };
}

export function invite(withTailscale: boolean): BrowserInvite {
  return {
    handle: "6f1f5c1e-2b8a-4d3e-9a7c-0e4b2d1f8a63",
    expiresAt: Date.now() + 10 * 60_000,
    here: `http://localhost:47624/pair#${CODE}`,
    ...(withTailscale ? { tailscale: `https://${NAME}:47624/pair#${CODE}` } : {}),
  };
}

/** Opens the window on `first`; `answers` sets what else it asks as it opens. */
export async function openedBrowsers(
  first: BrowsersView,
  answers: (bridge: FakeBridge) => void = () => {},
) {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:browsers:list", first);
  bridge.answer("inf:devices:tailscale:get", BUILT_IN_OFF);
  answers(bridge);
  await openSize();
  await openWindow(bridge);
  const devices = await openDevices();
  await shown("[data-browsers]");
  return { bridge, devices };
}

/**
 * What the open panel shows of a one-use link: the address with its code, and
 * the clock and Stop it that go with one. The link on this computer is offered
 * and never written out, so it counts here only where the panel shows it.
 */
export function linkShown() {
  const panel = document.querySelector("[data-browser-panel]");
  return {
    step: panel?.getAttribute("data-browser-panel") ?? null,
    links: [...(panel?.querySelectorAll("[data-browser-link]") ?? [])].map(
      (each) => each.textContent,
    ),
    code: panel?.querySelector("[data-phone-code]") != null,
    clock: panel?.querySelector(".fm-devices-count")?.textContent ?? null,
    stops: [...(panel?.querySelectorAll("button") ?? [])].some(
      (each) => each.innerText.trim() === m.settingsDevicesStopIt(),
    ),
    localhost: panel?.textContent?.includes("localhost") ?? false,
  };
}

/** A panel still on its way to an address: no link, no code, no clock and nothing to stop. */
export const NOT_STARTED = {
  links: [],
  code: false,
  clock: null,
  stops: false,
  localhost: false,
};
