import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { ACTIONS } from "../../src/shared/actions";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATION_RULE_WORDS } from "../../src/shared/integrations";
import type { StandInChanges } from "../helpers/mcpStandIn280";
import { scratchDir } from "../helpers/scratchDirs";
import { RECORDS, toolName } from "../helpers/trackerTools";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * Setting a connection's actions by group (docs/integrations.md, "Group
 * rules"; the request for bulk controls on an MCP server with about 280
 * actions, with a per-action override and destructive actions kept asking).
 *
 * - Promised result: on a 280-tool server, the Reads line's one press sets
 *   its 112 reads Always allowed with one Activity line; the Changes line's
 *   press sets the 112 creates and updates and leaves the 56 deletes the
 *   server marks destructive asking; one action set afterwards keeps its own
 *   rule and the line reads Mixed; a tool the server adds follows its group
 *   unless marked destructive, and keeps it through a press on another
 *   group, and the Changes line says so while its rule stands; a reworded
 *   tool set by a press asks again.
 * - Data: the 280-tool stand-in (`tests/helpers/mcpStandIn280.ts`), run as a
 *   program on this computer over stdio, with a changes file this test
 *   rewrites before asking the app to check the server again.
 * - Completion signal: the rule buttons' drawn state in Settings and
 *   `window.infinitary.tasks.board()`'s Activity operations.
 * - Platform prerequisites: Node running the stand-in from its TypeScript
 *   source; nothing leaves this computer.
 * - Shared resources: none; the app, its folder and the server are this
 *   test's own.
 */

const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn280.ts");
const names = (verb: "list" | "get" | "create" | "update" | "delete") =>
  RECORDS.map((record) => toolName(verb, record));

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
});

test("a group's one press sets its actions, a later action press reads Mixed, and an added tool follows its group", async () => {
  test.setTimeout(240_000);
  const changes = join(scratchDir("infinitary-group-rules-"), "changes.json");
  writeFileSync(changes, "{}");
  const relist = async (id: string, next: StandInChanges) => {
    writeFileSync(changes, JSON.stringify(next));
    await page.evaluate((one) => window.infinitary.integrations.check(one), id);
  };
  launched = await launchApp({});
  const { app, page } = launched;
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidence) await resizeWindow(app, page, { width: 1280, height: 900 });
  const { id } = await page.evaluate(
    (runs) => window.infinitary.integrations.addMcp({ name: "Tracker", runs }),
    `'${process.execPath}' '${STAND_IN}' '${changes}'`,
  );
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const toggle = tab.locator(`[data-integration-toggle="${id}"]`);
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pressKey(toggle, "Enter");
  const groupRule = (effect: string) =>
    tab.locator(`[data-integration-group="${effect}"] [data-integration-group-rule]`);
  const ruleOf = (name: string) =>
    tab.locator(`[data-integration-action="${name}"] [data-integration-rule]`);
  const openGroup = async (effect: string) => {
    const line = tab.locator(`[data-integration-group-toggle="${effect}"]`);
    if ((await line.getAttribute("aria-expanded")) !== "true") await pressKey(line, "Enter");
  };
  const expectRules = async (list: readonly string[], words: string) => {
    for (const name of list) await expect(ruleOf(name), name).toHaveText(words);
  };
  const shot = async (target: Locator, file: string) => {
    if (evidence) await target.screenshot({ path: join(evidence, file) });
  };
  // The Activity operations naming a whole group's press to Always allowed.
  const groupLines = async (effect: "reads" | "changes") => {
    const line = ACTIONS["integration-group-rule"].done({
      id,
      name: "Tracker",
      effect,
      count: 112,
      was: "ask",
      rule: "allow",
    });
    const board = await page.evaluate(() => window.infinitary.tasks.board());
    return board.tasks.filter((task) => task.kind === "operation" && task.title === line);
  };

  await test.step("Reads sets its 112 actions in one press, with one Activity line", async () => {
    await expect(groupRule("reads")).toHaveAttribute("data-integration-group-rule", "ask", {
      timeout: 30_000,
    });
    await pressKey(groupRule("reads"), "Enter");
    await expect(groupRule("reads")).toHaveAttribute("data-integration-group-rule", "allow");
    await openGroup("reads");
    await expectRules([...names("list"), ...names("get")], INTEGRATION_RULE_WORDS.allow);
    await expect(groupRule("changes")).toHaveAttribute("data-integration-group-rule", "ask");
    await expect.poll(async () => (await groupLines("reads")).length).toBe(1);
    await shot(tab.locator(`[data-integration-group="reads"]`), "journey-reads-allowed.png");
  });

  await test.step("Changes sets the 112 creates and updates and leaves the 56 deletes asking", async () => {
    await pressKey(groupRule("changes"), "Enter");
    await expect(groupRule("changes")).toHaveAttribute("data-integration-group-rule", "allow");
    await openGroup("changes");
    await expectRules([...names("create"), ...names("update")], INTEGRATION_RULE_WORDS.allow);
    await expectRules(names("delete"), INTEGRATION_RULE_WORDS.ask);
    await expect(tab.locator("[data-integration-action-destructive]")).toHaveCount(56);
    await expect.poll(async () => (await groupLines("changes")).length).toBe(1);
  });

  await test.step("one action set afterwards keeps its rule, and the line reads Mixed", async () => {
    await pressKey(ruleOf("update_issue"), "Enter");
    await expect(ruleOf("update_issue")).toHaveText(INTEGRATION_RULE_WORDS.ask);
    const mixed = m.settingsIntegrationsGroupMixed({ allowed: "111", count: "112" });
    await expect(groupRule("changes")).toHaveText(mixed);
    await relist(id, {});
    await expect(ruleOf("update_issue")).toHaveText(INTEGRATION_RULE_WORDS.ask);
    await expect(groupRule("changes")).toHaveText(mixed);
    // The captain's answer on the review: the line names the rule a tool the server adds takes.
    const addedLater = m.settingsIntegrationsGroupAddedLater({
      rule: INTEGRATION_RULE_WORDS.allow,
    });
    await expect(tab.locator('[data-integration-group-added-later="changes"]')).toHaveText(
      addedLater,
    );
    await shot(tab.locator(`[data-integration-group="changes"]`), "journey-changes-mixed.png");
  });

  await test.step("a tool the server adds follows its group, unless the server marks it destructive", async () => {
    await relist(id, {
      added: [
        { name: "archive_issue", title: "Archive issue", read: false, destructive: false },
        { name: "purge_issue", title: "Purge issue", read: false, destructive: true },
      ],
    });
    await expect(ruleOf("archive_issue")).toHaveText(INTEGRATION_RULE_WORDS.allow, {
      timeout: 30_000,
    });
    await expect(ruleOf("purge_issue")).toHaveText(INTEGRATION_RULE_WORDS.ask);
    await expect(tab.locator('[data-integration-action-destructive="purge_issue"]')).toBeVisible();
    // A press on another group leaves the added change on its group's rule.
    await pressKey(groupRule("reads"), "Enter");
    await expect(groupRule("reads")).toHaveAttribute("data-integration-group-rule", "ask");
    await expect(ruleOf("archive_issue")).toHaveText(INTEGRATION_RULE_WORDS.allow);
  });

  await test.step("a reworded tool asks again", async () => {
    await relist(id, { reworded: { create_issue: "Creates an issue and notifies its watchers." } });
    await expect(ruleOf("create_issue")).toHaveText(INTEGRATION_RULE_WORDS.ask, {
      timeout: 30_000,
    });
    await expect(ruleOf("create_project")).toHaveText(INTEGRATION_RULE_WORDS.allow);
    await expect(groupRule("changes")).toHaveAttribute("data-integration-group-rule", "mixed");
  });
});
