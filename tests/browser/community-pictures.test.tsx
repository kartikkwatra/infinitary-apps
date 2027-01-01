import * as m from "@shared/i18n/messages.generated";
import { LISTED_ROWS, type ListedPictureAsk } from "@shared/listings";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { panel, picture, recorded, shot, tile } from "./listedPictures";
import { aboutIn, foundIn, type SharedList } from "./sharedList";
import { openSize, openWindow } from "./window";

/**
 * Shared panels' pictures in Settings, Community (the approved plan for a picture of every shared
 * panel): "a grid of pictures, three across, fewer in a narrow window", the window "shows the one for
 * its theme", each is read "as its row comes into view", "the item page shows the whole picture", "a
 * missing, failed or mismatched picture shows a plain tile with the panel's name" and "each picture has
 * words for a screen reader".
 * Which bytes a home hands over is src/core/plugins/listingPictures.bounded.integration.test.ts's.
 */

const LIST: SharedList = {
  state: "ready",
  readAt: Date.now(),
  listings: [
    panel("tokyo-clock", "Tokyo clock"),
    panel("swapped-clock", "Swapped clock"),
    panel("away-clock", "Away clock"),
    panel("older-clock", "Older clock"),
    ...Array.from({ length: 40 }, (_, at) => ({
      ...panel(`later-clock-${at}`, `Later clock ${at}`),
      versions: [{ version: "1.0.0", commit: "a".repeat(40), listedOn: "2026-08-01" }],
    })),
  ],
  pictures: {
    "tokyo-clock": recorded("1", "2", 1200),
    "swapped-clock": recorded("3", "4"),
    "away-clock": recorded("5", "6"),
    ...Object.fromEntries(
      Array.from({ length: 40 }, (_, at) => [`later-clock-${at}`, recorded("7", "8")]),
    ),
  },
};

test("panels are a grid of their pictures for this theme, and one with none says its name", async () => {
  const pictures: Record<string, string> = {
    ["1".repeat(64)]: shot("#112233", 1200),
    ["2".repeat(64)]: shot("#ddeeff", 1200),
    ["7".repeat(64)]: shot("#223311", 460),
  };
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:listings:find", (ask) => foundIn(LIST, ask));
  bridge.answer("inf:settings:listings:look", (id) => ({
    state: "refused",
    why: "unfetched",
    about: aboutIn(LIST, id),
  }));
  bridge.answer("inf:settings:listings:picture", ({ id, sha256 }: ListedPictureAsk) => {
    if (id === "away-clock") throw new Error("Mac mini is out of reach.");
    return { png: pictures[sha256] ?? null };
  });
  const asked = () => bridge.requests("inf:settings:listings:picture").map(([ask]) => ask);
  await openSize();
  await openWindow(bridge);
  // Set, not chosen: a choice is saved, and this home, which answers no save, would turn it back.
  useShellStore.setState({ theme: "dark" });
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Community", exact: true }));
  await shown('[data-shared-item="tokyo-clock"] [data-panel-picture="drawn"]');

  const across = () => {
    const { top } = tile("tokyo-clock").getBoundingClientRect();
    return [...document.querySelectorAll("[data-shared-item]")].filter(
      (one) => one.getBoundingClientRect().top === top,
    ).length;
  };
  expect(across()).toBe(3);
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await expect.poll(across).toBe(2);
  await openSize();
  await expect.poll(across).toBe(3);
  const image = tile("tokyo-clock").querySelector("img") as HTMLImageElement;
  expect(image.alt).toBe(m.communityPictureOf({ name: "Tokyo clock" }));
  await expect.poll(() => image.naturalHeight).toBe(1200);
  // A tile shows the top of a tall picture, so every tile is as tall as its neighbors.
  expect(picture(tile("tokyo-clock")).clientHeight).toBe(picture(tile("older-clock")).clientHeight);

  // Bytes that were not the listed ones, a computer out of reach, and a panel shared with no picture.
  await expect.poll(() => asked().map(({ id }) => id)).toContain("away-clock");
  for (const [id, name] of [
    ["swapped-clock", "Swapped clock"],
    ["away-clock", "Away clock"],
    ["older-clock", "Older clock"],
  ] as const) {
    expect(picture(tile(id)).dataset.panelPicture).toBe("plain");
    expect(picture(tile(id)).textContent).toBe(name);
    expect(tile(id).querySelector("img")).toBeNull();
  }
  expect(asked().map(({ id }) => id)).not.toContain("older-clock");
  expect(asked().every(({ sha256 }) => /^[1357]/.test(sha256))).toBe(true);

  // Those far below are asked for only once scrolled to.
  await userEvent.click(page.getByRole("button", { name: "Show all 44 panels", exact: true }));
  await expect.poll(() => document.querySelectorAll("[data-shared-item]").length).toBe(LISTED_ROWS);
  const last = [...document.querySelectorAll<HTMLElement>("[data-shared-item]")].at(-1);
  const lastId = last?.dataset.sharedItem;
  expect(asked().map(({ id }) => id)).not.toContain(lastId);
  last?.scrollIntoView();
  const short = await shown(`[data-shared-item="${lastId}"] [data-panel-picture="drawn"] img`);
  // One shorter than its tile's space keeps both its sides.
  expect(short.getBoundingClientRect().width / short.getBoundingClientRect().height).toBeCloseTo(
    640 / 460,
    2,
  );

  // The page shows all of it, for the theme the window turns to.
  const door = await shown('[data-shared-item="tokyo-clock"] [data-shared-open]');
  (door as HTMLElement).click();
  const it = await shown('[data-community-item="tokyo-clock"]');
  const whole = await shown('[data-community-item="tokyo-clock"] img');
  expect(whole.getBoundingClientRect().height / whole.getBoundingClientRect().width).toBeCloseTo(
    1200 / 640,
    1,
  );
  expect(it.querySelector("figcaption")?.textContent).toBe(m.communityPictureMadeUp());
  useShellStore.setState({ theme: "light" });
  await expect
    .poll(() => it.querySelector("img")?.getAttribute("src"))
    .toBe(`data:image/png;base64,${pictures["2".repeat(64)]}`);
});
