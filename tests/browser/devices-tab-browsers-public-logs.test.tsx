import * as m from "@shared/i18n/messages.generated";
import { expect, onTestFinished, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { invite, linkShown, NAME, NOT_STARTED, openedBrowsers, view } from "./browsersTab";
import { button, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the approved plan for opening the first mate in a
 * browser (docs/browser-door.md): before the first Tailscale certificate,
 * Control from a web browser says that anyone can find the computer's name in
 * public lists, which its certificate puts it in, beside the press that asks for one.
 * The link at the Tailscale name that replaces the first counts down from its
 * own ten minutes: a defect showed it counting from the first link's clock.
 */

test("Control from a web browser says anyone can find the name before the press that makes its address", async () => {
  const { bridge, devices } = await openedBrowsers(view());
  // The panel's clock moves only when the test says, as in a window whose timers the system holds back.
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: Date.now() });
  onTestFinished(() => void vi.useRealTimers());
  bridge.answer("inf:browsers:invite", invite(false));
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  const panel = await shown('[data-browser-panel="agree"]');
  expect(panel.textContent).toContain(m.devicesBrowserStepAgree({ name: NAME }));
  const notice = await shown("[data-browser-public-name]");
  expect(notice.textContent).toBe(m.devicesBrowserPublicName());
  expect(linkShown()).toEqual({ step: "agree", ...NOT_STARTED });
  expect(bridge.requests("inf:browsers:tailscale-certificate")).toEqual([]);

  bridge.answer(
    "inf:browsers:tailscale-certificate",
    view({ tailscale: { state: "ready", name: NAME } }),
  );
  bridge.answer("inf:browsers:stop", { ok: true });
  // The certificate comes five minutes after the first link was made.
  vi.setSystemTime(Date.now() + 5 * 60_000);
  bridge.answer("inf:browsers:invite", invite(true));
  await userEvent.click(button(panel, m.devicesBrowserGetAddress()));
  bridge.push("inf:browsers", view({ tailscale: { state: "ready", name: NAME } }));
  // With the certificate kept, the link at the computer's Tailscale name replaces the one without it.
  await expect.poll(() => linkShown().links).toEqual([invite(true).tailscale]);
  expect(document.querySelector("[data-browser-public-name]")).toBeNull();
  expect(linkShown().clock).toBe(m.settingsDevicesWorksOnce({ left: "10:00" }));
  expect(unansweredOf(bridge)).toEqual([]);
});
