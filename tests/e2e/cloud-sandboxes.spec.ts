import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATIONS_MCP_WORDS } from "../../src/shared/integrations";
import { type KeyedService, keyedService } from "../helpers/keyedServices";
import { pathWithStoppedPodman } from "../helpers/podmanStandIn";
import { cloudNewKey, cloudRow, fromCloudMenu, openE2bForm, typeE2bKey } from "./cloudAccounts";
import type { LaunchedApp } from "./launch";
import { openProject } from "./projects";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * Accounts at cloud sandbox providers, by keyboard (docs/integrations.md,
 * "Cloud sandboxes"; design skill `components/integrations/CloudSandboxes`
 * and `components/devices/RunsOn`). INF-23026's approved design: "A key is
 * tried first, kept in Secrets, and opens a row", "No provider name can be
 * chosen on a project", "A yes the captain clicked must also name that
 * provider", "Each account has its own key, order, limit, Stops after and
 * list". E2B is a local server that takes one key; a crewmate's work in a
 * machine is the container journeys' (`tests/containers/cloud-task.spec.ts`).
 */

const KEY = "e2b_invented-key-for-the-journey";
const E2B = { provider: "E2B" };

let stand: KeyedService;
let launched: LaunchedApp;

test.beforeEach(async () => {
  stand = await keyedService("e2b", KEY);
  launched = await launchSecrets({
    env: { INFINITARY_CLOUD_SANDBOX_URL: stand.url, PATH: pathWithStoppedPodman() },
  });
});
test.afterEach(async () => {
  await launched.close();
  await stand.close();
});

/** Every file under a folder whose bytes hold `text`. */
function filesHolding(folder: string, text: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
    .filter((path) => readFileSync(path).includes(text));
}

test("a person connects accounts once, and a project says only Cloud sandbox and where its tasks go", async () => {
  const { app, page, userDataDir } = launched;
  const { repo } = await page.evaluate(() =>
    window.infinitary.repos.setup({ kind: "init", name: "website" }),
  );
  const runsOnOf = (id: string) =>
    page.evaluate(async (id) => {
      const repos = await window.infinitary.repos.list();
      return repos.find((one) => one.id === id)?.runsOn ?? null;
    }, id);
  const accounts = () =>
    page.evaluate(async () => {
      const { integrations } = await window.infinitary.integrations.list();
      return integrations.flatMap(({ id, name, cloud }) => (cloud ? [{ id, name, ...cloud }] : []));
    });
  const tab = settingsSection(page, "integrations");
  const project = async (id: string) => {
    if (!(await tab.isVisible())) await runFromSearch(app, page, "settings.integrations");
    await pressKey(page.getByRole("tab", { name: "Projects", exact: true }), "Enter");
    // A page left open stays on its project; the list is one step back.
    const back = page.locator("[data-project-back]");
    if (await back.isVisible()) await pressKey(back, "Enter");
    return openProject(page, id);
  };
  const runsOn = (page: Locator) => page.getByRole("combobox", { name: m.settingsRunsOnLabel() });
  /** Chooses by typing, once the home has said that it offers cloud sandboxes. */
  const pickCloud = async (settings: Locator) => {
    const menu = runsOn(settings);
    await expect(menu.locator('option[value="cloud"]')).toHaveCount(1);
    // A menu takes letters that follow the last ones within a second as more of the same name, until it loses focus.
    await menu.blur();
    await focusOn(menu);
    await menu.pressSequentially("Cloud");
  };
  const words = (projects: string, providers: string, count = 1) =>
    m.integrationsCloudAllowWords({ projects, providers, count });
  const yes = page.locator("[data-cloud-yes]");
  const allow = yes.locator("[data-cloud-allow]");
  /** Another account of the provider's, serving every project, whose yes then waits under its row. */
  const connectAnother = async (called: string) => {
    const form = await openE2bForm(app, page);
    const name = form.getByLabel(m.integrationsCloudNameField());
    await expect(name).toBeFocused();
    await typeInto(name, called);
    await typeE2bKey(form, KEY);
    const picker = tab.locator(`[data-use-on="${called}"]`);
    await expect(picker).toBeVisible();
    await expect(yes).toHaveCount(0);
    await pressKey(
      picker.getByRole("button", { name: m.projectsPickerSave(), exact: true }),
      "Enter",
    );
    await expect(yes).toContainText(called);
    await expect(yes).toContainText("website");
    await expect(yes).toContainText("shop");
  };
  const where = async () => (await project(repo.id)).locator("[data-runs-on-cloud]");
  const fromMenu = async (account: string, item: string) => {
    await runFromSearch(app, page, "settings.integrations");
    await fromCloudMenu(page, account, item);
  };
  const keysKept = () =>
    page.evaluate(async () => (await window.infinitary.secrets.view()).entries.length);

  await test.step("with no provider connected, a project takes the choice and leads to Integrations", async () => {
    const settings = await project(repo.id);
    await expect(runsOn(settings).locator("option")).toHaveText(["This computer", "Cloud sandbox"]);
    await expect(
      settings.getByRole("combobox", { name: m.settingsProjectsRunsIn() }).locator("option"),
    ).not.toContainText(["Cloud sandbox"]);
    await expect(settings).not.toContainText("E2B");
    await pickCloud(settings);
    await expect(settings.locator("[data-runs-on-cloud]")).toContainText(
      m.settingsRunsInCloudNone(),
    );
    await expect.poll(() => runsOnOf(repo.id)).toBe("cloud");
    await pressKey(settings.locator("[data-runs-on-integrations]"), "Enter");
    await expect(tab).toBeVisible();
  });

  await test.step("a key the provider refuses opens no row and is kept nowhere", async () => {
    const form = await openE2bForm(app, page);
    await typeE2bKey(form, "e2b_not-the-key");
    await expect(form.getByRole("alert")).toHaveText(m.integrationsCloudKeyRefused(E2B));
    expect(await accounts()).toEqual([]);
    await typeE2bKey(form, KEY);
    await expect(cloudRow(page, "e2b")).toContainText(m.integrationsCloudRunning({ count: 0 }));
    expect(filesHolding(userDataDir, KEY)).toEqual([]);
  });

  await test.step("the new account asks about the project already in cloud sandboxes, and Not now allows nothing", async () => {
    await expect(yes).toContainText(words("website", "E2B"));
    await pressKey(yes.getByRole("button", { name: m.integrationsConfirmNotNow() }), "Enter");
    await expect(yes).toHaveCount(0);
    expect(await accounts()).toMatchObject([{ id: "e2b", allowed: [], limitUsd: 10 }]);
  });

  await test.step("its row holds one limit and one stop time for all its projects", async () => {
    // A row opens by itself once it is connected.
    const detail = tab.locator('[data-integration-cloud="e2b"]');
    await expect(detail).toContainText(m.integrationsCloudUsed({ amount: "$0" }));
    const limit = detail.getByLabel(m.integrationsCloudLimitAmount());
    await limit.fill("0");
    await pressKey(limit, "Enter");
    await expect(detail).toContainText(m.settingsBudgetAmountWrong());
    expect(await accounts()).toMatchObject([{ limitUsd: 10 }]);
    await limit.fill("7.5");
    await pressKey(limit, "Enter");
    await expect(detail).not.toContainText(m.settingsBudgetAmountWrong());
    await detail.getByLabel(m.integrationsCloudLease()).selectOption("15");
    await expect.poll(accounts).toMatchObject([{ limitUsd: 7.5, leaseMinutes: 15 }]);
  });

  await test.step("the project asks for the yes it still lacks, and then says where its tasks go", async () => {
    const settings = await project(repo.id);
    await expect(yes).toContainText(words("website", "E2B"));
    // The choice is saved already, so there is nothing to go back to.
    await expect(yes.getByRole("button")).toHaveCount(1);
    await pressKey(allow, "Enter");
    await expect(yes).toHaveCount(0);
    await expect(settings.locator("[data-runs-on-cloud]")).toContainText("E2B");
    expect(await accounts()).toMatchObject([{ allowed: [repo.id] }]);
  });

  await test.step("another project asks before anything is saved, and Escape puts its choice back", async () => {
    const other = await page.evaluate(async () => {
      const { repo } = await window.infinitary.repos.setup({ kind: "init", name: "shop" });
      return repo.id;
    });
    const settings = await project(other);
    await pickCloud(settings);
    await expect(yes).toContainText(words("shop", "E2B"));
    // Found in the first pictures of this row: a menu that chooses with each key gave the rest of the name to what opened.
    await expect(runsOn(settings)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(yes).toHaveCount(0);
    await expect(runsOn(settings)).toBeFocused();
    await expect(runsOn(settings)).toHaveValue("");
    expect(await runsOnOf(other)).toBeNull();
    await pickCloud(settings);
    await pressKey(allow, "Enter");
    await expect.poll(() => runsOnOf(other)).toBe("cloud");
    expect((await accounts())[0]?.allowed.sort()).toEqual([other, repo.id].sort());
  });

  await test.step("a second account takes a name, asks for its projects in one step, and can go first", async () => {
    await connectAnother("Client work");
    await pressKey(allow, "Enter");
    await expect(yes).toHaveCount(0);
    await expect(await where()).toContainText(
      m.settingsRunsInCloudThen({ first: "E2B", next: "Client work" }),
    );
    await fromMenu("Client work", m.integrationsCloudUseFirst());
    await expect.poll(async () => (await accounts()).map(({ id }) => id)).toEqual(["e2b-2", "e2b"]);
    await expect(await where()).toContainText(
      m.settingsRunsInCloudThen({ first: "Client work", next: "E2B" }),
    );
  });

  await test.step("a paused account takes none, and one with no work is removed with its key", async () => {
    await fromMenu("Client work", m.settingsMenuPaused());
    await expect(await where()).not.toContainText("Client work");
    expect(await keysKept()).toBe(2);
    await fromMenu("Client work", INTEGRATIONS_MCP_WORDS.remove);
    await expect(cloudRow(page, "e2b-2")).toHaveCount(0);
    expect((await accounts()).map(({ id }) => id)).toEqual(["e2b"]);
    expect(await keysKept()).toBe(1);
  });

  // Found in review: the line said every provider was paused while one only lacked the yes.
  await test.step("with its one allowed account paused, the project asks for the yes another still lacks", async () => {
    await connectAnother("Spare");
    await pressKey(yes.getByRole("button", { name: m.integrationsConfirmNotNow() }), "Enter");
    await expect(await where()).not.toContainText("Spare");
    await expect(yes).toHaveCount(0);
    await fromMenu("E2B", m.settingsMenuPaused());
    await project(repo.id);
    await expect(yes).toContainText(words("website", "Spare"));
    await pressKey(allow, "Enter");
    await expect(await where()).toContainText("Spare");
  });

  // INF-23026's approved design: a refused key "takes a new key in place".
  await test.step("a key refused later is said on the row and the project, and the row takes another", async () => {
    const newer = "e2b_a-newer-key-for-the-journey";
    stand.takes(newer);
    await fromMenu("Spare", m.settingsIntegrationsCheckNow());
    const form = cloudNewKey(page, "e2b-2");
    const refused = m.integrationsCloudNewKeyWords({ provider: "Spare" });
    await expect(form).toContainText(refused);
    await expect(await where()).toContainText(refused);
    await runFromSearch(app, page, "settings.integrations");
    await typeE2bKey(form, KEY);
    await expect(form.getByRole("alert")).toHaveText(m.integrationsCloudKeyRefused(E2B));
    await typeE2bKey(form, newer);
    await expect(form).toHaveCount(0);
    expect(await accounts()).toMatchObject([{ id: "e2b" }, { id: "e2b-2", allowed: [repo.id] }]);
    expect(await keysKept()).toBe(2);
    await expect(await where()).not.toContainText(refused);
    await expect(await where()).toContainText("Spare");
  });
});
