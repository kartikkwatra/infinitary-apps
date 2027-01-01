import { expect, type Page, test } from "@playwright/test";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { budgetWords } from "../../src/shared/budgetWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { gitIdentityHome } from "./homeFixtures";
import { launchApp } from "./launch";
import { mockProviderOverrideModelsJson } from "./mockModels";
import { type Scenario, SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { isTaskRequest, sinceLastUser } from "./providerRequest";
import { taskKey } from "./rails";
import { readSavedData } from "./savedData";
import { shownCard, shownCardFrame } from "./stack";

/**
 * A spending budget stops the spending (outside issue #3155; docs/quota.md,
 * "A spending budget"): a crewmate and the first mate share one OpenRouter
 * account with a budget. The reply that spends it holds the account with no
 * allowance refresh in between, the first mate's card names the budget and
 * offers no other try, and a raised budget carries the turn on.
 *
 * The provider is the stand-in every journey uses; its replies report the
 * tokens that price each of the crewmate's requests at $0.20.
 */

const ACCOUNT = "acct_openrouter_budget";
const MODEL = "openrouter/~openai/gpt-sol-latest";
const TITLE = "rivet budget audit";
const QUESTION = "how is the rivet audit going?";
/** At the model's $2 per million input tokens. */
const REPLY_TOKENS = 100_000;
/** The fifth reply spends it: $0.80 is under and $1.00 is over, with room for the first mate's cents. */
const BUDGET = "0.9";
const REPLIES_TO_SPEND_IT = 5;
/** The turn has this many commands left to run past the budget when nothing stops it. */
const LONG_TURN = 12;

const crewTurn = (body: string) =>
  !body.includes(FIRSTMATE_PERSONA) && body.includes('"tools"') && isTaskRequest(body, TITLE);

const longTurn: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !crewTurn(body)) return undefined;
    const { results } = sinceLastUser(body);
    return results.length < LONG_TURN
      ? { calls: [{ name: "bash", args: { command: `sleep 1; echo rivet ${results.length}` } }] }
      : { text: "Counted every rivet." };
  };

/** Both the crew and the first mate run on the one priced model. */
async function onlyModel(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        async (wanted) =>
          (await window.infinitary.models.slots()).models.some(
            (model) => `${model.provider}/${model.id}` === wanted,
          ),
        MODEL,
      ),
    )
    .toBe(true);
  await page.evaluate(async (wanted) => {
    const { models, settings } = window.infinitary;
    for (const model of (await models.slots()).models)
      for (const slot of model.slots)
        await models.setSlotMembership(`${model.provider}/${model.id}`, slot, false);
    for (const slot of ["low", "medium", "high"] as const)
      await models.setSlotMembership(wanted, slot, true);
    const [provider = "", ...id] = wanted.split("/");
    await settings.setFirstmateModel({ provider, id: id.join("/") });
  }, MODEL);
}

async function saveBudget(page: Page, usd: string): Promise<void> {
  const sheet = page.locator(`[data-budget-sheet="${ACCOUNT}"]`);
  await sheet.locator(`[data-budget-amount="${ACCOUNT}"]`).fill(usd);
  await sheet.locator("[data-budget-period]").selectOption("month");
  await sheet.locator('[data-budget-action="save"]').click();
  await expect(sheet).toHaveCount(0);
}

test("the reply that spends a budget stops the account's work until the budget is raised", async () => {
  test.setTimeout(4 * 60_000);
  const mock = await startMockProvider({
    scenarios: [longTurn],
    inputTokens: (body) => (crewTurn(body) ? REPLY_TOKENS : undefined),
  });
  const paid: string[] = [];
  const asked: string[] = [];
  mock.recordRequests((body) => {
    if (crewTurn(body)) paid.push(body);
    else if (body.includes(FIRSTMATE_PERSONA)) asked.push(body);
  });
  const userDataDir = scratchDir("infinitary-budget-");
  seedAccountStore(userDataDir, "openrouter", ACCOUNT);
  seedAccountAuth(userDataDir, "openrouter", ACCOUNT, {
    openrouter: { type: "api_key", key: "stand-in-key" },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: ACCOUNT,
      providerId: "openrouter",
      kind: "api_key",
      label: "Team key",
      enabled: true,
      createdAt: Date.parse("2026-11-20T00:00:00Z"),
    },
  ]);
  const launched = await launchApp({
    userDataDir,
    reuseMockProvider: mock,
    modelsJson: (port) => mockProviderOverrideModelsJson(port, "openrouter"),
    prepareHome: gitIdentityHome("Rivet", "rivet@localhost"),
  });
  try {
    const { page } = launched;
    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await onlyModel(page);

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Intelligence", exact: true }).click();
    const row = page.locator(`[data-account-row="${ACCOUNT}"]`);
    await row.locator('button[aria-haspopup="menu"]').first().click();
    await page.locator('[data-menu-item="budget"]').click();
    await saveBudget(page, BUDGET);
    await page.getByRole("button", { name: "Back", exact: true }).click();

    await input.fill(`${SPAWN_PROMPT_MARKER} ${TITLE}`);
    await input.press("Enter");
    await taskKey(page, TITLE);
    const posture = () =>
      page.evaluate(
        async (title) =>
          (await window.infinitary.tasks.board()).tasks.find((task) => task.title === title)
            ?.workPosture,
        TITLE,
      );
    await expect
      .poll(async () => (await posture())?.hold, { timeout: 90_000 })
      .toMatchObject({ class: "no_headroom", budget: { usd: 0.9, period: "month" } });
    await expect.poll(async () => (await posture())?.state).toBe("paused");
    expect(paid).toHaveLength(REPLIES_TO_SPEND_IT);

    const button = (name: string) =>
      page.locator("[data-card-layer]").getByRole("button", { name, exact: true });
    const answered = asked.length;
    await input.fill(QUESTION);
    await input.press("Enter");
    await expect(shownCard(page, m.cardBudgetSpentTitle())).toBeVisible({ timeout: 30_000 });
    await expect(shownCardFrame(page).locator("body")).toContainText(
      budgetWords({ usd: Number(BUDGET), period: "month" }),
    );
    await expect(button(m.cardBudgetWait())).toBeVisible();
    await expect(button("Try OpenRouter again")).toHaveCount(0);
    expect(asked).toHaveLength(answered);
    expect(paid).toHaveLength(REPLIES_TO_SPEND_IT);

    await button(m.cardBudgetRaise()).click();
    await saveBudget(page, "50");
    // The stopped turn goes on to its last words, and the kept question is answered.
    await expect.poll(() => paid.length, { timeout: 90_000 }).toBeGreaterThan(REPLIES_TO_SPEND_IT);
    await expect
      .poll(() => asked.slice(answered).some((body) => body.includes(QUESTION)), {
        timeout: 60_000,
      })
      .toBe(true);

    const recorded = readSavedData(launched.userDataDir, (db) =>
      db.prepare("SELECT title FROM tasks WHERE kind = 'operation' ORDER BY rowid").pluck().all(),
    ) as string[];
    expect(recorded.filter((title) => title.includes("Team key budget"))).toEqual([
      expect.stringContaining("Team key budget $0.90 per month"),
      expect.stringContaining("Team key budget $50 per month"),
    ]);
  } finally {
    await launched.close();
    await mock.close();
  }
});
