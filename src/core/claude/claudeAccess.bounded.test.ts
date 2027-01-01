import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import {
  accessFlagSettings,
  carriedAccess,
  type ResolveClaudeSettings,
  readClaudeAccess,
} from "./claudeAccess";

/**
 * Bounded check of the fix for outside issue #2408: when Claude Code's
 * settings give an address its own fixed key, the account's access is that
 * key, never the subscription sign-in, and the client is handed it.
 *
 * Every combination of an address, a token, an API key and a token command,
 * each set or not by the organization and by the person, through the client
 * library's own settings reader. The expected answers are typed from
 * docs/claude-client.md, "Access a company set up".
 */

const KEYS = ["address", "token", "apiKey", "command"] as const;
type Tier = Partial<Record<(typeof KEYS)[number], string>>;

function tiers(who: string): Tier[] {
  return Array.from({ length: 2 ** KEYS.length }, (_, bits) =>
    Object.fromEntries(
      KEYS.filter((_key, at) => bits & (1 << at)).map((key) => [
        key,
        key === "address" ? `https://${who}.example.com` : `${who}-${key}`,
      ]),
    ),
  );
}

function settingsOf({ address, token, apiKey, command }: Tier): Record<string, unknown> {
  return {
    ...(command ? { apiKeyHelper: command } : {}),
    env: {
      ...(address ? { ANTHROPIC_BASE_URL: address } : {}),
      ...(token ? { ANTHROPIC_AUTH_TOKEN: token } : {}),
      ...(apiKey ? { ANTHROPIC_API_KEY: apiKey } : {}),
    },
  };
}

afterEach(() => vi.unstubAllEnvs());

it("signs in to an address with the key set for it, never the subscription, over every combination of both tiers", async () => {
  const dir = scratchDir("infinitary-claude-access-bounded-");
  mkdirSync(dir, { recursive: true });
  vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
  let cases = 0;
  for (const own of tiers("person")) {
    writeFileSync(join(dir, "settings.json"), JSON.stringify(settingsOf(own)));
    for (const organization of tiers("company")) {
      cases += 1;
      const where = JSON.stringify({ own, organization });
      const resolve: ResolveClaudeSettings = async (options) => {
        const read = await resolveSettings({
          ...options,
          serverManagedSettings: settingsOf(organization),
        });
        // A policy this computer's own organization installed stays out.
        return {
          ...read,
          sources: read.sources.filter(
            (tier) =>
              tier.source === "user" ||
              (tier.source === "managed" && tier.policyOrigin === "remote"),
          ),
        };
      };
      const read = await readClaudeAccess(resolve, () => undefined);

      const address = organization.address ?? own.address;
      const command = organization.command ?? own.command;
      const ownKeyCounts = address !== undefined && command === undefined;
      const source =
        organization.command || organization.token || organization.apiKey
          ? "organization"
          : own.command || (ownKeyCounts && (own.token || own.apiKey))
            ? "claude-settings"
            : undefined;
      expect(read.access?.source, where).toBe(source);
      // A subscription goes through an address only when nothing signs in to it.
      const setBy = organization.address ? "organization" : "claude-settings";
      expect(read.gateway, where).toBe(!source && address ? setBy : undefined);
      const { env, settings } = carriedAccess(read.settings);
      expect(env.ANTHROPIC_AUTH_TOKEN, where).toBe(ownKeyCounts ? own.token : undefined);
      expect(env.ANTHROPIC_API_KEY, where).toBe(ownKeyCounts ? own.apiKey : undefined);
      expect(env.ANTHROPIC_BASE_URL, where).toBe(own.address);
      expect(JSON.stringify(settings), where).not.toMatch(/person-(?:token|apiKey)/);
      // The client reads its organization's own key itself: the app knows it only to hide it.
      expect(read.organizationKeys ?? [], where).toEqual(
        [organization.token, organization.apiKey].filter(Boolean),
      );
      const handed = JSON.stringify(carriedAccess(accessFlagSettings(read)));
      expect(handed, where).not.toMatch(/company-(?:token|apiKey)/);
      await freeSpentMemory();
    }
  }
  expect(cases).toBe(256);
});
