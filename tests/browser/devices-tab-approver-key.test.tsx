import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { SecretAction, SecretsView } from "@shared/secrets";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { ADDRESSES, AIR, button, openDevices, selectDevice, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INA-225: in a Mac's window on the first mate's computer, that Mac's own row
 * in Settings -> Devices says macOS refused its approval key and offers Unlock
 * approvals, then a new key once the Unlock left it refused.
 */

const CONTROLS_HOME: ThisMac = {
  role: "view",
  deviceId: AIR.id,
  name: "Mac Studio",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
};

test("a Mac's own row unlocks its approval key, and offers a new key only once macOS still refuses", async () => {
  const home = freshHome();
  const view = (key?: SecretsView["approverKeyHere"], message: string | null = null) => ({
    ...(home["inf:secrets:view"] as SecretsView),
    availability: "available" as const,
    allows: "here" as const,
    devices: [AIR.id].map((paired) => ({
      device: `${paired}-key`,
      label: paired,
      generation: 1,
      code: "2072 3077",
      paired,
    })),
    message,
    ...(key ? { approverKeyHere: key } : {}),
  });
  const refused = { paired: AIR.id, line: m.secretsMacKeyRefused(), replace: false };
  const still = { paired: AIR.id, line: m.secretsMacKeyStillRefused(), replace: true };
  const bridge = fakeBridge({ ...home, "inf:secrets:shown": { shown: true } });
  bridge.answer("inf:devices:this-mac", CONTROLS_HOME);
  bridge.answer("inf:devices:list", [{ ...AIR, system: "macos" }]);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:nearby", { state: "off", user: null, macs: [] });
  let now: SecretsView = view(refused);
  bridge.answer("inf:secrets:view", () => now);
  const pressed: SecretAction["kind"][] = [];
  const answers = [
    view(still, still.line),
    view(undefined, m.secretsMacKeyNotReplaced({ home: "Mac Studio" })),
  ];
  bridge.answer("inf:secrets:action", (action) => {
    pressed.push(action.kind);
    now = answers.shift() ?? now;
    return now;
  });
  await openSize();
  await openWindow(bridge);
  await openDevices();
  await selectDevice(AIR.id);
  const row = await shown("[data-phone-approvals]");

  expect(row.textContent).toContain(m.secretsMacKeyRefused());
  expect(row.textContent).not.toContain(m.secretsMacKeyReplace());
  await userEvent.click(button(row, m.secretsMacKeyUnlock()));
  await expect.poll(() => row.textContent).toContain(m.secretsMacKeyStillRefused());

  button(row, m.secretsMacKeyReplace()).focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => row.textContent)
    .toContain(m.secretsMacKeyNotReplaced({ home: "Mac Studio" }));
  expect(row.textContent).not.toContain(m.secretsMacKeyUnlock());
  expect(pressed).toEqual(["unlock-approver-key", "replace-approver-key"]);
});
