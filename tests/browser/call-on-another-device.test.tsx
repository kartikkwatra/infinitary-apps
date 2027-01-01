import * as m from "@shared/i18n/messages.generated";
import type { CallNow } from "@shared/liveVoice";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { FakeBridge } from "./bridge";
import { find, openFollowing } from "./callTurnLine";

/**
 * From the outside report that a call left on at a computer nobody was at
 * showed on no other device and could be ended from none
 * (docs/live-voice/a-call-on-another-device.md): this window names the device
 * a call is on wherever its own call would show, and ends it there. The first
 * mate's computer is the bridge, which tells what it holds as `Calls` does.
 */

const STUDIO: CallNow = { call: { callId: "call-studio", device: "Studio" } };
const OVER: CallNow = { call: null, ended: { callId: "call-studio", reason: "hung-up" } };
const words = m.uiCallOtherDevice({ device: "Studio" });

const row = () => find('[data-other-call="row"]');
const chip = () => find('[data-other-call="chip"]');
const start = () => find("[data-call-start]");
const field = () => page.getByRole("textbox", { name: m.uiVoiceTaskPrompt() });
const endIn = (where: Element | null) =>
  where?.querySelector<HTMLElement>("[data-call-end]") as HTMLElement;

/** The window over a home that takes an end and says so only when the test does. */
const open = () =>
  openFollowing((bridge: FakeBridge) => {
    bridge.answer("inf:call:end", { ok: true });
    bridge.answer("inf:call:start", { started: false, reason: "busy" });
  });

test("a call on another device shows with the device's name, in the message box and over Settings, and ends from either and from the call's key", async () => {
  const bridge = await open();

  bridge.push("inf:call:now", STUDIO);
  await expect.poll(() => row()?.textContent).toBe(words);
  expect(start()).toBeNull();
  expect(chip()).toBeNull();

  // Ended here, it still shows as on until the first mate's computer says it is over.
  endIn(row()).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:call:end")).toEqual([["call-studio"]]);
  expect(row()).not.toBeNull();
  bridge.push("inf:call:now", OVER);
  await expect.poll(row).toBeNull();
  await expect.element(field()).toHaveFocus();
  expect(start()).not.toBeNull();

  // Settings covers the message box, so the top bar says it.
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings() }));
  await expect.poll(() => find("[data-settings-tabs]")).not.toBeNull();
  bridge.push("inf:call:now", { call: { callId: "call-phone" } });
  await expect.poll(() => chip()?.textContent).toBe(m.uiCallOtherDeviceUnnamed());
  await userEvent.click(endIn(chip()));
  await expect.poll(() => bridge.requests("inf:call:end").at(-1)).toEqual(["call-phone"]);
  // The menu's key reaches the window as a command.
  bridge.push("inf:keyboard:command", { command: "call.toggle" });
  await expect.poll(() => bridge.requests("inf:call:end")).toHaveLength(3);
  expect(bridge.requests("inf:call:start")).toHaveLength(0);
});
