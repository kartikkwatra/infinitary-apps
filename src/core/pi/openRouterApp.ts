import type { ProviderHeaders } from "@earendil-works/pi-ai";

/**
 * Infinitary's name in OpenRouter's app rankings (https://openrouter.ai/docs/app-attribution).
 * The referer is the app's identity there: another address starts a new app with none of this
 * one's usage. OpenRouter stops taking a title or category from these headers once a second
 * account has used the app, so a later change to either goes through its support.
 */
const INFINITARY = {
  "HTTP-Referer": "https://getinfinitary.com",
  "X-OpenRouter-Title": "Infinitary",
  "X-OpenRouter-Categories": "personal-agent",
};

/** `x-title` is the title's older name, which OpenRouter still reads. */
const APP_HEADERS = new Set([
  ...Object.keys(INFINITARY).map((name) => name.toLowerCase()),
  "x-title",
  "x-openrouter-app-visibility",
]);

/**
 * What a request to OpenRouter adds to name Infinitary: nothing when the person's own headers,
 * `own`, hold any app header. One of theirs beside ours would title their app Infinitary, or
 * ask OpenRouter to rename or hide Infinitary's page.
 */
export function openRouterAppHeaders(own: readonly string[] = []): Record<string, string> {
  return own.some((name) => APP_HEADERS.has(name.toLowerCase())) ? {} : { ...INFINITARY };
}

/**
 * The headers of a request Pi sends to OpenRouter. Pi puts its own name beneath these, so beside
 * a person's own app headers each of the three is null, which takes Pi's out.
 */
export function namedToOpenRouter(headers: ProviderHeaders = {}): ProviderHeaders {
  const unnamed = Object.fromEntries(Object.keys(INFINITARY).map((name) => [name, null]));
  return { ...unnamed, ...openRouterAppHeaders(Object.keys(headers)), ...headers };
}

export function isOpenRouterAddress(address: string): boolean {
  try {
    const host = new URL(address).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}
