import { expect, test } from "@playwright/test";
import { CostLimitStore } from "../../src/core/storage/costLimitStore";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { TaskService } from "../../src/core/tasks/taskService";
import {
  COST_LIMIT_WORDS,
  costLimitDescription,
} from "../../src/renderer/src/settings/costLimitWords";
import { PROJECT_COST_WORDS } from "../../src/renderer/src/settings/projectCostWords";
import {
  COST_LIMIT_DEFAULT_USD,
  DEFAULT_COST_LIMIT,
  RECENT_COST_DAYS,
  taskCostWords,
} from "../../src/shared/costLimit";
import * as m from "../../src/shared/i18n/messages.generated";
import type { TaskView } from "../../src/shared/tasks";
import { taskShortTitle } from "../../src/shared/taskTitle";
import { scratchDir } from "../helpers/scratchDirs";
import { pressAllow } from "./allowMenu";
import { launchApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { seedHostedOrigins } from "./projectSeed";
import { projectLine, projectSettings } from "./projects";
import { promptInput } from "./prompt";
import { recordCard, taskKeyLinks, taskKeyPart } from "./rails";
import { readSavedData } from "./savedData";
import { COST_LIMIT_MARKER, COST_LIMIT_REPORT, costLimitCrew } from "./scenarios/costLimit";
import { settingRow } from "./settings";
import { showCard, shownCard } from "./stack";
import { SEEDED_USAGE_TASKS, seedUsageLedger } from "./usage";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * The app's own cost limit in Settings → Intelligence (INF-3112's plan,
 * built by INF-3131; docs/usage.md, "The cost limit"): over a seeded
 * ledger whose dearest task spent $10.50, the row shows the $50 default and
 * that none of the recent tasks would have asked; the captain lowers it to
 * $8 by keys, the row then counts the two tasks that spent that much, and
 * the switch turns the asking off. Each answer is read back from the saved
 * settings.
 */
test("the captain sets the app's cost limit by keys and sees which recent tasks it would ask about", async () => {
  const userDataDir = scratchDir("infinitary-cost-limit-");
  seedUsageLedger(userDataDir);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    const saved = () =>
      readSavedData(userDataDir, (db) => new SettingsStore(db).getTaskCostLimit());
    const recent = (asked: number) => ({
      asked,
      tasks: SEEDED_USAGE_TASKS,
      days: RECENT_COST_DAYS,
    });
    await pressWindowKey(app, ",", ["meta"]);
    const intelligence = page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(intelligence);
    await pressKey(intelligence, "Enter");
    const row = settingRow(page, "cost-limit");
    const toggle = row.getByRole("switch", { name: COST_LIMIT_WORDS.switchLabel });
    const amount = row.getByRole("spinbutton", { name: COST_LIMIT_WORDS.amountLabel });
    await expect(toggle).toBeChecked();
    await expect(amount).toHaveValue(String(COST_LIMIT_DEFAULT_USD));
    await expect(row).toContainText(
      costLimitDescription({ limit: DEFAULT_COST_LIMIT, recent: recent(0) }),
    );

    await focusOn(amount);
    await pressKey(amount, "ControlOrMeta+a");
    await typeInto(amount, "8");
    await pressKey(amount, "Enter");
    await expect(row).toContainText(costLimitDescription({ limit: { usd: 8 }, recent: recent(2) }));
    await expect.poll(saved).toEqual({ usd: 8 });

    await focusOn(toggle);
    await pressKey(toggle, "Space");
    await expect(toggle).not.toBeChecked();
    await expect(amount).toHaveCount(0);
    await expect.poll(saved).toEqual({ none: true });
  } finally {
    await launched.close();
  }
});

/**
 * INF-3112's approved second piece: a project's choice applies to its
 * task records, includes the work under each task, and persists by keys.
 * Uses the same reported-usage ledger as Usage, with its review under the
 * implementation it reviews; no provider, account or external service.
 */
test("the captain sets a project's cost limit by keys and reads family spend in its task record", async () => {
  const userDataDir = scratchDir("infinitary-project-cost-");
  seedUsageLedger(userDataDir);
  const db = openDatabase(userDataDir);
  seedHostedOrigins(db, userDataDir);
  const tasks = new TaskService({ db });
  const parent = tasks.list().find((task) => task.title === "Build command search");
  const review = tasks.list().find((task) => task.title === "Review keyboard changes");
  if (!parent || !review) throw new Error("Usage fixture is missing its implementation or review");
  tasks.setParent(review.id, parent.id, "host");
  const spent = new CostLimitStore(db).familySpend(parent.id);
  db.close();
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    const saved = () =>
      readSavedData(userDataDir, (db) => new CostLimitStore(db).limitOf("project", "repo-fm"));
    await pressWindowKey(app, ",", ["meta"]);
    const projects = page.locator('[role="tab"][id$="-tab-projects"]');
    await focusOn(projects);
    await pressKey(projects, "Enter");
    const expand = projectLine(page, "repo-fm").getByRole("button");
    await focusOn(expand);
    await pressKey(expand, "Enter");
    const project = projectSettings(page, "repo-fm");
    const control = project.locator("[data-project-cost-limit]");
    const follow = control.getByRole("radio", {
      name: PROJECT_COST_WORDS.choices[0].label,
      exact: true,
    });
    const own = control.getByRole("radio", {
      name: PROJECT_COST_WORDS.choices[1].label,
      exact: true,
    });
    const none = control.getByRole("radio", {
      name: PROJECT_COST_WORDS.choices[2].label,
      exact: true,
    });
    await expect(follow).toBeChecked();
    await focusOn(own);
    await pressKey(own, "Space");
    const amount = control.getByRole("spinbutton", { name: PROJECT_COST_WORDS.amount });
    await focusOn(amount);
    await pressKey(amount, "ControlOrMeta+a");
    await typeInto(amount, "75");
    await pressKey(amount, "Enter");
    await expect.poll(saved).toEqual({ usd: 75 });
    await focusOn(none);
    await pressKey(none, "Space");
    await expect.poll(saved).toEqual({ none: true });
    await focusOn(follow);
    await pressKey(follow, "Space");
    await expect.poll(saved).toBeNull();
    // A fresh read supplies the same persisted choice after the tab remounts.
    const usage = page.locator('[role="tab"][id$="-tab-usage"]');
    await focusOn(usage);
    await pressKey(usage, "Enter");
    const taskKey = taskKeyPart(
      taskKeyLinks(page.locator(`[data-usage-task="${parent.key}"]`)),
      "number",
    );
    await focusOn(taskKey);
    await pressKey(taskKey, "Enter");
    const cost = recordCard(page).locator("[data-record-cost]");
    await expect(cost).toContainText(
      taskCostWords({ ...spent, limit: DEFAULT_COST_LIMIT, source: "app" }).amount,
    );
    // The compact strip preserves room for the record's frame. Its complete
    // family/source explanation remains readable from the keyboard (the
    // task-record-height and prepared-card regressions in the cost display).
    await focusOn(cost, { focusVisible: true });
    await expect(page.locator("[data-icon-label]")).toBeVisible();
    await expect(page.locator("[data-icon-label]")).toContainText(
      taskCostWords({ ...spent, limit: DEFAULT_COST_LIMIT, source: "app" }).detail,
    );
    await page.evaluate(() => window.infinitary.settings.setCostLimit({ usd: 100 }));
    await expect(cost).toContainText(
      taskCostWords({ ...spent, limit: { usd: 100 }, source: "app" }).amount,
    );
  } finally {
    await launched.close();
  }
});

/** The stand-in model at $30 a million input tokens, so one 50,000-token response costs $1.50. */
function pricedModelsJson(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  config.providers[MOCK_PROVIDER_ID].models[0].cost = {
    input: 30,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };
  return JSON.stringify(config);
}

/**
 * The spending limit's card with one Allow button (INF-18856's approved plan,
 * part 1; docs/usage.md, "The cost limit"): a crewmate whose first response
 * passes a $1 limit stops, its card starts on $1 more, and No limit for this
 * task, picked from the menu by keys, lifts the limit of that task alone and
 * lets it finish. No account or outside service.
 */
test("a task past its limit goes on with the yes picked from its card's Allow menu", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-cost-card-");
  const provider = await startMockProvider({
    scenarios: [costLimitCrew],
    // The request that sorts the task into a kind quotes its words too, and its cost counts on the task.
    inputTokens: (body) =>
      body.includes(COST_LIMIT_MARKER) && body.includes("You are a crewmate") ? 50_000 : undefined,
  });
  const launched = await launchApp({
    userDataDir,
    reuseMockProvider: provider,
    modelsJson: pricedModelsJson,
  });
  try {
    const { page } = launched;
    await page.evaluate(() => window.infinitary.settings.setCostLimit({ usd: 1 }));
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${COST_LIMIT_MARKER}`);
    await input.press("Enter");
    const asking = () =>
      page.evaluate(async (marker) => {
        const { tasks } = await window.infinitary.tasks.board();
        return tasks.find((row) => row.title.includes(marker));
      }, COST_LIMIT_MARKER);
    await expect.poll(async () => Boolean(await asking()), { timeout: 30_000 }).toBe(true);
    const task = (await asking()) as TaskView;
    const title = m.allowTitleCost({ task: taskShortTitle(task), limit: "$1" });
    const titles = () =>
      page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title));
    await expect.poll(titles, { timeout: 60_000 }).toContain(title);
    await showCard(page, title);
    const card = shownCard(page, title);
    const outcome = () =>
      page.evaluate(
        async (id) => (await window.infinitary.tasks.detail(id))?.outcome ?? "",
        task.id,
      );
    await expect(card.getByRole("button", { name: "Allow $1 more", exact: true })).toBeVisible();
    await expect(card.locator("[data-allow-reach]")).toHaveText(m.allowReachMore({ amount: "$2" }));
    expect(await outcome()).toBe("");

    await pressAllow(card, "no-limit");
    await expect.poll(outcome, { timeout: 60_000 }).toContain(COST_LIMIT_REPORT);
    expect(
      readSavedData(userDataDir, (db) => {
        const store = new CostLimitStore(db);
        return { limit: store.taskLimit(task.id)?.limit, hold: store.hold(task.id) };
      }),
    ).toEqual({ limit: { none: true }, hold: undefined });
    await expect(card).toHaveCount(0);
  } finally {
    await launched.close();
    await provider.close();
  }
});
