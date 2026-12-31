import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serve } from "../../lib/serve.ts";
import { ContainerDriver, OWNER } from "../container/driver.ts";
import { FileLedger, ledgerFolder } from "../container/ledger.ts";
import { Tart } from "./tart.ts";

const USAGE = `node main.ts serve
node main.ts exec [--env NAME]... [--failure-file PATH] ID -- COMMAND...`;

const [face, ...rest] = process.argv.slice(2);
const folder = ledgerFolder("tart");

if (face === "serve") {
  const driver = new ContainerDriver(new Tart(folder, OWNER), new FileLedger(folder));
  await serve(driver.handlers(), process.stdin, process.stdout);
} else if (face === "exec") {
  const script = fileURLToPath(new URL("exec.sh", import.meta.url));
  const child = spawn("sh", [script, "tart", folder, face, ...rest], { stdio: "inherit" });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal));
  }
  child.once("close", (code) => {
    process.exitCode = code ?? 1;
  });
} else {
  console.error(USAGE);
  process.exitCode = 64;
}
