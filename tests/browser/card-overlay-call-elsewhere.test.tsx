import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { openOverlay, TITLES } from "./overlayMessage";

/**
 * The card overlay is a window of its own over other apps, so it too names
 * the device a call is on and ends it there, from the outside report that a
 * call left on somewhere else showed nowhere
 * (docs/live-voice/a-call-on-another-device.md). It follows that call itself:
 * no other page tells it.
 */
test("a call on another device shows in the overlay's message box with the device's name and ends from there", async () => {
  const bridge = await openOverlay(TITLES, null);
  bridge.answer("inf:call:end", { ok: true });
  await expect.poll(() => bridge.requests("inf:overlay:ready").length).toBe(1);
  const row = () => document.querySelector('[data-overlay-message] [data-other-call="row"]');

  bridge.push("inf:call:now", { call: { callId: "call-studio", device: "Studio" } });
  await expect.poll(() => row()?.textContent).toBe(m.uiCallOtherDevice({ device: "Studio" }));
  expect(document.querySelector("[data-call-start]")).toBeNull();

  await userEvent.click(row()?.querySelector("[data-call-end]") as HTMLElement);
  await expect.poll(() => bridge.requests("inf:call:end")).toEqual([["call-studio"]]);
});
