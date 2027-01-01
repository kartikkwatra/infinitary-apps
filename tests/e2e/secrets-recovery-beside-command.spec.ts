import { existsSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, test } from "@playwright/test";
import { SECRETS_RECOVERY_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { endCommands, run, runEnv } from "./commandRun";
import { launchApp } from "./launch";
import { secretsArea, secretsEntry, secretsStatus } from "./secretsHarness";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * Outside issue #2132: Settings → Secrets' Save encrypted backup and Restore
 * from backup open file pickers when the first mate runs in `<app> run` and
 * the window is opened beside it, as the installed app does when it starts
 * that run (docs/run.md, "What only a window can do"). The run has no window,
 * so the window's own program shows the pickers and sends back only the paths;
 * the run writes and reads the files (docs/secrets.md, "Recovery boundary").
 * The window's Electron dialogs are recorders that choose scratch files, since
 * no person answers a real picker here. Data: one stand-in secret. Shared
 * resources: the run's disposable custody and confirmation (`secretsEntry`),
 * one command and its window on their own loopback port.
 */

test.afterEach(endCommands);

const LABEL = "Deploy token";
const TOKEN = "beside-run-recovery-not-a-real-value";

type Recorded = { call: "save" | "open"; title: string | undefined; overWindow: boolean };
type WindowGlobal = typeof globalThis & { recoveryDialogs: Recorded[] };

test("beside a command, Save encrypted backup and Restore from backup use the window's file pickers", async () => {
  test.setTimeout(300_000);
  const userDataDir = scratchDir("infinitary-recovery-beside-");
  const chosen = scratchDir("infinitary-recovery-beside-files-");
  const ran = run(await runEnv(userDataDir), [], [], await secretsEntry({ run: true }));
  await ran.started();
  const opened = await launchApp({ userDataDir });
  try {
    const { app, page } = opened;
    await app.evaluate(
      ({ dialog }, { folder, sep }) => {
        const calls: Recorded[] = [];
        (globalThis as WindowGlobal).recoveryDialogs = calls;
        // The hermetic launcher's window is hidden, so a parent that is a live window is the proof.
        const over = (window: unknown) =>
          !!window && !(window as { isDestroyed: () => boolean }).isDestroyed();
        dialog.showSaveDialog = (async (
          window: unknown,
          options: { title?: string; defaultPath?: string },
        ) => {
          calls.push({ call: "save", title: options.title, overWindow: over(window) });
          return { canceled: false, filePath: `${folder}${sep}${options.defaultPath}` };
        }) as typeof dialog.showSaveDialog;
        dialog.showOpenDialog = (async (window: unknown, options: { title?: string }) => {
          const kind = calls.filter((call) => call.call === "open").length === 0 ? "" : "-key";
          calls.push({ call: "open", title: options.title, overWindow: over(window) });
          return {
            canceled: false,
            filePaths: [`${folder}${sep}Secrets.infinitary-recovery${kind}`],
          };
        }) as typeof dialog.showOpenDialog;
      },
      { folder: chosen, sep },
    );

    const section = settingsSection(page, "secrets");
    await runFromSearch(app, page, "settings.secrets");
    const add = section.getByRole("button", { name: SECRETS_WORDS.add, exact: true });
    await expect(add).toBeVisible({ timeout: 60_000 });
    await pressKey(add, "Enter");
    await section.getByLabel(SECRETS_WORDS.name, { exact: true }).fill(LABEL);
    await section.getByLabel(SECRETS_WORDS.value, { exact: true }).fill(TOKEN);
    await pressKey(section.getByRole("button", { name: SECRETS_WORDS.save, exact: true }), "Enter");
    const status = secretsStatus(section);
    await expect(status).toHaveText(SECRETS_WORDS.saved);

    await secretsArea(page, "copy");
    const recovery = section.getByRole("region", {
      name: SECRETS_RECOVERY_WORDS.region,
      exact: true,
    });
    await pressKey(
      recovery.getByRole("button", { name: SECRETS_RECOVERY_WORDS.saveButton, exact: true }),
      "Enter",
    );
    await expect(status).toHaveText(SECRETS_RECOVERY_WORDS.save.saved, { timeout: 30_000 });
    // The run wrote the pair where the window's pickers chose, and only the run held the bytes.
    const archive = join(chosen, "Secrets.infinitary-recovery");
    const key = join(chosen, "Secrets.infinitary-recovery-key");
    expect(existsSync(key)).toBe(true);
    expect(readFileSync(archive, "utf8")).not.toContain(TOKEN);

    await pressKey(
      recovery.getByRole("button", { name: SECRETS_RECOVERY_WORDS.restoreButton, exact: true }),
      "Enter",
    );
    await expect(status).toHaveText(SECRETS_RECOVERY_WORDS.restore.restored, { timeout: 30_000 });

    const calls = await app.evaluate(() => (globalThis as WindowGlobal).recoveryDialogs);
    expect(calls.map(({ call, overWindow }) => [call, overWindow])).toEqual([
      ["save", true],
      ["save", true],
      ["open", true],
      ["open", true],
    ]);
  } finally {
    await opened.close();
    ran.child.kill("SIGTERM");
    await ran.exited;
  }
});
