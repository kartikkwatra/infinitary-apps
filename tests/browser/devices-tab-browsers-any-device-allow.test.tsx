import type { BrowsersView } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { invite, NAME, openedBrowsers, view } from "./browsersTab";
import { button, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, the switch that lets any device open the web address
 * (docs/browser-door.md, "Any device"), from the captain's pick of one: where
 * their Tailscale network does not let any device in yet, the switch says so
 * and opens the one page of Tailscale's that allows it, and a refusal it
 * cannot act on says Infinitary keeps trying. An address from a first mate's
 * computer on an older version shows no switch.
 */

const ALLOW = "https://login.tailscale.com/f/funnel?node=nQ8vJ2kL4mCNTRL";

test("a Tailscale network that lets no other device in yet leads to the page that allows it", async () => {
  const ready = { tailscale: { state: "ready", name: NAME } } as const;
  const at = (state: "allow" | "failed"): BrowsersView =>
    view({ ...ready, anyDevice: { state }, address: `https://${NAME}:47624` });
  const { bridge, devices } = await openedBrowsers(view(ready));
  bridge.answer("inf:browsers:invite", invite(true));
  bridge.answer("inf:browsers:stop", { ok: true });
  bridge.answer("inf:browsers:tailscale-permission", { page: ALLOW });
  bridge.answer("inf:app:open-external", { ok: true });
  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  const panel = await shown('[data-browser-panel="address"]');
  expect(panel.querySelector("[data-any-device]")).toBeNull();

  bridge.push("inf:browsers", at("allow"));
  const asks = await shown('[data-browser-panel="address"] [data-any-device="allow"]');
  expect(asks.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  expect(asks.querySelector("[data-any-device-now]")?.textContent).toBe(
    m.devicesBrowserAnyDeviceAllow(),
  );
  await userEvent.click(button(asks, m.devicesBrowserOpenTailscale()));
  await expect.poll(() => bridge.requests("inf:app:open-external")).toEqual([[ALLOW]]);

  bridge.push("inf:browsers", at("failed"));
  const failed = await shown('[data-any-device="failed"]');
  expect(failed.querySelector("[data-any-device-now]")?.textContent).toBe(
    m.devicesBrowserAnyDeviceFailed(),
  );
  expect(failed.querySelectorAll("button")).toHaveLength(1);
  expect(unansweredOf(bridge)).toEqual([]);
});
