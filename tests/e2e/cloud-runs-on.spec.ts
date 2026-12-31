import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import type { TaskView } from "../../src/shared/tasks";
import { type KeyedService, keyedService } from "../helpers/keyedServices";
import { scratchDir } from "../helpers/scratchDirs";
import { cloudRow, fromCloudMenu, openE2bForm, typeE2bKey } from "./cloudAccounts";
import { seedRepo } from "./githubStub";
import type { LaunchedApp } from "./launch";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { hideRecord, openRecord, openRecordMore, recordAttention, recordFact } from "./rails";
import { buildMenu } from "./scenarios/buildMenu";
import { CLOUD_TASK_MARKER, cloudTask, planIn } from "./scenarios/cloudRunsOn";
import {
  PLAN_CRITIQUE_APPROVE,
  PLAN_CRITIQUE_CARD_TITLE,
  PLAN_CRITIQUE_MARKER,
  PLAN_CRITIQUE_PARTS,
} from "./scenarios/planCritique";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { expectNoCard, shownCard, shownCardFrame } from "./stack";
import { runFromSearch } from "./windowKeys";

/**
 * One task sent to a cloud sandbox by Runs on (docs/helper.md, "A task's own
 * Runs on"). INF-24121's approved plan: "Before a project's code first goes to
 * a provider account, a card with a host-held Allow asks, saying that it
 * covers the project's later tasks, the monthly limit and about how many tasks
 * that is; its other choice runs the task on a computer", "A named sandbox
 * that cannot take the task makes it wait and say why in Runs on's own words,
 * never run elsewhere", and "The approval menu's Computer row offers it".
 *
 * Real: the app, the cards, the start, the records. E2B is a local server that
 * takes one key and makes no machine, and the models are the mock provider's;
 * work in a machine is `tests/containers/cloud-task.spec.ts`'s.
 */

const KEY = "e2b_invented-key-for-the-journey";
const PROJECT = "meterlab";
const ASK = m.cardCloudAskTitle({ project: PROJECT, provider: "E2B" });

let stand: KeyedService;
let launched: LaunchedApp;
test.beforeEach(async () => {
  stand = await keyedService("e2b", KEY);
  const userDataDir = scratchDir("infinitary-cloud-runs-on-");
  const { repoDir: path } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path,
    name: PROJECT,
    setupKind: "clone",
    origin: null,
    runsOn: null,
    delivery: "local-only",
  });
  db.close();
  launched = await launchSecrets({
    scenarios: [cloudTask, planIn("repo-meterlab"), buildMenu],
    userDataDir,
    env: { INFINITARY_CLOUD_SANDBOX_URL: stand.url },
  });
});
test.afterEach(async () => {
  await launched.close();
  await stand.close();
});

const taskOf = (page: Page, title: string): Promise<TaskView | undefined> =>
  page.evaluate(
    async (title) =>
      (await window.infinitary.tasks.board()).tasks.find((task) => task.title.includes(title)),
    title,
  );
const say = async (page: Page, words: string) => {
  const input = promptInput(page);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(words);
  await input.press("Enter");
};
const press = (page: Page, card: string, button: string) =>
  shownCard(page, card).getByRole("button", { name: button, exact: true }).click();
const connect = async ({ app, page }: LaunchedApp) => {
  await typeE2bKey(await openE2bForm(app, page), KEY);
  await expect(cloudRow(page, "e2b")).toBeVisible();
  await page.keyboard.press("Escape");
};
const pause = async ({ app, page }: LaunchedApp) => {
  await runFromSearch(app, page, "settings.integrations");
  await fromCloudMenu(page, "E2B", m.settingsMenuPaused());
  // The menu stays open on its checkbox, so the first Escape closes it and the second Settings.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settingsSection(page, "integrations")).toBeHidden();
};
/** Every request but the reads the app makes to see that a key works. */
const changesAtProvider = () => stand.asked.filter(({ method }) => method !== "GET");

test("a task named for a cloud sandbox waits for a yes, says why while it cannot go, and runs on a computer only when told to", async () => {
  const { page } = launched;
  await connect(launched);
  const title = `Repair links in the ${PROJECT} docs`;
  await say(page, `${CLOUD_TASK_MARKER} ${title}`);

  await test.step("the card names the project, the account, its later tasks, the limit and about how many tasks that is", async () => {
    await expect(shownCard(page, ASK)).toBeVisible({ timeout: 60_000 });
    const body = shownCardFrame(page).locator("body");
    await expect(body).toContainText(m.cardCloudAskTask({ task: title }));
    await expect(body).toContainText(m.cardCloudAskCovers());
    await expect(body).toContainText(m.cardCloudAskLimit({ limit: "$10", tasks: "200" }));
  });
  const task = (await taskOf(page, title)) as TaskView;

  await test.step("a pause takes the question away, and Details says what the task waits for", async () => {
    await pause(launched);
    await expectNoCard(page, ASK);
    await openRecord(page, task.key, task.id);
    await expect(recordAttention(page)).toContainText(m.placeCloudPausedWait({ provider: "E2B" }));
    await openRecordMore(page);
    await expect(recordFact(page, "runs-on")).toContainText(m.recordRunsOnCloud());
    expect((await taskOf(page, title))?.status).toBe("open");
    await hideRecord(page).click();
    await pause(launched);
  });

  await test.step("the other choice starts it on this computer, with no yes given and nothing sent", async () => {
    await expect(shownCard(page, ASK)).toBeVisible();
    await press(page, ASK, m.cardCloudAskComputer());
    await expectNoCard(page, ASK);
    await expect
      .poll(async () => (await taskOf(page, title))?.status, { timeout: 60_000 })
      .not.toBe("open");
    const { integrations } = await page.evaluate(() => window.infinitary.integrations.list());
    expect(integrations.find(({ id }) => id === "e2b")?.cloud?.allowed).toEqual([]);
    expect(changesAtProvider()).toEqual([]);
  });
});

test("the approval menu offers a cloud sandbox once an account is connected, and its builds wait there", async () => {
  const { page } = launched;
  await say(page, `${PLAN_CRITIQUE_MARKER} ${PROJECT} first paint`);
  const plan = shownCard(page, PLAN_CRITIQUE_CARD_TITLE);
  await expect(plan).toBeVisible({ timeout: 60_000 });
  const menu = page.getByRole("menu");
  const row = page.locator('[data-menu-item="computer"]');
  const open = () => plan.locator("[data-build-menu]").click();

  await open();
  await expect(page.locator('[data-menu-item="model"]')).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await connect(launched);
  await open();
  await row.hover();
  await page
    .locator('[data-menu-item="computer:cloud"]')
    .filter({ hasText: m.recordRunsOnCloud() })
    .click();
  await expect(menu).toHaveCount(0);
  await press(page, PLAN_CRITIQUE_CARD_TITLE, PLAN_CRITIQUE_APPROVE);

  await expect(shownCard(page, ASK)).toBeVisible({ timeout: 60_000 });
  for (const { title } of PLAN_CRITIQUE_PARTS) {
    const { id } = (await taskOf(page, title)) as TaskView;
    const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), id);
    expect(detail, title).toMatchObject({
      status: "open",
      runsOn: { label: m.recordRunsOnCloud(), source: "task" },
    });
  }
  expect(changesAtProvider()).toEqual([]);
});
