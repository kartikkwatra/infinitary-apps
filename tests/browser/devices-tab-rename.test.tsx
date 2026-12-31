import type { DeviceView, OwnComputerNames } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import {
  ADDRESSES,
  AIR,
  gone,
  MINI,
  openDevices,
  refusedAs,
  rowActs,
  STUDIO,
  selectDevice,
  shown,
} from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Rename on a row in Settings -> Devices (INF-8443's approved plan, part 2:
 * "Rename is the first item in every row's ⋯, and This computer's row gains a
 * ⋯ for it. It opens one question in place, shaped like Change address, and
 * works from the keyboard. A renamed row's facts line names the computer's
 * own name."; design skill components/devices/DevicesTab, "Rename").
 */

const PHONE: DeviceView = {
  ...AIR,
  id: "phone",
  kind: "view",
  name: "Kun’s iPhone",
  system: "ios",
  controlling: false,
};
const OWN = "MacBook Pro";
/** Infinitary running as another user on this computer, which its row shows as "Running as Builder". */
const BUILDER: DeviceView = {
  id: "builder",
  kind: "work",
  name: OWN,
  pairedAt: AIR.pairedAt,
  user: "builder",
  onThisMac: true,
  inReach: true,
  seenAt: AIR.seenAt,
};

const row = (id: string) => document.querySelector<HTMLElement>(`[data-device-row="${id}"]`);
const kebab = (id: string) =>
  row(id)?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]') ?? null;
const focused = () => document.activeElement;

/** Opens a row's ⋯ from the keyboard and walks down to `act`, as a person on the keys does. */
async function pickByKeys(id: string, act: string): Promise<void> {
  const menuButton = kebab(id);
  if (!menuButton) throw new Error(`No actions menu on ${id}'s row`);
  menuButton.focus();
  await userEvent.keyboard("{Enter}");
  const item = await shown(`[role="menu"] [data-menu-item="${act}"]`);
  for (let step = 0; step < 8 && focused() !== item; step += 1)
    await userEvent.keyboard("{ArrowDown}");
  expect(focused()).toBe(item);
  await userEvent.keyboard("{Enter}");
}

test("Rename asks one question in place of a row, This computer's included, and saves, clears and cancels from the keyboard", async () => {
  const bridge = fakeBridge(await freshHome());
  let listed: DeviceView[] = [AIR, MINI, STUDIO, PHONE, BUILDER];
  let own: OwnComputerNames = { name: OWN };
  bridge.answer("inf:devices:list", () => listed);
  bridge.answer("inf:devices:own-name", () => own);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:nearby", (watching) => ({
    state: watching ? "looking" : "off",
    user: null,
    macs: [],
  }));
  const taken = "Another device is already called Studio. Choose a name no other device shows.";
  bridge.answer("inf:devices:rename", (target, name) => {
    if (name?.toLowerCase() === "studio") throw refusedAs("inf:devices:rename", taken);
    // This computer is not on the list, so its rename pushes no new list, as the home's does not.
    if (target === "this") {
      own = name ? { name: OWN, chosen: name } : { name: OWN };
      return { ok: true };
    }
    listed = listed.map((device) => {
      if (device.id !== target) return device;
      const ownName = device.ownName ?? device.name;
      return name ? { ...device, name, ownName } : { ...device, name: ownName, ownName: undefined };
    });
    bridge.push("inf:devices", listed);
    return { ok: true };
  });
  await openSize();
  await openWindow(bridge);
  await openDevices();

  // Section: a row for another user on this computer asks with the name it shows, and once
  // renamed its facts line adds no own name, which is this computer's.
  await shown('[data-device-row="builder"]');
  await pickByKeys("builder", "rename");
  const userForm = await shown('[data-device-renaming="builder"]');
  const userInput = userForm.querySelector("input") as HTMLInputElement;
  expect(userInput.value).toBe("Running as Builder");
  await userEvent.clear(userInput);
  await userEvent.type(userInput, "Build user{Enter}");
  await gone("[data-device-renaming]");
  expect(bridge.requests("inf:devices:rename").at(-1)).toEqual(["builder", "Build user"]);
  await expect
    .poll(() => row("builder")?.querySelector(".fm-devices-name")?.textContent)
    .toBe("Build user");
  expect(row("builder")?.querySelector("[data-device-identity]")?.textContent).not.toContain(
    m.settingsDevicesOwnNamePart({ name: OWN }),
  );

  // Section: Rename leads every row's menu, a phone's included, before Remove.
  await selectDevice("phone");
  await shown('[data-device-row="phone"]');
  await expect.poll(() => rowActs("phone")).toEqual(["rename", "remove"]);
  await selectDevice("mini");
  await shown('[data-device-row="mini"]');
  await expect.poll(() => rowActs("mini")[0]).toBe("rename");

  // Section: the question stands in place of the row, holding the name it shows, and a
  // name another device shows is refused under the field with what was typed kept.
  await pickByKeys("mini", "rename");
  const form = await shown('[data-device-renaming="mini"]');
  expect(row("mini")).toBeNull();
  expect(form.querySelector("label")?.textContent).toBe(
    m.settingsDevicesRenameAsk({ device: "Mac mini" }),
  );
  const input = form.querySelector("input") as HTMLInputElement;
  expect(input.value).toBe("Mac mini");
  expect(focused()).toBe(input);
  await userEvent.keyboard("Studio{Enter}");
  await expect
    .poll(() => form.querySelector("[data-device-rename-refusal]")?.textContent)
    .toContain(taken);
  expect(input.value).toBe("Studio");

  // Section: Enter saves; the row draws the chosen name, its facts line names its own name,
  // and focus is back on its ⋯.
  await userEvent.clear(input);
  await userEvent.type(input, "mini{Enter}");
  await gone("[data-device-renaming]");
  expect(bridge.requests("inf:devices:rename").slice(1)).toEqual([
    ["mini", "Studio"],
    ["mini", "mini"],
  ]);
  await expect.poll(() => row("mini")?.querySelector(".fm-devices-name")?.textContent).toBe("mini");
  expect(row("mini")?.querySelector("[data-device-identity]")?.textContent).toContain(
    m.settingsDevicesOwnNamePart({ name: "Mac mini" }),
  );
  await expect.poll(focused).toBe(kebab("mini"));

  // Section: Escape closes the question with nothing saved, and focus goes back to the ⋯.
  await pickByKeys("mini", "rename");
  const again = await shown('[data-device-renaming="mini"]');
  const field = again.querySelector("input") as HTMLInputElement;
  expect(field.value).toBe("mini");
  await userEvent.type(field, " desk{Escape}");
  await gone("[data-device-renaming]");
  expect(bridge.requests("inf:devices:rename")).toHaveLength(3);
  await expect.poll(focused).toBe(kebab("mini"));

  // Section: an empty name goes back to its own name, and the own-name part leaves the line.
  await pickByKeys("mini", "rename");
  const clearing = await shown('[data-device-renaming="mini"]');
  await userEvent.clear(clearing.querySelector("input") as HTMLInputElement);
  await userEvent.keyboard("{Enter}");
  await gone("[data-device-renaming]");
  expect(bridge.requests("inf:devices:rename").at(-1)).toEqual(["mini", null]);
  await expect
    .poll(() => row("mini")?.querySelector(".fm-devices-name")?.textContent)
    .toBe("Mac mini");
  expect(row("mini")?.querySelector("[data-device-identity]")?.textContent).not.toContain(
    m.settingsDevicesOwnNamePart({ name: "Mac mini" }),
  );

  // Section: This computer's row offers Rename alone; its own window keeps "This computer"
  // as the row's name, and its facts line names where else it shows and its own name.
  await selectDevice("this-mac");
  await expect.poll(() => kebab("this-mac")).not.toBeNull();
  kebab("this-mac")?.focus();
  await userEvent.keyboard("{Enter}");
  await shown('[role="menu"]');
  expect(
    [...document.querySelectorAll('[role="menu"] [data-menu-item]')].map((item) =>
      item.getAttribute("data-menu-item"),
    ),
  ).toEqual(["rename"]);
  await userEvent.keyboard("{Enter}");
  const thisForm = await shown('[data-device-renaming="this-mac"]');
  expect(thisForm.querySelector("label")?.textContent).toBe(
    m.settingsDevicesRenameAsk({ device: OWN }),
  );
  const thisInput = thisForm.querySelector("input") as HTMLInputElement;
  expect(thisInput.value).toBe(OWN);
  await userEvent.clear(thisInput);
  await userEvent.type(thisInput, "desk{Enter}");
  await gone("[data-device-renaming]");
  expect(bridge.requests("inf:devices:rename").at(-1)).toEqual(["this", "desk"]);
  expect(row("this-mac")?.querySelector(".fm-devices-name")?.textContent).toBe("This computer");
  await expect
    .poll(() => row("this-mac")?.querySelector(".fm-devices-detail")?.textContent)
    .toBe(
      [
        m.settingsDevicesLivesHere(),
        m.settingsDevicesShownAsPart({ name: "desk" }),
        m.settingsDevicesOwnNamePart({ name: OWN }),
      ].join("\u2003"),
    );
  await expect.poll(focused).toBe(kebab("this-mac"));
});
