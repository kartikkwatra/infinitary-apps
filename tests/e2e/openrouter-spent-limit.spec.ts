import { expect, type Page, test } from "@playwright/test";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  chatRefusal,
  keyAnswer,
  type OpenRouterStandIn,
  startOpenRouterStandIn,
} from "../helpers/openRouterStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { say } from "./claudeSeat";
import { type LaunchedApp, launchApp } from "./launch";
import { mockProviderOverrideModelsJson } from "./mockModels";
import { type MockProviderServer, SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { windowShot } from "./pictures";
import { activityFrame } from "./rails";
import { shownCard, shownCardFrame } from "./stack";

/**
 * A spending limit the person set at OpenRouter is used up (docs/quota.md,
 * "A limit set at OpenRouter"). OpenRouter answers a 403, which was read as a
 * lost sign-in. The app names the limit, sends nothing while it holds, and
 * goes on by itself at the reset or once the limit was raised there.
 *
 * OpenRouter is a stand-in on 127.0.0.1 built from its documentation, with a
 * made-up key; everything it lets through goes to the mock provider.
 */

const PROVIDER = "openrouter";
const ACCOUNT = "acct_openrouter_limited";
const TITLE = "Count the spare rivets";
/** Long enough to see that nothing is sent while the limit holds. */
const RESETS_IN_MS = 25_000;

let mock: MockProviderServer;
let openRouter: OpenRouterStandIn;
let launched: LaunchedApp | undefined;

test.beforeEach(async () => {
  mock = await startMockProvider();
  openRouter = await startOpenRouterStandIn(mock.port);
});
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await openRouter.close();
  await mock.close();
});

/** The key's $5 limit, all of it spent, and the refusal it brings. */
function spendLimit(resetsAt: number | null): void {
  const resets_at = resetsAt === null ? null : new Date(resetsAt).toISOString();
  openRouter.refusal = chatRefusal(403, "Key limit exceeded. Manage it in your key settings.", {
    limit_source: "openrouter_key_limit",
    limit_usd: 5,
    spend_usd: 5,
    resets_at,
  });
  openRouter.key = keyAnswer({ limit: 5, remaining: 0 }, [
    { scope: "key_limit", limit_usd: 5, spend_usd: 5, resets_at },
  ]);
}

async function launchOnOpenRouter(): Promise<Page> {
  const userDataDir = scratchDir("infinitary-e2e-");
  seedAccountStore(userDataDir, PROVIDER, ACCOUNT);
  seedAccountAuth(userDataDir, PROVIDER, ACCOUNT, {
    [PROVIDER]: { type: "api_key", key: "sk-or-spent-limit" },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: ACCOUNT,
      providerId: PROVIDER,
      kind: "api_key",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-11-20T00:00:00Z"),
    },
  ]);
  launched = await launchApp({
    userDataDir,
    reuseMockProvider: { ...mock, port: openRouter.port },
    modelsJson: (port) => mockProviderOverrideModelsJson(port, PROVIDER),
  });
  return launched.page;
}

const cutOff = (page: Page) =>
  page.evaluate(
    async (id) =>
      (await window.infinitary.accounts.list()).find((account) => account.id === id)?.cutOff,
    ACCOUNT,
  );

const picture = (name: string) => test.info().outputPath(`${name}.png`);

test("a crewmate whose OpenRouter limit is spent waits for the reset, and then goes on by itself", async () => {
  test.setTimeout(4 * 60_000);
  let resetsAt = Number.POSITIVE_INFINITY;
  // The limit runs out as the crewmate's first request arrives.
  openRouter.bills = (body) => {
    if (body.includes(FIRSTMATE_PERSONA) || !body.includes(TITLE)) return false;
    if (resetsAt === Number.POSITIVE_INFINITY) {
      resetsAt = Date.now() + RESETS_IN_MS;
      spendLimit(resetsAt);
    }
    return Date.now() < resetsAt;
  };
  const page = await launchOnOpenRouter();
  await say(page, `${SPAWN_PROMPT_MARKER} ${TITLE}`);
  const crew = () =>
    openRouter.asked.filter(
      ({ body }) => !body.includes(FIRSTMATE_PERSONA) && body.includes(TITLE),
    );
  await expect.poll(() => crew().length, { timeout: 90_000 }).toBeGreaterThan(0);
  await expect
    .poll(() => cutOff(page), { timeout: 15_000 })
    .toMatchObject({ class: "no_headroom", spendingLimit: true, resetsAt });
  const line = activityFrame(page).getByText(/has used up its spending limit at OpenRouter/);
  await expect(line.first()).toBeVisible({ timeout: 10_000 });
  await windowShot(page, picture("crewmate-waits"));
  await expect(page.getByRole("button", { name: /^Sign in/ })).toHaveCount(0);

  await expect
    .poll(() => crew().filter(({ refused }) => !refused).length, { timeout: 90_000 })
    .toBeGreaterThan(0);
  // One refusal was enough: the next request came after the reset, and nothing between.
  expect(crew().filter(({ at }) => at < resetsAt)).toHaveLength(1);
  expect(await cutOff(page)).toBeUndefined();
});

test("a first mate whose OpenRouter limit never resets answers once the limit is raised there", async () => {
  test.setTimeout(3 * 60_000);
  const page = await launchOnOpenRouter();
  spendLimit(null);
  await say(page, "sound the channel");
  const title = m.cardSpendingLimitTitle({ provider: "OpenRouter" });
  await expect(shownCard(page, title)).toBeVisible({ timeout: 45_000 });
  await expect(
    shownCardFrame(page).getByText(m.cardSpendingLimitWaits({ provider: "OpenRouter" })),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sign in/ })).toHaveCount(0);
  await windowShot(page, picture("first-mate-waits"));

  const recheck = page.getByRole("button", { name: "Recheck allowance", exact: true });
  const sent = openRouter.asked.length;
  const read = openRouter.keyReads;
  await recheck.click();
  await expect.poll(() => openRouter.keyReads, { timeout: 30_000 }).toBeGreaterThan(read);
  await expect(recheck).toBeVisible({ timeout: 30_000 });
  expect(openRouter.asked).toHaveLength(sent);
  expect(await cutOff(page)).toMatchObject({ class: "no_headroom", spendingLimit: true });

  openRouter.refusal = undefined;
  openRouter.key = keyAnswer({ limit: 10, remaining: 5 }, [
    { scope: "key_limit", limit_usd: 10, spend_usd: 5, resets_at: null },
  ]);
  await recheck.click();
  await expect
    .poll(
      () =>
        openRouter.asked.some(
          ({ refused, body }) => !refused && body.includes("sound the channel"),
        ),
      { timeout: 45_000 },
    )
    .toBe(true);
  await expect(shownCard(page, title)).toHaveCount(0);
});
