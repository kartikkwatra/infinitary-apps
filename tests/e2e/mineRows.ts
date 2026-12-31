import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { APP_GIT_IDENTITY } from "../../src/core/workspace/git";

/** One of the person's own in Community's Mine, their shared clock unless named, and their own copy of it moving on. */
export const row = (page: Page, item = "panel-tokyo-clock") =>
  page.locator(`[data-setting="community-mine-${item}"]`);
export const line = (page: Page, item?: string) => row(page, item).locator("[data-mine-stands]");
export const press = (page: Page, name: string) =>
  row(page).getByRole("button", { name, exact: true });
export const tab = (page: Page, id: string) => page.locator(`[data-community-tab="${id}"]`);
/** Commits the workspace as the app does at a turn's end, with the turn's report as the message. */
export const commitTurn = (workspace: string, message: string) => {
  execFileSync("git", ["-C", workspace, "add", "--all"]);
  execFileSync("git", ["-C", workspace, ...APP_GIT_IDENTITY, "commit", "--quiet", "-m", message]);
};
/** Opening Mine is what asks GitHub again. */
export async function openMine(page: Page) {
  await tab(page, "added").click();
  await tab(page, "mine").click();
}
