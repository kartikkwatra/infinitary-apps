import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { find, openFollowing } from "./callTurnLine";

/**
 * From the outside report that Call refused with a call on somewhere else and
 * never said where (docs/live-voice/a-call-on-another-device.md): the line
 * names the device, and goes once that call is over, since nothing is in the
 * way any more. The call starts elsewhere as Call is pressed here, the one
 * moment the button can still meet it.
 */
test("a Call refused for another device's call names that device, and the line goes when that call ends", async () => {
  const bridge = await openFollowing((home) => {
    home.answer("inf:call:start", () => {
      setTimeout(() =>
        home.push("inf:call:now", { call: { callId: "call-studio", device: "Studio" } }),
      );
      return { started: false, reason: "busy" };
    });
  });
  const notice = () => find("[data-call-notice]");

  await userEvent.click(page.getByRole("button", { name: m.uiCallStart(), exact: true }));
  await expect.poll(() => notice()?.textContent).toContain(m.shellCallBusyOn({ device: "Studio" }));

  bridge.push("inf:call:now", {
    call: null,
    ended: { callId: "call-studio", reason: "provider-closed" },
  });
  await expect.poll(notice).toBeNull();
});
