/**
 * INF-2394: fixture ownership follows the product reader.
 * @journey-area src/core/claude/
 * @journey-area src/core/pi/accountVault.ts
 */

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { CatalogModelView, QuotaCreditsView } from "../../src/shared/quota";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { launchSignedInClaude } from "./claudeAccount";
import { CLAUDE_SEAT_MODEL, NO_CLAUDE_LOGIN_USER } from "./claudeSeat";
import type { LaunchedApp, LaunchOptions } from "./launch";
import { mainProcessSettled } from "./mainProcess";
import { claudeFolderIdentity } from "./mockClaudeClient";
import { MOCK_KEY_PROVIDER_ID, mockProviderOverrideModelsJson } from "./mockModels";

/**
 * An app whose crew runs on Claude (W1 S5): two accounts - Claude for the
 * crew, and an OpenRouter key the captain put the Firstmate on (Claude can
 * seat it too since W1 S12; tests/e2e/claudeSeat.ts is that app) - with the
 * Firstmate's model slotted and pinned, and turn-mode Claude sessions
 * against the mock provider (tests/e2e/mockClaudeClient.ts).
 *
 * Hermetic for the person's own Claude login, as the seat's app is: the
 * app runs as NO_CLAUDE_LOGIN_USER, so its own Keychain lookups find
 * nothing, and the store keeps its credential in the plain file. While a
 * crewmate's client holds the store, the app's status read cannot ask the
 * client and reads that file instead (docs/e2e-contracts.md), so this
 * store alone says the crew's account is signed in, never the machine's.
 */

export const CLAUDE_CREW_ACCOUNT = "acct_claude_crew";
const FIRSTMATE_ACCOUNT = "acct_openrouter_crew";
/** The OpenRouter model the Firstmate runs on, slotted medium. */
export const FIRSTMATE_MODEL_KEY = `${MOCK_KEY_PROVIDER_ID}/~openai/gpt-luna-latest`;

/**
 * The two accounts. The Firstmate's runtime reads the app-scoped
 * models.json that points OpenRouter at the mock provider. The Claude
 * account's vault directory holds the record naming its own folder,
 * written with the login in it (`claudeOwnFolderHome`).
 */
function seedAccounts(userDataDir: string, other?: OtherClaude): void {
  for (const id of [CLAUDE_CREW_ACCOUNT, ...(other ? [other.id] : [])])
    seedAccountStore(userDataDir, "anthropic-claude", id, { recursive: true, mode: 0o700 });

  seedAccountStore(userDataDir, MOCK_KEY_PROVIDER_ID, FIRSTMATE_ACCOUNT, {
    recursive: true,
    mode: 0o700,
  });
  seedAccountAuth(
    userDataDir,
    MOCK_KEY_PROVIDER_ID,
    FIRSTMATE_ACCOUNT,
    { [MOCK_KEY_PROVIDER_ID]: { type: "api_key", key: "sk-or-mock-key" } },
    { mode: 0o600 },
  );
  seedAccountRegistry(
    userDataDir,
    [
      {
        id: FIRSTMATE_ACCOUNT,
        providerId: MOCK_KEY_PROVIDER_ID,
        kind: "api_key",
        label: "Personal",
        enabled: true,
        createdAt: Date.parse("2026-08-01T00:00:00Z"),
      },
      {
        id: CLAUDE_CREW_ACCOUNT,
        providerId: "anthropic-claude",
        kind: "subscription_oauth",
        label: "Personal",
        enabled: true,
        createdAt: Date.parse("2026-08-02T00:00:00Z"),
      },
      ...(other
        ? [
            {
              id: other.id,
              providerId: "anthropic-claude",
              kind: "subscription_oauth",
              label: other.label,
              enabled: true,
              createdAt: Date.parse("2026-08-03T00:00:00Z"),
            },
          ]
        : []),
    ],
    // With a second Claude account, crew work starts on the first one.
    other ? { "anthropic-claude": CLAUDE_CREW_ACCOUNT } : {},
    { mode: 0o600 },
  );
}

/**
 * A second Claude account, signed in inside its own folder, with
 * `percentRemaining` of its session allowance left.
 */
export type OtherClaude = { id: string; label: string; percentRemaining: number };

/** The crew's Claude session allowance as the fixture reads it, and its credits past it. */
export type ClaudeAllowance = { percentRemaining: number; credits?: QuotaCreditsView };

/**
 * Claude's allowance, from a fixture: the live sensor would read the
 * machine's own login to ask Anthropic, and this run must not.
 */
function writeQuotaFixture(
  now: number,
  catalog?: CatalogModelView[],
  allowance: ClaudeAllowance = { percentRemaining: 80 },
  other?: OtherClaude,
): string {
  const dir = scratchDir("infinitary-quota-fixture-");
  if (catalog)
    writeFileSync(
      join(dir, "models.json"),
      JSON.stringify({ generatedAt: new Date(now).toISOString(), models: catalog }),
    );
  const HOUR = 3600 * 1000;
  const row = (accountId: string, accountLabel: string, percentRemaining: number) => ({
    provider: "claude",
    label: "Claude",
    accountId,
    accountLabel,
    status: "ok",
    stale: false,
    windows: [
      {
        id: "five_hour",
        label: "session",
        percentRemaining,
        pace: "behind",
        resetText: "resets 6pm",
        resetsAtMs: now + 2 * HOUR,
        windowSeconds: 18_000,
      },
    ],
  });
  writeFileSync(
    join(dir, "snapshot.json"),
    JSON.stringify({
      generatedAt: new Date(now).toISOString(),
      fetchedAt: now,
      providers: [
        {
          ...row(CLAUDE_CREW_ACCOUNT, "kun@example.com", allowance.percentRemaining),
          ...(allowance.credits ? { credits: allowance.credits } : {}),
        },
        ...(other ? [row(other.id, other.label, other.percentRemaining)] : []),
      ],
    }),
  );
  return dir;
}

/**
 * The login the crew account's own folder names: an account in an
 * organisation. A spec swaps it between launches to change the login the
 * app reads at boot, as signing in to another account inside that folder
 * does.
 */
export function signedInAs(account: string): (homeDir: string) => void {
  return (homeDir) =>
    claudeFolderIdentity(homeDir, CLAUDE_CREW_ACCOUNT, {
      accountUuid: account,
      organizationUuid: "org-shipyard",
      email: "kun@example.com",
    });
}

/**
 * Launch the app with its crew on Claude. A first launch - no accounts in
 * `userDataDir` yet, which a spec may have seeded with a project first -
 * seeds both accounts and a signed-in Claude store, and slots the
 * Firstmate's model; a relaunch keeps them, and `homeDir` keeps the Claude
 * store and its transcripts. `env` rides beside the allowance fixture's, and
 * an empty `INFINITARY_QUOTA_FIXTURE_DIR` there reads the allowance from a
 * stand-in of the spec's own (`INFINITARY_CLAUDE_USAGE_URL`).
 */
export async function launchClaudeCrew(
  options: Pick<
    LaunchOptions,
    | "userDataDir"
    | "homeDir"
    | "reuseMockProvider"
    | "scenarios"
    | "prepareHome"
    | "claudeTurns"
    | "entry"
    | "env"
  > & {
    /**
     * The model catalog routing walks, from the allowance fixture; absent,
     * there is none, and only a named model routes.
     */
    catalog?: CatalogModelView[];
    /** The Claude account's session allowance and credits; absent, 80% left. */
    allowance?: ClaudeAllowance;
    /** A second Claude account; crew work then starts on the first. */
    otherClaude?: OtherClaude;
    /** Puts the first mate on Claude, on the second account, instead of OpenRouter. */
    firstmateOnOther?: boolean;
  } = {},
): Promise<LaunchedApp> {
  const userDataDir = options.userDataDir ?? scratchDir("infinitary-e2e-");
  const relaunch = existsSync(join(userDataDir, "accounts", "registry.json"));
  if (!relaunch) seedAccounts(userDataDir, options.otherClaude);
  const launched = await launchSignedInClaude(CLAUDE_CREW_ACCOUNT, {
    ...(options.reuseMockProvider
      ? { reuseMockProvider: options.reuseMockProvider }
      : { withMockProvider: true }),
    scenarios: options.scenarios,
    modelsJson: mockProviderOverrideModelsJson,
    claudeTurns: options.claudeTurns ?? true,
    userDataDir,
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.entry ? { entry: options.entry } : {}),
    prepareHome: (homeDir) => {
      options.prepareHome?.(homeDir);
    },
    env: {
      USER: NO_CLAUDE_LOGIN_USER,
      INFINITARY_QUOTA_FIXTURE_DIR: writeQuotaFixture(
        Date.now(),
        options.catalog,
        options.allowance,
        options.otherClaude,
      ),
      ...options.env,
    },
  });
  if (relaunch) {
    await mainProcessSettled(launched.app);
    return launched;
  }
  // Claude's starter slots are the only slotted models until the captain
  // gives OpenRouter one (it has no starter slots): slot one OpenRouter
  // model the way the Intelligence tab does, and put the Firstmate on it
  // the way its picker does, so the crew is Claude's alone.
  const { page } = launched;
  const slotted = () =>
    page.evaluate(async (key) => {
      const view = await window.infinitary.models.slots();
      return view.models.find((model) => `${model.provider}/${model.id}` === key)?.slots ?? null;
    }, FIRSTMATE_MODEL_KEY);
  // The model has to be in the pool before it can take a slot.
  await expect.poll(slotted, { timeout: 30_000 }).not.toBeNull();
  await page.evaluate(
    (key) => window.infinitary.models.setSlotMembership(key, "medium", true),
    FIRSTMATE_MODEL_KEY,
  );
  await expect.poll(slotted).toEqual(["medium"]);
  await page.evaluate((key) => {
    const [provider, ...rest] = key.split("/");
    return window.infinitary.settings.setFirstmateModel({
      provider: provider as string,
      id: rest.join("/"),
    });
  }, FIRSTMATE_MODEL_KEY);
  const seat = options.firstmateOnOther ? options.otherClaude?.id : undefined;
  if (seat)
    await page.evaluate(
      async ({ model, accountId }) => {
        await window.infinitary.settings.setFirstmateModel(model);
        await window.infinitary.settings.setFirstmateAccount(accountId);
      },
      { model: CLAUDE_SEAT_MODEL, accountId: seat },
    );
  // The window re-reads the first-run gate on each quota push (it follows
  // every account change); a slot change pushes none, so ask for one.
  await page.evaluate(() => window.infinitary.quota.refresh());
  await mainProcessSettled(launched.app);
  return launched;
}
