import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { providerFailed } from "../../lib/protocol.ts";
import { serve } from "../../lib/serve.ts";
import { FileLedger, ledgerFolder } from "../container/ledger.ts";
import { CloudDriver } from "./driver.ts";
import { ExecGate } from "./gate.ts";
import type { ProviderName, WithKey } from "./provider.ts";
import { PROVIDERS } from "./providers.ts";

const USAGE = `node main.ts --provider e2b|boat|agent37 serve
node main.ts --provider e2b|boat|agent37 exec [--env NAME]... [--failure-file PATH] ID -- COMMAND...
The provider's key is in E2B_API_KEY, BOAT_API_KEY or AGENT37_API_KEY.
WORKENV_CLOUD_ADDRESS names an address that answers in the provider's place.`;

const KEYS: Record<ProviderName, string> = {
  e2b: "E2B_API_KEY",
  boat: "BOAT_API_KEY",
  agent37: "AGENT37_API_KEY",
};

function usage(): never {
  console.error(USAGE);
  process.exit(64);
}

const [flag, given = "", face, ...rest] = process.argv.slice(2);
if (flag !== "--provider" || !Object.hasOwn(PROVIDERS, given)) usage();
const name = given as ProviderName;
const folder = ledgerFolder(name);
const key = process.env[KEYS[name]];
const withKey: WithKey = async (keyed) => {
  if (!key) throw providerFailed(`${KEYS[name]} is not set`, false);
  return keyed(key);
};
/** What the programs this driver starts are given: everything but the key. */
const { [KEYS[name]]: _, ...env } = process.env;
const address = process.env.WORKENV_CLOUD_ADDRESS;
const provider = PROVIDERS[name]({ withKey, folder, env: () => env, ...(address && { address }) });
const driver = new CloudDriver(provider, new FileLedger(folder));

if (face === "serve") {
  await serve(driver.handlers(), process.stdin, process.stdout);
  process.exit();
} else if (face === "exec") {
  const gate = new ExecGate(driver);
  await gate.open();
  const script = fileURLToPath(new URL("exec.sh", import.meta.url));
  const child = spawn("sh", [script, gate.path, face, ...rest], { env, stdio: "inherit" });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal));
  }
  child.once("close", async (code) => {
    await gate.close();
    process.exit(code ?? 1);
  });
} else usage();
