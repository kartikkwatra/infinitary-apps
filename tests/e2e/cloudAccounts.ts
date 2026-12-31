import { type ElectronApplication, expect, type Locator, type Page } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { settingsSection } from "./settings";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/** The row of an account at a cloud sandbox provider in Settings → Integrations. */
export const cloudRow = (page: Page, id: string): Locator =>
  settingsSection(page, "integrations").locator(`[data-integration-row="${id}"]`);

/** Settings → Integrations with E2B's form open, by its chip and keys alone. */
export async function openE2bForm(app: ElectronApplication, page: Page): Promise<Locator> {
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  await pressKey(tab.locator('[data-integration-cloud-chip="e2b"]'), "Enter");
  const form = tab.locator('[data-integration-cloud-setup="e2b"]');
  await expect(form).toBeVisible();
  return form;
}

/** Presses one item of an account's own menu. */
export async function fromCloudMenu(page: Page, account: string, item: string): Promise<void> {
  const label = m.settingsIntegrationsActionsLabel({ name: account });
  await pressKey(page.getByRole("button", { name: label }), "Enter");
  const items = page.getByRole("menu", { name: label }).locator('[role^="menuitem"]');
  await pressKey(items.filter({ hasText: item }), "Enter");
}

/** Where the row of an account whose key was refused takes another. */
export const cloudNewKey = (page: Page, id: string): Locator =>
  settingsSection(page, "integrations").locator(`[data-integration-cloud-new-key="${id}"]`);

/** Types a key into the open form and connects with Enter. */
export async function typeE2bKey(form: Locator, key: string): Promise<void> {
  const field = form.getByLabel(m.integrationsCloudKeyField({ provider: "E2B" }));
  await focusOn(field);
  await field.fill("");
  await typeInto(field, key);
  await pressKey(field, "Enter");
}
