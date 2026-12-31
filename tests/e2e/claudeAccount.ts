/**
 * INF-2394: fixture ownership follows the product reader.
 * @journey-area src/core/claude/
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type LaunchedApp, type LaunchOptions, launchApp } from "./launch";
import { claudeOwnFolderHome, signedInClaudeHome } from "./mockClaudeClient";

/**
 * Which login a journey's Claude accounts run on. Every account connected
 * since the update signs in inside its own folder, so that is the default;
 * `terminal` keeps the accounts on the Terminal's `~/.claude` login, as an
 * account connected before the update runs, for a journey about that login.
 */
export type ClaudeLoginChoice = { claudeLogin?: "own-folder" | "terminal" };

/** INF-2394: seed through the owner and prove the connected-account prerequisite on every launch. */
export async function launchSignedInClaude(
  accountId: string,
  { claudeLogin = "own-folder", ...options }: LaunchOptions & ClaudeLoginChoice,
  preserveCredentials = false,
): Promise<LaunchedApp> {
  const { userDataDir } = options;
  if (claudeLogin === "own-folder" && userDataDir === undefined)
    throw new Error("An own-folder Claude account needs the userDataDir its record lives in.");
  const app = await launchApp({
    ...options,
    prepareHome: (homeDir) => {
      if (claudeLogin === "terminal" || userDataDir === undefined)
        signedInClaudeHome(homeDir, { preserveCredentials });
      else claudeOwnFolderHome(userDataDir, { preserveCredentials })(homeDir);
      options.prepareHome?.(homeDir);
    },
  });
  try {
    await expectClaudeConnected(app.page, accountId);
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

/** INF-2384: connected-Claude journeys must reach the real account health path. */
export async function expectClaudeConnected(page: Page, accountId: string): Promise<void> {
  const reading = await page.evaluate(async (id) => {
    const account = (await window.infinitary.accounts.list()).find((each) => each.id === id);
    const slots = await window.infinitary.models.slots();
    return {
      accountId: id,
      connected: account?.connected,
      models: [...slots.models, ...slots.byName]
        .filter((model) => model.provider === "anthropic-claude")
        .map(({ id, label, slots }) => ({ id, label, slots })),
    };
  }, accountId);
  await test.info().attach("claude-account-prerequisite", {
    body: JSON.stringify(reading, null, 2),
    contentType: "application/json",
  });
  expect(reading.connected).toBe(true);
}

/**
 * A HOME whose own Claude Code settings name a gateway, as a company's
 * gateway hands them out: the `address`, and `token` as what a token command
 * prints or, `kept` as a key, as the address's own key, beside keys the app
 * must leave out (`src/core/claude/claudeAccess.ts` reads it). No Claude
 * login is in it.
 */
export function claudeSettingsGateway(
  address: string,
  token: string,
  kept: "command" | "key" = "command",
) {
  return (homeDir: string): void => {
    const bin = join(homeDir, "bin");
    mkdirSync(bin, { recursive: true });
    const command = join(bin, "gateway-token");
    writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' '${token}'\n`);
    chmodSync(command, 0o755);
    const claude = join(homeDir, ".claude");
    mkdirSync(claude, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(claude, "settings.json"),
      `${JSON.stringify(
        {
          ...(kept === "command" ? { apiKeyHelper: command } : {}),
          env: {
            ANTHROPIC_BASE_URL: address,
            ...(kept === "key" ? { ANTHROPIC_AUTH_TOKEN: token } : {}),
            DISABLE_TELEMETRY: "1",
          },
          model: "opus",
        },
        null,
        2,
      )}\n`,
    );
  };
}
