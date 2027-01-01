import type { BrowserInvite, BrowsersView } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { CODE, invite, linkShown, NAME, openedBrowsers, view } from "./browsersTab";
import { button, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the captain's pick of a private address with a
 * switch for any device (docs/browser-door.md, "Any device"): beside the
 * address a switch, off at first, says that strangers can reach the page and
 * that only a one-use code gets a browser in. Once it is on, Over the internet
 * says so and names the address, the link moves to the address any device can
 * open, and the switch stays where it can be turned off with the panel closed.
 */

const AT_APP = `https://${NAME}:47624`;
const TO_ANYONE = `https://${NAME}`;

test("the switch beside the address opens it to any device, says strangers can reach it, and closes it again", async () => {
  const at = (state: "off" | "opening" | "open"): BrowsersView =>
    view({
      tailscale: { state: "ready", name: NAME },
      anyDevice: { state },
      address: state === "open" ? TO_ANYONE : AT_APP,
    });
  const { bridge, devices } = await openedBrowsers(at("off"));
  let origin = AT_APP;
  bridge.answer(
    "inf:browsers:invite",
    (): BrowserInvite => ({ ...invite(true), tailscale: `${origin}/pair#${CODE}` }),
  );
  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.answer("inf:browsers:any-device", ({ on }: { on: boolean }) => at(on ? "opening" : "off"));
  const internet = () => devices.querySelector('[data-device-way="internet"]');
  expect(document.querySelector("[data-any-device]")).toBeNull();
  expect(internet()?.getAttribute("data-on")).toBe("no");
  expect(internet()?.textContent).toContain(m.settingsDevicesWaysInternetLine());

  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  const panel = await shown('[data-browser-panel="address"]');
  const anyDevice = () => panel.querySelector<HTMLElement>("[data-any-device]");
  const control = () => panel.querySelector<HTMLElement>('[role="switch"]') as HTMLElement;
  expect(control().getAttribute("aria-checked")).toBe("false");
  expect(control().getAttribute("aria-label")).toBe(m.devicesBrowserAnyDevice());
  expect(anyDevice()?.textContent).toContain(m.devicesBrowserAnyDeviceSay());
  expect(panel.querySelector("[data-browser-not-opening]")).not.toBeNull();

  control().focus();
  await userEvent.keyboard(" ");
  await expect.poll(() => anyDevice()?.dataset.anyDevice).toBe("opening");
  expect(bridge.requests("inf:browsers:any-device")).toEqual([[{ on: true, name: NAME }]]);
  // Only asked for: nothing is open yet, and the row must not say it is.
  expect(internet()?.getAttribute("data-on")).toBe("no");
  expect(document.activeElement).toBe(control());

  origin = TO_ANYONE;
  bridge.push("inf:browsers", at("open"));
  await expect.poll(() => linkShown().links).toEqual([`${TO_ANYONE}/pair#${CODE}`]);
  expect(anyDevice()?.dataset.anyDevice).toBe("open");
  expect(anyDevice()?.textContent).toContain(m.devicesBrowserAnyDeviceOpen());
  // Any device needs no Tailscale app, so the line that asks for one is gone.
  expect(panel.querySelector("[data-browser-not-opening]")).toBeNull();
  expect(internet()?.getAttribute("data-on")).toBe("yes");
  expect(internet()?.textContent).toContain(TO_ANYONE);
  expect(internet()?.textContent).toContain(m.settingsDevicesWaysInternetOpen());
  expect(bridge.requests("inf:browsers:invite")).toHaveLength(2);

  await userEvent.click(button(panel, m.settingsDevicesStopIt()));
  await expect.poll(() => document.querySelector("[data-browser-panel]")).toBeNull();
  const kept = await shown('[data-browsers-list] [data-any-device="open"] [role="switch"]');
  expect(document.querySelectorAll("[data-any-device]")).toHaveLength(1);
  origin = AT_APP;
  kept.focus();
  await userEvent.keyboard(" ");
  await expect.poll(() => document.querySelector("[data-any-device]")).toBeNull();
  expect(bridge.requests("inf:browsers:any-device")).toEqual([
    [{ on: true, name: NAME }],
    [{ on: false, name: NAME }],
  ]);
  expect(internet()?.getAttribute("data-on")).toBe("no");
  expect(internet()?.textContent).toContain(m.settingsDevicesWaysInternetLine());
  await expect.poll(() => document.activeElement?.getAttribute("data-device-add")).toBe("browser");
  expect(unansweredOf(bridge)).toEqual([]);
});
