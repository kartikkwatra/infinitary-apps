import { mkdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import { withLoopbackDirect } from "../loopbackDirect";
import { hostPlatform } from "../platform";

/**
 * The proxy the app was started with, carried to the program its service
 * manager starts (docs/helper/carried-proxy.md): launchd, systemd and Task
 * Scheduler start that program with their own environment, never the
 * window's. It goes through an owner-only file in the program's folder
 * rather than the agent's own definition, since a proxy address can hold a
 * password: `launchctl print` and `systemctl show` say an agent's
 * environment, and Task Scheduler could take it only on a command line.
 */

const ADDRESS_NAMES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] as const;
const NAMES: readonly string[] = [
  ...[...ADDRESS_NAMES, "NO_PROXY"].flatMap((name) => [name, name.toLowerCase()]),
  // Node reads the names above for its own requests only with this one.
  "NODE_USE_ENV_PROXY",
];

export type CarriedProxy = Readonly<Record<string, string>>;

export const CARRIED_PROXY_FILE = "carried-proxy.json";

const fileSchema = z.strictObject({
  version: z.literal(1),
  proxy: z.record(z.string(), z.string()),
  /** The next start keeps this proxy when it has none of its own (`holdCarriedProxy`). */
  held: z.literal(true).optional(),
});
type Kept = Omit<z.infer<typeof fileSchema>, "version">;

/** The listed name a variable is, or null: Windows reads one variable whatever its case. */
function listed(name: string, platform: NodeJS.Platform): string | null {
  const spelled = platform === "win32" ? name.toUpperCase() : name;
  return NAMES.includes(spelled) ? spelled : null;
}

/** The one rule for what a background program carries of its starter's environment: these names, where set. */
export function carriedProxy(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = hostPlatform(),
): CarriedProxy {
  const proxy: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const spelled = listed(name, platform);
    if (spelled && value?.trim()) proxy[spelled] = value;
  }
  return proxy;
}

async function readKept(dataDir: string): Promise<Kept | null> {
  let text: string;
  try {
    text = await readFile(join(dataDir, CARRIED_PROXY_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("The kept proxy settings could not be read.");
  }
  try {
    const { version: _version, ...kept } = fileSchema.parse(JSON.parse(text));
    return kept;
  } catch {
    // The parser's own words can quote the file, which can hold a password.
    throw new Error("The kept proxy settings are not readable.");
  }
}

async function writeKept(dataDir: string, kept: Kept): Promise<void> {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  writePrivate(join(dataDir, CARRIED_PROXY_FILE), `${JSON.stringify({ version: 1, ...kept })}\n`);
}

/**
 * Keeps the proxy for the program about to be started on `dataDir`, in place
 * of any earlier one: a start with none clears it, unless an update held it.
 * It throws where it cannot, so no program starts on another start's proxy.
 */
export async function keepCarriedProxy(dataDir: string, proxy: CarriedProxy): Promise<void> {
  if (Object.keys(proxy).length > 0) {
    await writeKept(dataDir, { proxy });
    return;
  }
  let before: Kept | null = null;
  try {
    before = await readKept(dataDir);
  } catch {
    // A file that cannot be read holds nothing to keep, and is cleared below.
  }
  if (before?.held) await writeKept(dataDir, { proxy: before.proxy });
  else await forgetCarriedProxy(dataDir);
}

/**
 * Has the next start keep this proxy even with none of its own: an update's
 * installer opens the new copy's window without the environment the person
 * started the old one with (macOS's and Windows' installers both).
 */
export async function holdCarriedProxy(dataDir: string): Promise<void> {
  try {
    const kept = await readKept(dataDir);
    if (kept) await writeKept(dataDir, { proxy: kept.proxy, held: true });
  } catch (error) {
    // Never in the update's way: the new copy's start then keeps what it was started with.
    console.warn(`[proxy] the update could not hold it: ${(error as NodeJS.ErrnoException).code}`);
  }
}

/** An installer's hand-over: the new copy starts with this one's proxy only if it is held before this one ends. */
export async function relaunchHoldingProxy(dataDir: string, relaunch: () => void): Promise<void> {
  await holdCarriedProxy(dataDir);
  relaunch();
}

export async function forgetCarriedProxy(dataDir: string): Promise<void> {
  await rm(join(dataDir, CARRIED_PROXY_FILE), { force: true });
}

/**
 * Puts the kept proxy in the environment of a program its service manager
 * started, before anything there makes a request or starts another program:
 * exactly the names kept, over any the service manager itself holds. With
 * none kept, the service manager's own stay. Loopback stays direct, since a
 * crewmate's commands reach servers on this computer.
 */
export async function takeUpCarriedProxy(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = hostPlatform(),
): Promise<void> {
  let kept: Kept | null;
  try {
    kept = await readKept(dataDir);
  } catch (error) {
    console.warn(`[proxy] ${(error as Error).message}`);
    return;
  }
  const proxy = carriedProxy(kept?.proxy ?? {}, platform);
  if (Object.keys(proxy).length === 0) return;
  for (const name of Object.keys(env)) if (listed(name, platform)) delete env[name];
  Object.assign(env, proxy);
  if (ADDRESS_NAMES.some((name) => proxy[name] || proxy[name.toLowerCase()]))
    Object.assign(env, withLoopbackDirect(env, platform));
  if (env === process.env && proxy.NODE_USE_ENV_PROXY === "1") proxyOwnRequests();
}

/** Node read NODE_USE_ENV_PROXY before this program's first line, so its own requests are told now. */
function proxyOwnRequests(): void {
  const { setGlobalProxyFromEnv } = http as typeof http & { setGlobalProxyFromEnv: () => void };
  try {
    setGlobalProxyFromEnv();
  } catch (error) {
    // Its message quotes the address, so only its code is said.
    console.warn(
      `[proxy] the app's own requests cannot use it: ${(error as NodeJS.ErrnoException).code}`,
    );
  }
}
