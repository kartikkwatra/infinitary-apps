import { hostPlatform } from "./platform";

export const NO_PROXY_KEYS = ["NO_PROXY", "no_proxy"] as const;

/** Servers on this computer, such as one a crewmate's command starts, are out of a proxy's reach. */
const LOOPBACK = ["127.0.0.1", "localhost", "::1"];

function withLoopback(list: string): string {
  const entries = list.split(/[\s,]+/).filter(Boolean);
  // A lone `*` means no proxy at all, and only when nothing stands beside it.
  if (entries.length === 1 && entries[0] === "*") return list;
  const missing = LOOPBACK.filter((host) => !entries.includes(host));
  return [...entries, ...missing].join(",");
}

export function setVariable(
  env: NodeJS.ProcessEnv,
  key: string,
  value: string,
  platform: NodeJS.Platform,
): void {
  // Windows reads one variable whatever its case, and Node starts a child
  // with only the first spelling, so an older one would win.
  if (platform === "win32")
    for (const name of Object.keys(env))
      if (name.toUpperCase() === key.toUpperCase()) delete env[name];
  env[key] = value;
}

/** The environment with this computer's own addresses added to its no-proxy list. */
export function withLoopbackDirect(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = hostPlatform(),
): NodeJS.ProcessEnv {
  const out = { ...env };
  // The client takes the first spelling that is not empty, so filling an
  // empty one would hide the other's list.
  const spelled = Object.keys(out).filter(
    (key) =>
      out[key]?.trim() &&
      (platform === "win32"
        ? key.toUpperCase() === "NO_PROXY"
        : /^(?:NO_PROXY|no_proxy)$/.test(key)),
  );
  for (const key of spelled) out[key] = withLoopback(out[key] ?? "");
  if (spelled.length === 0)
    for (const key of platform === "win32" ? ["NO_PROXY"] : NO_PROXY_KEYS)
      setVariable(out, key, withLoopback(""), platform);
  return out;
}
