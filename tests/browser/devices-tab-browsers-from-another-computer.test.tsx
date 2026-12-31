import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { BUILT_IN_OFF, invite, NAME, openedBrowsers, view } from "./browsersTab";
import { AIR, shown } from "./devicesTab";

/**
 * Settings -> Devices' browsers in a window on another computer
 * (docs/browser-door.md, "The steps to an address"), from the person's report: they read "the
 * Tailscale app on this computer" as the computer in front of them, where it
 * already ran, while the line meant the one their first mate lives on.
 */

const CONTROLS_MINI: ThisMac = {
  role: "view",
  deviceId: AIR.id,
  name: "Mac mini",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
};

const DEVICE = "infinitary-mac-mini";

/** A line as the first mate's computer says it of itself, naming that computer instead. */
const ofMini = (line: string) => line.replace(/this computer/i, "Mac mini");

test("in a window on another computer, each step to an address names the first mate's computer", async () => {
  const none = view({ browsers: [], tailscale: { state: "none" } });
  const { bridge, devices } = await openedBrowsers(none, (answers) => {
    answers.answer("inf:devices:this-mac", CONTROLS_MINI);
    answers.answer("inf:devices:own-name", { name: "Mac mini" });
  });
  bridge.answer("inf:browsers:invite", invite(false));
  const section = devices.querySelector("[data-browsers]") as HTMLElement;
  expect(section.textContent).toContain(ofMini(m.devicesBrowsersSay()));

  const text = async (step: string) =>
    (await shown(`[data-browser-panel="${step}"]`)).textContent ?? "";
  await userEvent.click(section.querySelector('[data-device-add="browser"]') as HTMLElement);
  const signIn = await text("sign-in");
  expect(signIn).toContain(ofMini(m.devicesBrowserStepSignIn()));
  expect(signIn).toContain(m.devicesBrowserPublicStart({ name: DEVICE }));
  // The link on that computer opens nothing on this one.
  expect(section.querySelector("[data-browser-here]")).toBeNull();

  const off = { ...BUILT_IN_OFF, available: false };
  bridge.push("inf:devices:tailscale", off);
  expect(await text("unavailable")).toContain(ofMini(m.devicesBrowserStepUnavailable()));
  bridge.push("inf:devices:tailscale", { ...BUILT_IN_OFF, enabled: true, state: "error" });
  expect(await text("stopped")).toContain(ofMini(m.devicesBrowserStepStopped()));
  bridge.push("inf:devices:tailscale", {
    ...BUILT_IN_OFF,
    enabled: true,
    state: "needs-login",
    error: "dial tcp: lookup controlplane.tailscale.com: no such host",
  });
  expect(await text("unreachable")).toContain(
    ofMini(m.settingsDevicesTailscaleSignInUnreachable()),
  );

  bridge.answer("inf:browsers:invite", invite(true));
  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.push("inf:browsers", { ...none, tailscale: { state: "ready", name: NAME } });
  expect(await text("address")).toContain(ofMini(m.devicesBrowserNotOpening()));
  const code = await shown("[data-browser-panel] [data-phone-code]");
  expect(code.getAttribute("aria-label")).toBe(ofMini(m.devicesBrowserCodeLabel()));
  expect(section.textContent).not.toMatch(/this computer/i);

  // The captain's pick of a switch for any device: its words, and Over the internet's, off and open.
  const at = (state: "off" | "open") => ({
    ...none,
    tailscale: { state: "ready" as const, name: NAME },
    anyDevice: { state },
    address: state === "open" ? `https://${NAME}` : `https://${NAME}:47624`,
  });
  const internet = () => devices.querySelector('[data-device-way="internet"]')?.textContent;
  bridge.push("inf:browsers", at("off"));
  const offSwitch = await shown('[data-any-device="off"]');
  expect(offSwitch.textContent).toContain(m.devicesBrowserAnyDeviceSay());
  expect(internet()).toContain(ofMini(m.settingsDevicesWaysInternetLine()));
  expect(`${internet()} ${section.textContent}`).not.toMatch(/this computer/i);
  bridge.push("inf:browsers", at("open"));
  const openSwitch = await shown('[data-any-device="open"]');
  expect(openSwitch.textContent).toContain(m.devicesBrowserAnyDeviceOpen());
  expect(internet()).toContain(`https://${NAME}`);
  expect(internet()).toContain(m.settingsDevicesWaysInternetOpen());
  expect(`${internet()} ${section.textContent}`).not.toMatch(/this computer/i);
});
