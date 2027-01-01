import type { BrowserInvite } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { expect, onTestFinished, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { invite, linkShown, NAME, openedBrowsers, view } from "./browsersTab";
import { shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the careful review of the steps to an address
 * (docs/browser-door.md): a window on another computer has a clock of its own.
 * Where it ran ten minutes ahead of the first mate's computer, each link read as
 * run out as it came, so the panel made and stopped links without end.
 */

const AHEAD = 11 * 60_000;

test("a window whose clock runs ahead keeps the link it was given for its ten minutes", async () => {
  const { bridge, devices } = await openedBrowsers(view({ tailscale: { state: "none" } }));
  // The window's clock moves only when the test says.
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: Date.now() });
  onTestFinished(() => void vi.useRealTimers());
  const made: string[] = [];
  const linkFrom = (withTailscale: boolean) => (): BrowserInvite => {
    const link = invite(withTailscale);
    made.push(`${made.length}${link.handle.slice(1)}`);
    return { ...link, handle: made.at(-1) ?? "", expiresAt: link.expiresAt - AHEAD };
  };
  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.answer("inf:browsers:invite", linkFrom(false));
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  await shown('[data-browser-panel="sign-in"]');

  bridge.answer("inf:browsers:invite", linkFrom(true));
  bridge.push("inf:browsers", view({ tailscale: { state: "ready", name: NAME } }));
  await shown('[data-browser-panel="address"]');
  expect(linkShown().clock).toBe(m.settingsDevicesWorksOnce({ left: "10:00" }));
  expect(made).toHaveLength(2);

  // Run out on this window's clock, the address ends as any other does.
  vi.setSystemTime(Date.now() + 10 * 60_000);
  vi.advanceTimersByTime(1_000);
  await shown('[data-panel-state="expired"]');
  expect(made).toHaveLength(2);
  expect(unansweredOf(bridge)).toEqual([]);
});
