import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { onTestFinished } from "vitest";
import { REPO_ROOT } from "../../scripts/moduleRunner.ts";
import { hostEnv } from "../../src/core/hostEnv";
import { scratchDir } from "./scratchDirs";

/**
 * Runs `work` in a Node process of its own, after loading `module` through
 * the module runner, once nothing else keeps the process alive (Node's
 * `beforeExit`, after the runner's own last handles ended), so only the
 * thread it starts can keep the process alive while it answers. `work`
 * names the module's exports `thread`, and what it prints is the process's
 * output. The script is a file, as the phone check's are:
 * `--input-type=module` would reach the threads' evaluated source too, where
 * it has no `require`.
 */
export function runAlone(module: string, work: string) {
  const script = join(scratchDir("infinitary-thread-run-"), "run.mjs");
  writeFileSync(
    script,
    `const { openModuleRunner } = await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, "scripts/moduleRunner.ts")).href)});
const runner = await openModuleRunner();
const thread = await runner.import(${JSON.stringify(join(REPO_ROOT, module))});
await runner.close();
process.once("beforeExit", async () => {
${work}
});
`,
  );
  const child = spawn(process.execPath, [script], {
    env: hostEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  const ran = { output: "", errors: "", ended: undefined as unknown };
  child.stdout.on("data", (part) => {
    ran.output += part;
  });
  child.stderr.on("data", (part) => {
    ran.errors += part;
  });
  child.once("exit", (code, signal) => {
    ran.ended = { code, signal };
  });
  return ran;
}
