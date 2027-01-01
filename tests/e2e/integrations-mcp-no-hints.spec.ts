import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { sentenceCase } from "@shared/sentenceCase";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATIONS_MCP_WORDS } from "../../src/shared/integrations";
import { serveSignInNotes } from "../helpers/mcpSignInStandIn";
import { SAMPLE_NOTES } from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import type { LaunchedApp } from "./launch";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch, typeInto, untilFocused } from "./windowKeys";

/**
 * MCP servers that send no cache hints, in the built window (#2548: a server
 * on protocol revision 2026-07-28 that leaves `ttlMs` and `cacheScope` out of
 * its lists could not be added, and a saved one stopped working).
 *
 * - Promised result: by keys alone, Connect adds such a server after its
 *   sign-in, a server saved on the 2025 revision stays connected through
 *   Check now once it moves, and a program on this computer that writes a
 *   line as it starts is added.
 * - Data: the stand-in notes server, twice behind its stand-in sign-in and
 *   once over stdio, with `noHints` in its book.
 * - Completion signal: each row reads connected with its tools listed, and
 *   neither sign-in revoked a key.
 * - Platform prerequisites: Node running the stand-in from its TypeScript
 *   source; nothing leaves this computer.
 * - Shared resources: none; the app, its folder and the servers are this
 *   test's own.
 */

const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");

let launched: LaunchedApp | undefined;
const ends: (() => Promise<void>)[] = [];

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  for (const end of ends.splice(0)) await end();
});

test("MCP servers that send no cache hints are added and stay connected", async () => {
  const fresh = await serveSignInNotes("modern", {}, { noHints: true });
  ends.push(fresh.close);
  const moving = await serveSignInNotes("legacy");
  ends.push(moving.close);
  const notes = join(scratchDir("infinitary-mcp-no-hints-"), "notes.json");
  writeFileSync(
    notes,
    JSON.stringify({ notes: SAMPLE_NOTES, noHints: true, says: "Notes server ready on stdio" }),
  );

  launched = await launchSecrets({});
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
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const row = (id: string) => tab.locator(`[data-integration-row="${id}"]`);

  const connect = async (name: string, runs: string) => {
    await pressKey(tab.locator('[data-integration-add="mcp"] button'), "Enter");
    const form = tab.locator("[data-integration-mcp-form]");
    const nameField = form.getByLabel(INTEGRATIONS_MCP_WORDS.name);
    await untilFocused(nameField);
    await typeInto(nameField, name);
    await pressKey(nameField, "Tab");
    const runsField = form.getByLabel(INTEGRATIONS_MCP_WORDS.runs);
    await untilFocused(runsField);
    await typeInto(runsField, runs, { insert: true });
    await pressKey(runsField, "Enter");
  };
  const working = async (id: string) => {
    await expect(row(id)).toHaveAttribute("data-integration-state", "ok", { timeout: 30_000 });
    await expect(row(id)).toContainText(sentenceCase(INTEGRATIONS_MCP_WORDS.connected));
    await expect(
      tab.locator(`[data-integration-actions="${id}"] [data-integration-action="list_notes"]`),
    ).toBeVisible();
  };

  await test.step("a server with a sign-in is added on the first Connect", async () => {
    await connect("Notes", fresh.url);
    await expect.poll(async () => (await opened()).length, { timeout: 30_000 }).toBe(1);
    await fresh.browse((await opened())[0] ?? "");
    await working("mcp-notes");
    expect(fresh.revoked).toEqual([]);
  });

  await test.step("a saved server that moves to the new revision stays connected", async () => {
    await connect("Team notes", moving.url);
    await expect.poll(async () => (await opened()).length, { timeout: 30_000 }).toBe(2);
    await moving.browse((await opened())[1] ?? "");
    await working("mcp-team-notes");

    moving.notes.era = "modern";
    moving.notes.book.noHints = true;
    const label = m.settingsIntegrationsActionsLabel({ name: "Team notes" });
    await pressKey(row("mcp-team-notes").getByRole("button", { name: label }), "Enter");
    await pressKey(
      page
        .getByRole("menu", { name: label })
        .getByRole("menuitem", { name: m.settingsIntegrationsCheckNow() }),
      "Enter",
    );
    // The row reads connected before the press's check ends too; this one answers once it is settled.
    const checked = await page.evaluate(() =>
      window.infinitary.integrations.check("mcp-team-notes"),
    );
    expect(checked.integrations.find((one) => one.id === "mcp-team-notes")?.health).toBe("ok");
    await working("mcp-team-notes");
    expect(moving.revoked).toEqual([]);
  });

  await test.step("a program on this computer that writes a line as it starts is added", async () => {
    await connect("Local notes", `'${process.execPath}' '${STAND_IN}' stdio modern '${notes}'`);
    await working("mcp-local-notes");
  });
});
