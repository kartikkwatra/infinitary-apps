import type { MineItem } from "@shared/listingShare";
import type { ListedAsk, ListedLook, Listing } from "@shared/listings";
import type { LinkedItem } from "@shared/sharedCopies";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { gone, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { aboutIn, foundIn, type SharedList } from "./sharedList";
import { openSize, openWindow } from "./window";

/**
 * How many adds an item has, and Find's orders, in Settings, Community (INF-19745's approved plan,
 * part "most-added"): "an Order menu with Newest, Most added and Recently updated", "while words
 * are typed, Best match takes Newest's place", "Fewer than 10 adds, then the rounded total, and on
 * the page the last 30 days when the source has them", "Mine shows each shared item's adds" and
 * "Runbook rows show their number of skills, card parts and panels". A home older than any of it
 * draws the lists as before. tests/e2e/community-lists.spec.ts reads the totals from their files.
 */

const day = (listedOn: string, version = "1.0.0") => ({
  version,
  commit: "a".repeat(40),
  listedOn,
});
const item = (
  kind: Listing["kind"],
  id: string,
  name: string,
  versions: Listing["versions"],
): Listing => ({
  id,
  kind,
  name,
  description: `What ${id} is for.`,
  author: "ana-r",
  repository: "https://github.com/ana-r/desk",
  repositoryId: 123_456_789,
  folder: id,
  license: "MIT",
  versions,
});
const LISTED: SharedList = {
  state: "ready",
  readAt: Date.now(),
  listings: [
    item("runbook", "garden-log", "Garden log", [day("2026-12-25")]),
    item("runbook", "standup-notes", "Standup notes", [day("2026-12-24")]),
    item("runbook", "receipt-filer", "Receipt filer", [
      day("2026-10-04"),
      day("2026-12-26", "1.2.0"),
    ]),
    item("runbook", "study-coach", "Study coach", [day("2026-12-07")]),
    item("panel", "tokyo-clock", "Tokyo clock", [day("2026-12-24")]),
    item("panel", "build-watch", "Build watch", [day("2026-08-30")]),
  ],
  adds: {
    "study-coach": { total: 860, month: 320 },
    "receipt-filer": { total: 1200, month: 140 },
    "build-watch": { total: 12, month: 0 },
  },
  holds: {
    "study-coach": { skills: 3, cardParts: 1, panels: 1 },
    "garden-log": { skills: 0, cardParts: 0, panels: 1 },
  },
};
const MINE: MineItem[] = [
  {
    ...{ kind: "panel", id: "build-watch", name: "Build watch", stands: "shared" },
    version: "1.0.0",
    adds: { total: 12, month: 0 },
  },
  {
    ...{ kind: "panel", id: "tokyo-clock", name: "Tokyo clock", stands: "shared" },
    version: "1.0.0",
    adds: { total: 0, month: 0 },
  },
];

const ids = (kind: "runbooks" | "panels") =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `[data-setting="community-${kind}"] [data-shared-item]`,
    ),
  ].map((one) => one.dataset.sharedItem);
const heading = (kind: "runbooks" | "panels") =>
  document.querySelector(`[data-setting="community-${kind}"] section > :first-child`)?.textContent;
/** What a row says it holds, each its own text, and its adds beside how it stands. */
const factsOf = (id: string) => [
  ...[
    ...(document.querySelector(`[data-shared-item="${id}"] [data-shared-facts]`)?.children ?? []),
  ].map((one) => one.textContent),
  document.querySelector(`[data-shared-item="${id}"] [data-shared-adds]`)?.textContent,
];
const menu = () => document.querySelector<HTMLSelectElement>("[data-community-order]");
const orders = () => [...(menu()?.options ?? [])].map(({ text }) => text);
const NEWEST = ["garden-log", "standup-notes", "study-coach", "receipt-filer"];

test("Find's Order puts the most added or the last updated first, with each item's adds beside it", async () => {
  let list = LISTED;
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:listings:find", (ask) => foundIn(list, ask));
  bridge.answer(
    "inf:settings:listings:look",
    (id): ListedLook => ({ state: "refused", why: "unfetched", about: aboutIn(list, id) }),
  );
  let mine: LinkedItem[] = MINE;
  bridge.answer("inf:settings:listings:copies", () => ({ items: mine, unmatched: [] }));
  await openSize();
  await openWindow(bridge);
  const openCommunity = async () => {
    useShellStore.getState().setView("home");
    await gone("[data-community]");
    await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
    await userEvent.click(page.getByRole("tab", { name: "Community", exact: true }));
  };
  const lastAsk = () =>
    (bridge.requests("inf:settings:listings:find").at(-1)?.[0] ?? {}) as ListedAsk;

  // It opens on the newest, whatever the totals; a kind a runbook holds none of goes unsaid.
  await openCommunity();
  await expect.poll(() => ids("runbooks")).toEqual(NEWEST);
  expect(lastAsk().order).toBeUndefined();
  expect(menu()?.value).toBe("newest");
  expect(menu()?.labels[0]?.textContent).toContain("Order");
  expect(orders()).toEqual(["Newest", "Most added", "Recently updated"]);
  expect(factsOf("study-coach")).toEqual(["3 skills", "1 card part", "1 panel", "860 adds"]);
  expect(factsOf("garden-log")).toEqual(["1 panel", "Fewer than 10 adds"]);
  expect(factsOf("standup-notes")).toEqual(["Fewer than 10 adds"]);
  expect(factsOf("receipt-filer")).toEqual(["1,200 adds"]);
  expect(factsOf("build-watch")).toEqual(["12 adds"]);

  // Each order goes to the home's one search; equal totals go newest first.
  const select = (await shown("[data-community-order]")) as HTMLSelectElement;
  await userEvent.selectOptions(select, "added");
  await expect
    .poll(() => ids("runbooks"))
    .toEqual(["receipt-filer", "study-coach", "garden-log", "standup-notes"]);
  expect(ids("panels")).toEqual(["build-watch", "tokyo-clock"]);
  expect(heading("runbooks")).toBe("Most added runbooks");
  expect(heading("panels")).toBe("Most added panels");
  await userEvent.selectOptions(select, "updated");
  await expect
    .poll(() => ids("runbooks"))
    .toEqual(["receipt-filer", "garden-log", "standup-notes", "study-coach"]);
  expect(heading("runbooks")).toBe("Recently updated runbooks");

  // Words keep the order chosen, and Best match stands where Newest did.
  await userEvent.selectOptions(select, "added");
  const find = await shown("[data-community-find]");
  await userEvent.fill(find, "o");
  await expect.poll(orders).toEqual(["Best match", "Most added", "Recently updated"]);
  await expect.poll(lastAsk).toMatchObject({ words: "o", order: "added" });
  expect(select.value).toBe("added");
  await userEvent.selectOptions(select, "newest");
  await expect.poll(() => heading("runbooks")).toBe("Runbooks");
  await userEvent.fill(find, "");
  await expect.poll(() => ids("runbooks")).toEqual(NEWEST);

  // Its page says the total, and the last 30 days only where there are some.
  const opened = async (id: string) => {
    ((await shown(`[data-shared-item="${id}"] [data-shared-open]`)) as HTMLElement).click();
    const its = await shown(`[data-community-item="${id}"]`);
    const month = () => its.querySelector('[data-inside="adds"]')?.textContent;
    const adds = its.querySelector("[data-shared-adds]")?.textContent;
    await shown("[data-shared-details]");
    const read = [adds, month()];
    await userEvent.keyboard("{Escape}");
    await gone("[data-community-item]");
    return read;
  };
  expect(await opened("study-coach")).toEqual(["860 adds", "860, 320 of them in the last 30 days"]);
  expect(await opened("build-watch")).toEqual(["12 adds", undefined]);
  expect(await opened("standup-notes")).toEqual(["Fewer than 10 adds", undefined]);

  // Mine says how often each shared item was added.
  await userEvent.click(page.getByRole("tab", { name: "Mine", exact: true }));
  const stands = async (id: string) =>
    (await shown(`[data-setting="community-mine-panel-${id}"] [data-mine-stands]`)).textContent;
  expect(await stands("build-watch")).toBe("Shared as version 1.0.0, added 12 times.");
  expect(await stands("tokyo-clock")).toBe("Shared as version 1.0.0, added fewer than 10 times.");

  // Once a copy changed, its line says that, and the adds stand beside it.
  const yours = { files: ["panel.tsx"], moreFiles: 0, changes: [], moreChanges: 0, seen: "one" };
  mine = MINE.map((one) =>
    one.id === "build-watch" ? { ...one, copy: { stands: "yours", yours } } : one,
  );
  await userEvent.click(page.getByRole("tab", { name: "Added", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Mine", exact: true }));
  await expect
    .poll(() => stands("build-watch"))
    .toBe("Shared as version 1.0.0. Yours has changed since.");
  const beside = (id: string) =>
    document.querySelector(`[data-setting="community-mine-panel-${id}"] [data-mine-adds]`)
      ?.textContent;
  expect(beside("build-watch")).toBe("12 adds");
  expect(beside("tokyo-clock")).toBeUndefined();

  // No totals were ever read: nothing says adds, and Most added is not offered.
  list = { ...LISTED, adds: null };
  await openCommunity();
  await expect.poll(orders).toEqual(["Newest", "Recently updated"]);
  await expect
    .poll(() => factsOf("study-coach"))
    .toEqual(["3 skills", "1 card part", "1 panel", undefined]);
  expect(factsOf("receipt-filer")).toEqual([undefined]);

  // A home older than the orders answers none, and Find has no menu.
  const { adds: _adds, holds: _holds, ...older } = LISTED;
  list = older;
  await openCommunity();
  await gone("[data-community-order]");
  expect(ids("runbooks")).toEqual(NEWEST);
  expect(document.querySelector("[data-shared-facts], [data-shared-adds]")).toBeNull();
});
