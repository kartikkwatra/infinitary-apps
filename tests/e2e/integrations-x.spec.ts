import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { sentenceCase } from "@shared/sentenceCase";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  GOOGLE_DATA_KEPT,
  INTEGRATIONS_BROWSER_SIGN_IN_WORDS,
  INTEGRATIONS_MCP_WORDS,
  mcpOwnAppReturn,
} from "../../src/shared/integrations";
import { SAVED_OUTSIDE_DATA_WORDS } from "../../src/shared/savedOutsideData";
import {
  X_CONNECTED_APPS_PAGE,
  X_CONSOLE_PAGE,
  X_CONTENT,
  X_DATA_KEPT_DAYS,
  X_MCP_ADDRESS,
  X_NAME,
  X_SCOPES,
} from "../../src/shared/x";
import { scratchDir } from "../helpers/scratchDirs";
import { serveX } from "../helpers/xStandIn";
import { handoverCard, leaveSettings, offeredCard } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import type { LaunchedApp } from "./launch";
import { APP_CATALOG_PROMPT_MARKER } from "./mockProvider";
import { X_SEARCH_MARKER, xSearch } from "./scenarios/xSearch";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { focusOn, pressKey, runFromSearch, typeInto, untilFocused } from "./windowKeys";

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

/**
 * X through the person's own X app (docs/integrations.md, "X"; the approved
 * X plan: an X chip beside Slack's opens a setup that works from the
 * keyboard, the row names the @handle and offers only the plan's tools,
 * spent credits show on the row, removal says to remove the app's access in
 * X, and the first mate's offer opens the setup with nothing started).
 *
 * - Promised result: the X chip opens the setup; its button opens X's
 *   developer console; the Client ID typed by keys and Connect sign in with
 *   that app and only the row's scopes; the row keeps X's address, shows the
 *   @handle and offers only the plan's tools; a search the first mate makes
 *   while X's credits are spent puts the credits line on the row; the first
 *   mate's card for a second account opens the setup by that name with the
 *   kept app offered and nothing started; Settings → Integrations' Data
 *   section shows a delete row for X content beside Google's, and X's row
 *   deletes the X content the search saved while Google's row deletes
 *   nothing of it; removing the row leaves the note that opens X's
 *   connected apps.
 * - Data: the stand-in X (`tests/helpers/xStandIn.ts`), reached in X's
 *   address's place through `INFINITARY_X_URL`, behind a sign-in that knows
 *   one Native App returning to the fixed address, its token address on
 *   another host.
 * - Completion signal: the row's account, actions and credits line, the
 *   stand-in's record of that one app and one lasting key, each Data row's
 *   answer (Google's "Nothing left to delete.", X's one conversation), and
 *   the opened pages the window recorded.
 * - Platform prerequisites: the fixed return port free on this computer;
 *   the system browser is a recorder, and the test follows the page itself.
 * - Shared resources: the fixed return port, for the sign-in's few seconds.
 */
test("X connects through the person's own app from its setup by keys, and its row tells credits and removal", async () => {
  const userDataDir = scratchDir("infinitary-x-");
  const clientId = "TjBxV2Y3ZkRrM2pMaHNKcWVYcGo6MTpjaQ";
  const x = await serveX({ id: clientId, redirect: mcpOwnAppReturn() });
  try {
    launched = await launchSecrets({
      userDataDir,
      withMockProvider: true,
      scenarios: [xSearch],
      env: { INFINITARY_X_URL: x.notes.url },
    });
    const { app, page } = launched;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const opened = () =>
      app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);
    const tab = settingsSection(page, "integrations");
    const setup = tab.locator("[data-integration-x-setup]");
    const row = tab.locator('[data-integration-row="mcp-x"]');

    await test.step("the X chip opens the setup, which states X's prices and rules before Connect, and whose button opens X's developer console", async () => {
      await runFromSearch(app, page, "settings.integrations");
      await pressKey(tab.locator("[data-integration-x]"), "Enter");
      await untilFocused(setup);
      // The approved X plan: the credits step names X's price for a post read, a post and a post with a link.
      for (const price of ["$0.005", "$0.015", "$0.20"]) await expect(setup).toContainText(price);
      await expect(setup.locator("[data-integration-x-rules]")).toHaveText(
        m.integrationsXSetupRules(),
      );
      await expect(setup.locator("[data-integration-x-training]")).toHaveText(
        m.integrationsXSetupTraining(),
      );
      await expect(setup.locator("[data-integration-x-return]")).toHaveText(mcpOwnAppReturn());
      // No X row yet, so nothing kept is offered.
      await expect(setup.locator("[data-integration-x-kept]")).toHaveCount(0);
      await pressKey(setup, "Tab");
      const openPage = setup.getByRole("button", {
        name: m.integrationsXSetupOpenPage(),
        exact: true,
      });
      await untilFocused(openPage);
      await pressKey(openPage, "Enter");
      await expect.poll(opened).toEqual([X_CONSOLE_PAGE]);
    });

    await test.step("the Client ID typed by keys and Connect sign in with that app and the row's scopes", async () => {
      const idField = setup.getByLabel(m.integrationsXSetupClientId(), { exact: true });
      await focusOn(idField);
      await typeInto(idField, clientId);
      await expect(setup.getByLabel(m.integrationsSlackSetupName(), { exact: true })).toHaveValue(
        X_NAME,
      );
      await pressKey(idField, "Enter");
      await expect(tab.locator(`[data-integration-mcp-signing-in="${X_NAME}"]`)).toContainText(
        INTEGRATIONS_BROWSER_SIGN_IN_WORDS.waiting(X_NAME),
        { timeout: 30_000 },
      );
      await expect.poll(async () => (await opened()).length).toBe(2);
      const signInPage = (await opened())[1] ?? "";
      const asked = new URL(signInPage);
      expect(asked.searchParams.get("client_id")).toBe(clientId);
      expect(asked.searchParams.get("redirect_uri")).toBe(mcpOwnAppReturn());
      expect((asked.searchParams.get("scope") ?? "").split(" ").sort()).toEqual(
        [...X_SCOPES].sort(),
      );
      expect(await x.browse(signInPage)).toContain(
        m.integrationsSignInPageSignedIn({ name: X_NAME }),
      );
    });

    await test.step("the row keeps X's address, names the @handle and offers only the plan's tools", async () => {
      await expect(row).toContainText(sentenceCase(INTEGRATIONS_MCP_WORDS.connected), {
        timeout: 30_000,
      });
      await expect(row).toContainText("@standin_person");
      expect([...x.clients.keys()]).toEqual([clientId]);
      expect(x.lasting.size).toBe(1);
      expect(x.tokenHosts).toEqual([new URL(x.tokenAddress).host]);
      const view = await page.evaluate(() => window.infinitary.integrations.list());
      const xRow = view.integrations.find((entry) => entry.id === "mcp-x");
      expect(xRow?.runs).toBe(X_MCP_ADDRESS);
      expect(xRow?.account).toBe("@standin_person");
      expect(Object.fromEntries(xRow?.actions.map((a) => [a.name, a.effect]) ?? [])).toEqual({
        search_posts_all: "reads",
        get_posts_by_id: "reads",
        get_users_me: "reads",
        get_users_mentions: "reads",
        create_posts: "sends",
      });
      const written = ["mcp.json", "mcp-sign-ins.json", "mcp-sign-in-accounts.json"]
        .map((file) => readFileSync(join(userDataDir, "integrations", file), "utf8"))
        .join("\n");
      for (const key of [...x.lasting, ...x.access]) expect(written).not.toContain(key);
    });

    await test.step("a search while X's credits are spent puts the credits line on the row", async () => {
      await page.evaluate(() =>
        window.infinitary.integrations.rule("mcp-x", "search_posts_all", true),
      );
      x.notes.creditsGone = "tool";
      await leaveSettings(page);
      await askFirstmate(page, X_SEARCH_MARKER);
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.infinitary.integrations.list())).integrations.find(
              (entry) => entry.id === "mcp-x",
            )?.outOfCredits,
          { timeout: 60_000 },
        )
        .toBe(true);
      await runFromSearch(app, page, "settings.integrations");
      const line = tab.locator('[data-integration-out-of-credits="mcp-x"]');
      await expect(line).toContainText(m.integrationsXOutOfCredits());
      const before = (await opened()).length;
      await pressKey(line.getByRole("button", { name: m.integrationsXSetupOpenPage() }), "Enter");
      await expect.poll(async () => (await opened()).slice(before)).toEqual([X_CONSOLE_PAGE]);
      x.notes.creditsGone = false;
    });

    // The captain's ruling on this change: Google's delete and X's are separate.
    await test.step("the Data section deletes X content on its own row, and Google's row leaves it", async () => {
      await leaveSettings(page);
      await askFirstmate(page, X_SEARCH_MARKER);
      await runFromSearch(app, page, "settings.integrations");
      const data = tab.locator("[data-integrations-data]");
      const rows = data.locator('[data-setting="delete-outside-data"]');
      const google = rows.filter({ hasText: SAVED_OUTSIDE_DATA_WORDS.title([GOOGLE_DATA_KEPT]) });
      const xData = rows.filter({
        hasText: SAVED_OUTSIDE_DATA_WORDS.title([{ days: X_DATA_KEPT_DAYS, what: X_CONTENT }]),
      });
      await expect(rows).toHaveCount(2);
      const remove = async (row: typeof rows) => {
        await pressKey(
          row.getByRole("button", { name: SAVED_OUTSIDE_DATA_WORDS.delete, exact: true }),
          "Enter",
        );
        await pressKey(
          row.getByRole("button", { name: SAVED_OUTSIDE_DATA_WORDS.confirm, exact: true }),
          "Enter",
        );
      };
      // The first mate's conversation holds X's search answer and nothing from Google.
      await remove(google);
      await expect(google).toContainText(
        SAVED_OUTSIDE_DATA_WORDS.done({ conversations: 0, waiting: 0 }),
      );
      await remove(xData);
      await expect(xData).toContainText(
        SAVED_OUTSIDE_DATA_WORDS.done({ conversations: 1, waiting: 0 }),
      );
    });

    await test.step("the first mate's card for a second account opens the setup by its name, the kept app offered and nothing started", async () => {
      const value = { kind: "mcp", name: "X work", runs: X_MCP_ADDRESS };
      const current = await page.evaluate(() => window.infinitary.integrations.list());
      const offer = offeredCard("integration-add", value, current);
      await leaveSettings(page);
      await askFirstmate(
        page,
        APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action: "integration-add", value }),
      );
      const card = await handoverCard(page, offer);
      const before = (await opened()).length;
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      await expect(setup.getByLabel(m.integrationsSlackSetupName(), { exact: true })).toHaveValue(
        "X work",
      );
      await expect(
        setup.getByRole("radio", { name: m.integrationsXSetupReuse({ name: X_NAME }) }),
      ).toBeChecked();
      await expect(setup.getByLabel(m.integrationsXSetupClientId(), { exact: true })).toHaveCount(
        0,
      );
      await expect(tab.locator("[data-integration-mcp-form]")).toHaveCount(0);
      await expect(tab.locator("[data-integration-mcp-signing-in]")).toHaveCount(0);
      expect((await opened()).length).toBe(before);
      await pressKey(
        setup.getByRole("button", { name: m.integrationsSignInCancel(), exact: true }),
        "Enter",
      );
    });

    await test.step("removing the row says to remove the app's access in X, and opens X's connected apps", async () => {
      const label = m.settingsIntegrationsActionsLabel({ name: X_NAME });
      await pressKey(row.getByRole("button", { name: label }), "Enter");
      const remove = page
        .getByRole("menu", { name: label })
        .getByRole("menuitem", { name: INTEGRATIONS_MCP_WORDS.remove });
      await pressKey(remove, "Enter");
      await expect(row).toHaveCount(0);
      const note = tab.locator("[data-integration-x-removed]");
      await expect(note).toContainText(m.integrationsXRemoved());
      const before = (await opened()).length;
      await pressKey(
        note.getByRole("button", { name: m.integrationsXOpenConnectedApps() }),
        "Enter",
      );
      await expect
        .poll(async () => (await opened()).slice(before))
        .toEqual([X_CONNECTED_APPS_PAGE]);
    });
  } finally {
    await launched?.close();
    launched = undefined;
    await x.close();
  }
});
