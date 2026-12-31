import { captureLoginPath } from "../hostEnv";
import { NO_PROXY_KEYS, setVariable, withLoopbackDirect } from "../loopbackDirect";
import { hostPlatform } from "../platform";
import {
  accessFlagSettings,
  type ClientClaudeAccess,
  carriedAccess,
  type ResolveClaudeSettings,
  readClaudeAccess,
  resolveSettings,
} from "./claudeAccess";
import { CLAUDE_PRIVACY_KEYS } from "./claudePrivacyKeys";
import type { ClaudeSessionDeps } from "./claudeQueryCore";

/**
 * What a person set for Claude Code that every client the app starts carries
 * in its environment, since no client reads their settings file itself
 * (`settingSources: []`):
 *
 * - the proxy and certificate authority in the `env` of their own Claude Code
 *   settings (docs/claude-client.md, "A proxy and certificate authority").
 *   Without them a client would go straight to the provider on a network
 *   whose traffic the person sends through a proxy;
 * - the switches that turn off what Claude Code sends home, from that `env`
 *   or their login shell (docs/claude-client.md, "What a person turned off").
 *   Without them a client would send what the person had turned off.
 *
 * An organization's managed settings still win, since the client lays them
 * over its environment.
 */

const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] as const;
const NETWORK_KEYS: ReadonlySet<string> = new Set([
  ...PROXY_KEYS,
  ...NO_PROXY_KEYS,
  "NODE_EXTRA_CA_CERTS",
]);
const PRIVACY_KEYS: ReadonlySet<string> = new Set(CLAUDE_PRIVACY_KEYS);

/** What an address of the person's takes as its key (`carriedAccess`). */
const GATEWAY_KEYS: ReadonlySet<string> = new Set(["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]);

/** The network and privacy keys the person set, values as written. */
export type ClaudePersonEnv = Readonly<Record<string, string>>;

/**
 * The person's keys, their settings file's over their login shell's, as
 * Claude Code lays the file over the environment a terminal started it in.
 * A settings file that cannot be read sets nothing, as in Claude Code.
 *
 * The shell's one answer is awaited here, and asked for where nothing has
 * yet: a computer that runs work reads its sign-ins, and one leaving its home
 * signs them out, before anything else there needs the shell, and those
 * clients would otherwise send what the shell turns off.
 */
export async function readClaudePersonEnv(
  resolve: ResolveClaudeSettings = resolveSettings,
  shell: () => Promise<Readonly<Record<string, string>> | undefined> = async () =>
    (await captureLoginPath()).claudeKeys,
): Promise<ClaudePersonEnv> {
  const person: Record<string, string> = {};
  for (const [key, value] of Object.entries((await shell()) ?? {}))
    if (PRIVACY_KEYS.has(key)) person[key] = value;
  const resolved = await resolve({ settingSources: ["user"] }).catch(() => undefined);
  for (const tier of resolved?.sources ?? []) {
    if (tier.source !== "user") continue;
    for (const [key, value] of Object.entries(tier.settings?.env ?? {}))
      if ((NETWORK_KEYS.has(key) || PRIVACY_KEYS.has(key)) && typeof value === "string")
        person[key] = value;
  }
  return person;
}

/**
 * The environment with the person's keys over it, as Claude Code lays its
 * settings file over the environment it started in: an empty value there
 * turns one off. With any proxy key among them, loopback stays direct.
 */
export function withClaudePersonEnv(
  env: NodeJS.ProcessEnv,
  person: ClaudePersonEnv,
  platform: NodeJS.Platform = hostPlatform(),
): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const [key, value] of Object.entries(person)) setVariable(out, key, value, platform);
  if (![...PROXY_KEYS, ...NO_PROXY_KEYS].some((key) => person[key] !== undefined)) return out;
  return withLoopbackDirect(out, platform);
}

// i18n-exempt: each stands inside the client's own English words.
const KEY_SHOWN = "[key]";
// i18n-exempt: as above
const PROXY_SHOWN = "[proxy address]";

/**
 * What a client wrote, without the private values it was started with or the
 * fixed `keys` its organization's settings give it. A proxy address the
 * client cannot parse is quoted whole on its error stream, and a gateway may
 * repeat the key it refuses; both reach logs, a failed sign-in's words and a
 * failed turn's record.
 */
export function withoutPrivateValues(
  env: NodeJS.ProcessEnv,
  keys: readonly string[] = [],
): (text: string) => string {
  const written = new Map<string, string>();
  const hide = (value: string | undefined, placeholder: string) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    // A stand-in key of a letter or two is no secret, and would cut into every word.
    if (placeholder === KEY_SHOWN && trimmed.length < 4) return;
    // The client drops control characters before it quotes an address.
    for (const form of [trimmed, trimmed.replace(/\p{Cc}/gu, "").trim()]) {
      if (!form) continue;
      written.set(form, placeholder);
      written.set(JSON.stringify(form).slice(1, -1), placeholder);
    }
  };
  for (const [name, value] of Object.entries(env)) {
    if (GATEWAY_KEYS.has(name)) hide(value, KEY_SHOWN);
    else if (/^(?:https?|all)_proxy$/i.test(name)) hide(value, PROXY_SHOWN);
  }
  for (const key of keys) hide(key, KEY_SHOWN);
  // The longest first: an address can begin with another.
  const longestFirst = [...written].sort(([a], [b]) => b.length - a.length);
  return (text) =>
    longestFirst.reduce((said, [value, placeholder]) => said.replaceAll(value, placeholder), text);
}

/** What a session's client wrote, without the private values it runs with (`withoutPrivateValues`). */
export function clientWordsShown(
  env: NodeJS.ProcessEnv,
  access: ClientClaudeAccess | undefined,
): (text: string) => string {
  return withoutPrivateValues({ ...env, ...carriedAccess(access).env }, access?.organizationKeys);
}

/** What each Claude session reads of the person's own setup as its client starts, here and on a computer that runs work. */
export function claudePersonSetupDeps(): Required<
  Pick<ClaudeSessionDeps, "accessSettings" | "personEnv">
> {
  return {
    accessSettings: async () => accessFlagSettings(await readClaudeAccess()),
    personEnv: () => readClaudePersonEnv(),
  };
}
