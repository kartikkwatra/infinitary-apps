import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountStore,
} from "../../../tests/e2e/accountFixtures";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HandOverJournal } from "../homeMove/handOverJournal";
import { handOverAccounts, REGISTRY_FILE } from "../homeMove/handOverSignIns";
import { absentKeychain } from "../host";
import { servedStartersFile } from "../models/servedStarters";
import { PiAccountBackend } from "../pi/piAccountBackend";
import type { QuotaHttp } from "../quota/http";
import { createOwnAccounts } from "./ownAccounts";

// INF-13485: a first mate joining its computer's work service kept two rows
// for one ChatGPT account, since Codex rows saved no login to compare. The
// captain's pick on INF-21776: "Save a hash of the account’s ID when it reads
// the allowance"; the join itself still reads no sign-in.

const CODEX = "openai-codex";
const ACCOUNT = "made-up-chatgpt-account";
const USER = "made-up-chatgpt-user";

/** An unsigned token shaped as OpenAI's, carrying only made-up claims. */
function token(account: string, user: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    part({ alg: "none" }),
    part({
      "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_user_id: user },
    }),
    "made-up-signature",
  ].join(".");
}

function seedCodex(dataDir: string, rows: { id: string; access?: string }[]): void {
  for (const row of rows) {
    seedAccountStore(dataDir, CODEX, row.id);
    if (row.access)
      seedAccountAuth(dataDir, CODEX, row.id, {
        [CODEX]: {
          type: "oauth",
          access: row.access,
          refresh: "made-up-refresh",
          expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
        },
      });
  }
  seedAccountRegistry(
    dataDir,
    rows.map((row) => ({
      id: row.id,
      providerId: CODEX,
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-12-01T00:00:00Z"),
    })),
  );
}

const usage: QuotaHttp = async () => ({
  status: 200,
  json: { plan_type: "pro", rate_limit: { primary_window: { used_percent: 38 } } },
});

async function readAllowance(dataDir: string, mayAsk: boolean): Promise<void> {
  const own = createOwnAccounts({
    paths: { accountsDir: join(dataDir, "accounts") },
    servedStarters: {
      store: () => servedStartersFile(join(dataDir, "served-starters.json")),
      url: undefined,
      starters: false,
    },
    store: {
      pi: new PiAccountBackend({ modelsPath: join(dataDir, "pi-base", "models.json") }),
      backends: [],
      packaged: false,
      claudeConfigDir: () => join(dataDir, "claude"),
      rail: "home",
    },
    claude: { access: async () => undefined, keychain: absentKeychain, mayAsk },
  });
  await own.allowance.sensor({ http: usage })("test");
}

const registryText = (dataDir: string) =>
  readFileSync(join(dataDir, "accounts", REGISTRY_FILE), "utf8");
const loginOf = (dataDir: string, id: string): unknown =>
  (
    JSON.parse(registryText(dataDir)) as { accounts: { id: string; login?: unknown }[] }
  ).accounts.find((row) => row.id === id)?.login;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a Codex sign-in's account hash", () => {
  it("is saved when the allowance is read, and two sign-ins to one account join as one", async () => {
    vi.stubEnv("PI_OFFLINE", "1");
    const root = scratchDir("codex-login-hash-");
    const work = join(root, "work");
    const home = join(root, "home");
    seedCodex(work, [
      { id: "acct_work_same", access: token(ACCOUNT, USER) },
      { id: "acct_work_teammate", access: token(ACCOUNT, "made-up-teammate") },
      { id: "acct_work_unread" },
    ]);
    seedCodex(home, [{ id: "acct_home_same", access: token(ACCOUNT, USER) }]);

    await readAllowance(work, false);
    await readAllowance(home, true);

    const same = loginOf(home, "acct_home_same");
    expect(same).toMatch(/^[0-9a-f]{16}$/);
    expect(loginOf(work, "acct_work_same")).toBe(same);
    expect(loginOf(work, "acct_work_teammate")).not.toBe(same);
    expect(loginOf(work, "acct_work_unread")).toBeUndefined();
    for (const dataDir of [work, home]) {
      expect(registryText(dataDir)).not.toContain(ACCOUNT);
      expect(registryText(dataDir)).not.toContain(USER);
    }

    const ids = handOverAccounts(
      join(work, "accounts"),
      join(home, "accounts"),
      new HandOverJournal([], () => {}, join(root, "made-since")),
    );

    expect(ids).toEqual({
      acct_work_same: "acct_home_same",
      acct_work_teammate: "acct_work_teammate",
      acct_work_unread: "acct_work_unread",
    });
    const joined = JSON.parse(registryText(home)) as { accounts: { id: string }[] };
    expect(joined.accounts.map((row) => row.id).sort()).toEqual([
      "acct_home_same",
      "acct_work_teammate",
      "acct_work_unread",
    ]);
  });
});
