import * as m from "@shared/i18n/messages.generated";
import type { ListedPictureAsk } from "@shared/listings";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { button, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { panel, picture, recorded, shot, tile } from "./listedPictures";
import { aboutIn, foundIn, type SharedList } from "./sharedList";
import { openSize, openWindow } from "./window";

/**
 * A shared panel's picture that was out of reach (the approved plan for a picture of every shared panel:
 * "a missing, failed or mismatched picture shows a plain tile"), once Try again finds it in reach.
 */

test("a picture that could not be read is asked for again by Try again, in Find and on its page", async () => {
  const list: SharedList = {
    state: "out-of-reach",
    readAt: Date.now(),
    listings: [panel("ferry-clock", "Ferry clock"), panel("tram-clock", "Tram clock")],
    pictures: { "ferry-clock": recorded("a", "b"), "tram-clock": recorded("c", "d") },
  };
  const reached = new Set<string>();
  const png = shot("#332211", 460);
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:listings:find", (ask) => foundIn(list, ask));
  bridge.answer("inf:settings:listings:look", (id) => ({
    state: "refused",
    why: "unfetched",
    about: aboutIn(list, id),
  }));
  bridge.answer("inf:settings:listings:picture", ({ id }: ListedPictureAsk) => ({
    png: reached.has(id) ? png : null,
  }));
  const asked = (id: string) =>
    bridge.requests("inf:settings:listings:picture").filter(([ask]) => ask.id === id).length;
  /** While the list is still being read, the button says so and a press does nothing. */
  const again = async (root: Element) => {
    await expect.poll(() => button(root, m.communityTryAgain()).disabled).toBe(false);
    button(root, m.communityTryAgain()).click();
  };
  await openSize();
  await openWindow(bridge);
  useShellStore.setState({ theme: "dark" });
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Community", exact: true }));
  const notice = await shown('[data-community-notice="out-of-reach"]');
  await expect.poll(() => asked("ferry-clock")).toBeGreaterThan(0);
  await expect.poll(() => asked("tram-clock")).toBeGreaterThan(0);
  expect(picture(tile("ferry-clock")).dataset.panelPicture).toBe("plain");

  reached.add("ferry-clock");
  await again(notice);
  await shown('[data-shared-item="ferry-clock"] [data-panel-picture="drawn"]');
  expect(picture(tile("tram-clock")).dataset.panelPicture).toBe("plain");

  ((await shown('[data-shared-item="tram-clock"] [data-shared-open]')) as HTMLElement).click();
  const it = await shown('[data-community-item="tram-clock"]');
  const refused = await shown('[data-community-item="tram-clock"] [data-shared-details="refused"]');
  expect(picture(it).dataset.panelPicture).toBe("plain");
  reached.add("tram-clock");
  await again(refused);
  await shown('[data-community-item="tram-clock"] [data-panel-picture="drawn"]');
});
