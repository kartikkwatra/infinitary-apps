import type { Card } from "@shared/cards";
import type { ThisMac } from "@shared/devices";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { draftStandIn, seededHome, subscribed, untouchedDraft } from "./freshHome";
import { bodyDrawn, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A ready plan's approval against a home from before its settings menu
 * (INF-21588's approved plan, part build-menu): that home refuses a press
 * that carries settings, so the button has no arrow, and picks this window
 * still holds for the card neither show nor go with the press.
 */
const TITLE = "Plan: read the meter on its first paint";

/** This window as a view of a home that lists no `build-menu` change. */
const OLDER_HOME: ThisMac = {
  role: "view",
  deviceId: "dev-air",
  name: "Kestrel",
  address: "192.0.2.4:4710",
  joinedAt: 1_798_000_000_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: 1_798_000_000_000,
  caughtUp: 0,
};

test("a plan's approval has no arrow and presses as it did, whatever picks are still held", async () => {
  const home = subscribed(await seededHome({ title: TITLE }));
  const [card] = home["inf:cards:list"] as Card[];
  if (!card) throw new Error("The seeded home lists no plan card");
  const held = {
    ...untouchedDraft(card),
    buildSettings: { actionId: "approve", settings: { merging: "own" as const } },
  };
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:cards:drafts", [held]);
  bridge.answer("inf:cards:draft", draftStandIn([held]).change);
  bridge.answer("inf:cards:act", { refusal: "Not yet." });
  bridge.answer("inf:devices:this-mac", OLDER_HOME);
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();

  expect(inShown("[data-card-action-default]").textContent).toContain("Approve and build");
  expect(document.querySelector("[data-build-menu]")).toBeNull();
  expect(document.querySelector("[data-build-picks]")).toBeNull();

  await userEvent.click(inShown("[data-card-action-default]"));
  await expect.poll(() => bridge.requests("inf:cards:act").length).toBe(1);
  const pressed = bridge.requests("inf:cards:act")[0];
  expect(pressed?.slice(0, 2)).toEqual([card.id, "approve"]);
  expect(pressed?.[3] ?? {}).not.toHaveProperty("buildSettings");
});
