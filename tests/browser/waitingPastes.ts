import * as m from "@shared/i18n/messages.generated";
import { expect } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

/**
 * A long paste's chip and the reader it opens, as the browser tests read them (docs/composer.md).
 * A browser test file opens one window, so the main message box and the other boxes have a file each.
 */

/** A 40-line test run's log as a terminal gives it: a tabbed stack, trailing spaces, marks and markup. */
export const LOG = [
  "$ pnpm test --filter guide  ",
  "",
  ...Array.from(
    { length: 34 },
    (_, at) => ` ✓ src/pages/section-${at + 1}.test.tsx (${at + 3} ms)`,
  ),
  " ✗ src/pages/settings.test.tsx",
  "\tExpected <h1>Réglages</h1>, received <h1></h1>",
  "\t\tat render (src/pages/settings.tsx:88:14)",
  "Tests 1 failed | 34 passed",
].join("\n");

export const reader = () => document.querySelector<HTMLElement>("[data-waiting-text]");
export const readText = () => reader()?.querySelector("[data-log-text]")?.textContent;
export const readName = () => reader()?.querySelector("[data-log-name]")?.textContent;
export const readSize = () => reader()?.querySelector("[data-log-size]")?.textContent;
export const openers = (scope: string) => [
  ...document.querySelectorAll<HTMLButtonElement>(`${scope} [data-waiting-text-open]`),
];
export const removeInReader = () =>
  page.getByRole("button", { name: m.uiPictureViewerRemove(), exact: true });

/** A window on the seeded home, its main message box ready to type in. */
export const openHome = async () => {
  const home = subscribed(await seededHome());
  // The Crewmate tab re-reads its transcript each second, naming the revision it holds; this home
  // answers that re-read with the whole transcript, as one without held answers does (reads.ts).
  const transcript = home["inf:tasks:crewmate"] as (taskId: string) => unknown;
  home["inf:tasks:crewmate"] = ((taskId: string) =>
    transcript(taskId)) as (typeof home)["inf:tasks:crewmate"];
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  return bridge;
};
