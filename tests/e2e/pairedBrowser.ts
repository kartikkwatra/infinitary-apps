import type { ElectronApplication, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { openDevices } from "./deviceFixtures";
import { recordOpened } from "./openedPages";
import { promptInput } from "./prompt";
import { pressKey } from "./windowKeys";

/**
 * Presses Control from a web browser in `page`'s Settings -> Devices, and
 * answers the one-use link it makes for a browser on this computer. The panel
 * writes that link nowhere, so it is read as Open hands it to the system browser.
 */
export async function linkHere(app: ElectronApplication, page: Page): Promise<string> {
  const opened = await recordOpened(app);
  const add = page.locator('[data-device-add="browser"]');
  await add.scrollIntoViewIfNeeded();
  await pressKey(add, "Enter");
  const here = page.locator("[data-browser-panel] [data-browser-here]");
  await pressKey(here.getByRole("button", { name: m.devicesBrowserOpen(), exact: true }), "Enter");
  await expect.poll(opened).toEqual([expect.stringMatching(/\/pair#[A-Za-z0-9_-]{43}$/)]);
  return (await opened())[0] ?? "";
}

/** Pairs `tab` through a one-use link made on `page`, and waits for the first mate's window in it. */
export async function pairTab(app: ElectronApplication, page: Page, tab: Page): Promise<void> {
  await openDevices(page);
  await tab.goto(await linkHere(app, page));
  await expect(promptInput(tab)).toBeEnabled({ timeout: 30_000 });
}

const returns = (tab: Page) =>
  tab.evaluate(async () => (await window.infinitary.devices.thisMac())?.linkBack ?? 0);

/**
 * Cuts every connection the browser door on `port` holds, as a network that
 * goes does: no close frame reaches the tab. Ends once the tab is welcomed again.
 */
export async function dropDoorConnections(
  app: ElectronApplication,
  port: number,
  tab: Page,
): Promise<void> {
  const before = await returns(tab);
  const cut = await app.evaluate((_electron, doorPort) => {
    const handles = (
      process as unknown as { _getActiveHandles(): { localPort?: number; destroy?(): void }[] }
    )._getActiveHandles();
    const held = handles.filter((each) => each.localPort === doorPort && each.destroy);
    for (const socket of held) socket.destroy?.();
    return held.length;
  }, port);
  expect(cut).toBeGreaterThan(0);
  await expect.poll(() => returns(tab), { timeout: 30_000 }).toBe(before + 1);
}
