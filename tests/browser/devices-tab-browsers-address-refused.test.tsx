import type { BrowsersView } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { invite, linkShown, NAME, NOT_STARTED, openedBrowsers, view } from "./browsersTab";
import { held, refusedAs, shown, unansweredOf } from "./devicesTab";

/**
 * Settings -> Devices, from the approved plan for instant presses in Settings
 * (primitives/predicted-changes.md): in Control from a web browser, both
 * presses that ask for the address show it being made before the first mate's
 * computer answers, and one that was not made goes back to its step with the
 * reason, the keyboard on its button.
 */

const CERTIFICATE = "inf:browsers:tailscale-certificate";

test("a press that asks for the address shows it being made at once, and one not made goes back and says why", async () => {
  const { bridge, devices } = await openedBrowsers(view());
  bridge.answer("inf:browsers:invite", invite(false));
  let asked = held<BrowsersView>();
  bridge.answer(CERTIFICATE, () => {
    asked = held<BrowsersView>();
    return asked.promise;
  });
  const refuse = () => asked.reject(refusedAs(CERTIFICATE, "This computer is out of reach."));
  const reason = () => document.querySelector("[data-browsers] [data-settings-error]")?.textContent;
  const pressed = () => document.activeElement?.textContent;
  const notMade = m.devicesBrowserStepRefused({ name: NAME });

  await userEvent.click(devices.querySelector('[data-device-add="browser"]') as HTMLElement);
  await shown('[data-browser-panel="agree"]');
  await expect.poll(pressed).toBe(m.devicesBrowserGetAddress());
  await userEvent.keyboard("{Enter}");
  await shown('[data-browser-panel="making"]');
  await expect.poll(() => bridge.requests(CERTIFICATE)).toHaveLength(1);
  refuse();
  await shown('[data-browser-panel="agree"]');
  await expect.poll(reason).toBe(notMade);
  await expect.poll(pressed).toBe(m.devicesBrowserGetAddress());

  bridge.push("inf:browsers", view({ tailscale: { state: "failed", name: NAME } }));
  await shown('[data-browser-panel="refused"]');
  await expect.poll(pressed).toBe(m.devicesBrowserTryAgain());
  await userEvent.keyboard("{Enter}");
  await shown('[data-browser-panel="making"]');
  expect(linkShown()).toEqual({ step: "making", ...NOT_STARTED });
  expect(bridge.requests(CERTIFICATE)).toHaveLength(2);
  expect(reason()).toBeUndefined();
  refuse();
  await shown('[data-browser-panel="refused"]');
  await expect.poll(reason).toBe(notMade);
  await expect.poll(pressed).toBe(m.devicesBrowserTryAgain());
  expect(unansweredOf(bridge)).toEqual([]);
});
