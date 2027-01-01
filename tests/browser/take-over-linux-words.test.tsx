import type { FirstMatesView } from "@shared/firstMates";
import * as m from "@shared/i18n/messages.generated";
import { PLATFORM_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { ADDRESSES, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * #1465 (INF-13361's reproduction): a Linux window's Take over asked "after
 * Touch ID or your password", which a Linux computer has no Touch ID for. It
 * asks in Linux words, since polkit asks for the password there
 * (docs/devices.md, "Taking over").
 */
const CUT: FirstMatesView = {
  shown: "studio",
  rows: [
    {
      id: "home",
      name: "MacBook Pro",
      own: false,
      reach: "cannot-control",
      runsWork: true,
      listedAsWork: false,
      takeOver: {
        copyAt: Date.now() - 120_000,
        goodbye: null,
        copies: [],
        ready: true,
        asked: null,
      },
    },
    {
      id: "studio",
      name: "Mac Studio",
      own: false,
      reach: "shown",
      runsWork: false,
      listedAsWork: false,
    },
  ],
  joinsByAddress: true,
  keeps: true,
};

test("a Linux window's Take over asks for the password, never Touch ID", async () => {
  const root = document.documentElement;
  const platform = root.getAttribute(PLATFORM_ATTRIBUTE);
  root.setAttribute(PLATFORM_ATTRIBUTE, "linux");
  try {
    const bridge = fakeBridge(freshHome());
    bridge.answer("inf:devices:first-mates", CUT);
    bridge.answer("inf:devices:list", []);
    bridge.answer("inf:devices:addresses", ADDRESSES);
    bridge.answer("inf:devices:sign-ins", []);
    bridge.answer("inf:devices:nearby", { state: "off", user: null, macs: [] });
    await openSize();
    await openWindow(bridge);
    useShellStore.setState({ view: "settings", settingsSection: "devices" });
    const row = await shown(
      '[data-first-mates] [data-first-mate-row="home"]:not([data-take-over-row])',
    );
    row
      .querySelector<HTMLButtonElement>(
        `button[aria-label="${m.settingsFirstMatesTakeOverNamed({ name: "MacBook Pro" })}"]`,
      )
      ?.click();
    const asked = await shown(
      '[data-first-mates] [data-first-mate-row="home"][data-take-over-row]',
    );
    const questions = [...asked.querySelectorAll(".fm-devices-question")].map(
      (each) => each.textContent,
    );
    expect(questions[0]).toBe(
      "Run your first mate on this computer instead? It starts here from this copy, after your password.",
    );
  } finally {
    if (platform === null) root.removeAttribute(PLATFORM_ATTRIBUTE);
    else root.setAttribute(PLATFORM_ATTRIBUTE, platform);
  }
});
