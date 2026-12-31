import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { panelConsentTitle } from "../../src/core/plugins/consentWords";
import { refusalWords, refusedAtClick } from "../../src/core/plugins/installSources";
import { runbookIndexEntry } from "../../src/core/runbooks/runbooks";
import { runbookAddedLine, runbookConsentTitle } from "../../src/core/runbooks/words";
import * as m from "../../src/shared/i18n/messages.generated";
import { saidLine } from "../../src/shared/i18n/said";
import { runbookManifestSchema } from "../../src/shared/runbooks";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { heroShot, regionShot, regionShotAbove } from "./pictures";
import { promptInput } from "./prompt";
import { latestServedTurn, servedInstructions } from "./providerRequest";
import { feedLine, feedLineOf } from "./rails";
import { ADD_PANEL_PROMPT_MARKER, installPanel } from "./scenarios/installPanel";
import { ADD_RUNBOOK_PROMPT_MARKER, installRunbook } from "./scenarios/installRunbook";
import { settingRow, settingsSection } from "./settings";
import { expectNoCard, shownCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

// Intent: the approved plan INF-10462, part "policy-install-sources"
// (docs/managed-policy.md, "Install sources"): under `allowedInstallSources`
// an add from a place no entry allows is refused before anything is fetched,
// with words naming the key and its entries; an allowed one still asks and
// adds; the Add it click is judged again; and a runbook and a panel added
// earlier whose place the policy no longer allows stop serving, read Blocked
// by your organization with Remove in Settings, and the built-in the runbook
// replaced serves again. Real installer, real policy reader on a policy
// folder, scripted first mate, isolated home.

/** A copy of the bundled Common workflows under another id, as someone would share it. */
function runbookFolder(dir: string, id: string, name: string, extra: Record<string, unknown> = {}) {
  const base = join(process.cwd(), "resources/runbooks");
  const workflows = runbookManifestSchema.parse(
    JSON.parse(readFileSync(join(base, "sequences/runbook.json"), "utf8")),
  );
  const manifest = runbookManifestSchema.parse({
    ...workflows,
    id,
    name,
    author: "Studio",
    version: "1.0.0",
    ...extra,
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "runbook.json"), JSON.stringify(manifest));
  writeFileSync(
    join(dir, workflows.firstmate ?? ""),
    readFileSync(join(base, "sequences", workflows.firstmate ?? ""), "utf8").replace(
      "# Common workflows",
      `# ${name}`,
    ),
  );
  return manifest;
}

async function say(page: Page, words: string): Promise<void> {
  await promptInput(page).fill(words);
  await promptInput(page).press("Enter");
}

function writePolicy(folder: string, entries: string[]): void {
  writeFileSync(
    join(folder, "managed-policy.json"),
    JSON.stringify({ allowedInstallSources: entries }),
  );
}

async function policyEntries(page: Page): Promise<string[]> {
  const policy = await page.evaluate(() => window.infinitary.policy.get());
  return policy.sources.flatMap((source) => source.values.allowedInstallSources ?? []);
}

test("adds runbooks and panels only from places the organization's policy allows, and blocks those added from elsewhere", async () => {
  const root = scratchDir("inf-install-sources-");
  const approved = join(root, "approved");
  const elsewhere = join(root, "elsewhere");
  const studio = runbookFolder(
    join(approved, "studio-workflows"),
    "studio-workflows",
    "Studio workflows",
    {
      replaces: "sequences",
    },
  );
  const outside = runbookFolder(
    join(elsewhere, "outside-workflows"),
    "outside-workflows",
    "Outside workflows",
  );
  const night = runbookFolder(join(approved, "night-shift"), "night-shift", "Night shift");
  const panel = join(approved, "token-meter");
  cpSync(join(process.cwd(), "tests/fixtures/personal-skills/token-watch"), panel, {
    recursive: true,
  });
  const panelManifest = JSON.parse(readFileSync(join(panel, "manifest.json"), "utf8"));
  writeFileSync(
    join(panel, "manifest.json"),
    JSON.stringify({ ...panelManifest, name: "Acme", version: "1.0.0", title: "Token meter" }),
  );
  const policyDir = scratchDir("inf-install-sources-policy-");
  const allowed = `folder:${approved}`;
  writePolicy(policyDir, [allowed]);

  const at = await launchApp({
    withMockProvider: true,
    scenarios: [installRunbook, installPanel],
    env: { INFINITARY_MANAGED_POLICY_DIR: policyDir },
  });
  const { page, userDataDir } = at;
  const plugins = join(userDataDir, "plugins");
  const staging = join(userDataDir, "plugins-staging");
  /** The instructions the first mate was served on its newest turn. */
  const newestInstructions = () =>
    servedInstructions(at.mockProvider?.requestBodies().at(-1) ?? "");
  const toolResults = () =>
    (at.mockProvider?.requestBodies() ?? []).flatMap(
      (body) => latestServedTurn(body)?.toolResults ?? [],
    );
  try {
    await expect.poll(() => policyEntries(page)).toEqual([allowed]);

    await test.step("an add from a place no entry allows is refused before anything is fetched", async () => {
      await say(page, ADD_RUNBOOK_PROMPT_MARKER + join(elsewhere, "outside-workflows"));
      const refusal = `Not added: ${refusalWords([allowed])}`;
      await expect.poll(() => toolResults().some((text) => text.includes(refusal))).toBe(true);
      await waitForFirstmateIdle(page);
      await expectNoCard(page, runbookConsentTitle(outside.name));
      expect(existsSync(join(plugins, outside.id))).toBe(false);
      expect(existsSync(join(staging, outside.id))).toBe(false);
      // No staging folder at all also means nothing was fetched.
      const fetched = existsSync(staging) ? readdirSync(staging) : [];
      expect(fetched.filter((name) => name.startsWith(".fetch-"))).toEqual([]);
    });

    await test.step("an add from inside the allowed folder asks, and Add it adds it", async () => {
      await say(page, ADD_RUNBOOK_PROMPT_MARKER + join(approved, "studio-workflows"));
      await expect(shownCard(page, runbookConsentTitle(studio.name))).toBeVisible();
      await waitForFirstmateIdle(page);
      await pressKey(page.getByRole("button", { name: "Add it", exact: true }), "Enter");
      await expect(
        feedLine(page, runbookAddedLine(studio.name, studio.author ?? "", "Common workflows")),
      ).toBeVisible();
      await waitForFirstmateIdle(page);
      await say(page, "Which runbooks guide you now?");
      await waitForFirstmateIdle(page);
      expect(newestInstructions()).toContain(runbookIndexEntry(studio));

      await say(page, ADD_PANEL_PROMPT_MARKER + panel);
      await expect(shownCard(page, panelConsentTitle("Token meter", "Acme"))).toBeVisible();
      await waitForFirstmateIdle(page);
      await pressKey(page.getByRole("button", { name: "Add it", exact: true }), "Enter");
      await expect(page.locator('[data-side-panel="token-meter"]')).toBeVisible({
        timeout: 30_000,
      });
    });

    await test.step("the Add it click is judged again under the policy it meets", async () => {
      await say(page, ADD_RUNBOOK_PROMPT_MARKER + join(approved, "night-shift"));
      await expect(shownCard(page, runbookConsentTitle(night.name))).toBeVisible();
      await waitForFirstmateIdle(page);
      const moved = `folder:${join(root, "moved")}`;
      writePolicy(policyDir, [moved]);
      await expect.poll(() => policyEntries(page)).toEqual([moved]);
      await pressKey(page.getByRole("button", { name: "Add it", exact: true }), "Enter");
      await expectNoCard(page, runbookConsentTitle(night.name));
      await expect(
        feedLineOf(page, {
          type: "firstmate_note",
          ...saidLine(refusedAtClick(night.name, { entries: [moved] })),
        }),
      ).toBeVisible();
      expect(existsSync(join(plugins, night.id))).toBe(false);
      expect(existsSync(join(staging, night.id))).toBe(false);
    });

    await test.step("a runbook and a panel added earlier from a place no longer allowed stop serving and read Blocked by your organization", async () => {
      await expect(page.locator('[data-side-panel="token-meter"]')).toHaveCount(0);
      await waitForFirstmateIdle(page);
      await say(page, "Which runbooks guide you now?");
      await waitForFirstmateIdle(page);
      expect(newestInstructions()).not.toContain(runbookIndexEntry(studio));
      const workflows = runbookManifestSchema.parse(
        JSON.parse(
          readFileSync(join(process.cwd(), "resources/runbooks/sequences/runbook.json"), "utf8"),
        ),
      );
      expect(newestInstructions()).toContain(runbookIndexEntry(workflows));

      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Runbooks", exact: true }).click();
      const row = settingRow(page, `runbook-${studio.id}`);
      await expect(row.locator("[data-policy-locked-value]")).toHaveText(m.settingsPolicyBlocked());
      await expect(row.locator("[data-policy-line]")).toContainText(
        m.settingsRunbooksBlockedPolicy(),
      );
      await expect(row.getByRole("switch")).toHaveCount(0);
      await expect(settingRow(page, "runbook-sequences").getByRole("switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await regionShotAbove(
        row,
        row.locator("[data-policy-locked]"),
        test.info().outputPath("after-runbooks.png"),
      );

      await page.getByRole("tab", { name: "General", exact: true }).click();
      const panels = settingRow(page, "your-panels");
      const blocked = panels.locator('[data-off-panel="installed:token-meter"]');
      await expect(blocked.locator("[data-off-panel-blocked]")).toHaveText(
        m.settingsPolicyBlocked(),
      );
      await expect(panels.getByRole("switch")).toHaveAttribute("aria-checked", "true");
      await regionShot(panels, test.info().outputPath("after-panels.png"));
      // The panel's row names no policy file, so the hero shows no folder of this run.
      await heroShot(at.app, page, {
        region: panels,
        name: "install-sources-policy",
        dir: test.info().outputPath("hero"),
      });
      const sourcesRow = settingsSection(page, "general").locator(
        '[data-setting="policy-allowedInstallSources"]',
      );
      await expect(sourcesRow).toContainText(
        m.settingsPolicyInstallSourcesOnly({ items: `folder:${join(root, "moved")}` }),
      );
      await regionShotAbove(
        sourcesRow,
        sourcesRow.locator("[data-policy-source]").last(),
        test.info().outputPath("after-policy.png"),
      );
    });

    await test.step("Remove takes each away from the keyboard", async () => {
      const panels = settingRow(page, "your-panels");
      const blocked = panels.locator('[data-off-panel="installed:token-meter"]');
      const removePanel = blocked.locator("[data-panels-remove]");
      await focusOn(removePanel);
      await pressKey(removePanel, "Enter");
      const confirmPanel = blocked.getByRole("button", { name: m.panelRemoveConfirm() });
      await focusOn(confirmPanel);
      await pressKey(confirmPanel, "Enter");
      await expect(blocked).toHaveCount(0);
      expect(existsSync(join(plugins, "token-meter"))).toBe(false);

      await page.getByRole("tab", { name: "Runbooks", exact: true }).click();
      const row = settingRow(page, `runbook-${studio.id}`);
      const remove = row.getByRole("button", {
        name: m.settingsRunbooksRemoveNamed({ name: studio.name }),
      });
      await focusOn(remove);
      await pressKey(remove, "Enter");
      await expect(row.locator("[data-runbook-remove-ask]")).toContainText(
        m.settingsRunbooksRemoveAsk({ name: studio.name }),
      );
      await regionShotAbove(
        row,
        row.locator("[data-policy-locked]"),
        test.info().outputPath("after-runbooks-remove-ask.png"),
      );
      const confirm = row.getByRole("button", {
        name: m.settingsRunbooksRemoveConfirm(),
        exact: true,
      });
      await expect(confirm).toBeFocused();
      await pressKey(confirm, "Enter");
      await expect(row).toHaveCount(0);
      // The row goes at the press; its files leave the disk once the computer has answered.
      await expect.poll(() => existsSync(join(plugins, studio.id))).toBe(false);
      // The captain's answer to the change's review: removing a blocked runbook
      // keeps the built-in that served in its place (docs/runbooks.md, "Adding and removing").
      await expect(settingRow(page, "runbook-sequences").getByRole("switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
  } finally {
    await at.close();
  }
});
