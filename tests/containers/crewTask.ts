import { type ElectronApplication, expect, type Page } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import * as accounts from "../e2e/cloudAccounts";
import { SPAWN_PROMPT_MARKER } from "../e2e/mockProvider";
import { openProject } from "../e2e/projects";
import { promptInput } from "../e2e/prompt";
import { reportLine, taskKey } from "../e2e/rails";
import { focusOn, pressKey } from "../e2e/windowKeys";
import { KEY } from "../worker-environments/cloudStandIn";

/** The person connects E2B's stand-in, then lets this project's code go there. */
export async function allowCloud(
  app: ElectronApplication,
  page: Page,
  repoId: string,
): Promise<void> {
  await accounts.typeE2bKey(await accounts.openE2bForm(app, page), KEY);
  await expect(accounts.cloudRow(page, "e2b")).toBeVisible();
  await page.getByRole("tab", { name: "Projects", exact: true }).click();
  const settings = await openProject(page, repoId);
  const runsOn = settings.getByRole("combobox", { name: m.settingsRunsOnLabel() });
  // The menu offers it only once the home has answered, after the page itself is up.
  await expect(runsOn.locator('option[value="cloud"]')).toHaveCount(1);
  await focusOn(runsOn);
  await runsOn.pressSequentially("Cloud");
  await pressKey(settings.locator("[data-cloud-allow]"), "Enter");
  await expect(settings.locator("[data-runs-on-cloud]")).toContainText("E2B");
  await page.locator("[data-project-back]").click();
  await page.keyboard.press("Escape");
}

/** Asks for a task by its title and waits for its crewmate's report. Answers the task's key. */
export async function reportedTask(page: Page, title: string, report: string): Promise<string> {
  const input = promptInput(page);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await input.press("Enter");
  return awaitReport(page, title, report);
}

/** Waits for the report of the task with this title. Answers the task's key. */
export async function awaitReport(page: Page, title: string, report: string): Promise<string> {
  const key = await taskKey(page, title);
  const reported = reportLine(page, key).filter({ hasText: report });
  // A start the app refused says why here, where a report that never comes would not.
  const refusal = () =>
    page.evaluate(async (key) => {
      const { tasks } = await window.infinitary.tasks.board();
      return tasks.find((task) => task.key === key)?.startNotice?.reason ?? "no report yet";
    }, key);
  await expect
    .poll(async () => ((await reported.isVisible()) ? report : refusal()), {
      timeout: 4 * 60_000,
    })
    .toBe(report);
  return key;
}
