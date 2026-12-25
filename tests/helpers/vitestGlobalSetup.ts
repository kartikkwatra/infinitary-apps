import { rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { TestProject } from "vitest/node";
import {
  type HeavyRunPlace,
  oneRunMostMib,
  PASSED_HOLD_ENV,
  passHold,
  takeHeavyRunPlace,
  thisRun,
  vitestRunNeeds,
} from "../../scripts/heavy-run-place";
import { FOCUSED_RUN_ENV } from "../../scripts/vitest-run";
import { AXI_PROCESS_RUN_DIR } from "./axiProcessRunBundle";
import { closeChromiumTemp, openChromiumTemp } from "./browserChromiumTemp";
import { standInDnsSd } from "./dnsSdStandIn";
import { holdRunnerGitSettings } from "./runnerGitSettings";
import { leaveRunnerSession } from "./runnerSession";
import { closeRunTempRoot, leakReport, openRunTempRoot } from "./runTempRoot";

const OWNED = "INFINITARY_UNIT_TEMP_ROOT_OWNED";

/**
 * The browser layer's Chromium profile and artifacts (vitest.config.ts,
 * project "browser") belong to the runner, not a test. Their file-entry
 * exemption remains while this setup closes the provider before scanning
 * for programs, rather than waiting for Vitest's later browser shutdown.
 */
const BROWSER_ENTRIES = [/^playwright_chromiumdev_profile-/, /^playwright-artifacts-/];

/**
 * Every unit and integration test runs with TMPDIR pointed at one private
 * root (tests/helpers/runTempRoot.ts); the run fails if anything is still
 * in it at the end. None of them sees the session that started the run
 * (tests/helpers/runnerSession.ts), and their git none of the person's
 * signing (tests/helpers/runnerGitSettings.ts).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  leaveRunnerSession();
  holdRunnerGitSettings();
  // Every project inherits this global setup; the first one to run owns the
  // root and the rest share it.
  if (process.env[OWNED]) return async () => undefined;
  const files = project.vitest.state.pathsSet.size;
  const previousHold = process.env.INFINITARY_LOAD_HOLD;
  const previousPassed = process.env[PASSED_HOLD_ENV];
  let runPlace: HeavyRunPlace = { close() {} };
  const holdWorkers = (workers: number) => {
    project.vitest.config.maxWorkers = Math.min(
      project.vitest.config.maxWorkers ?? workers,
      workers,
    );
    for (const p of project.vitest.projects) {
      p.config.maxWorkers = Math.min(p.config.maxWorkers ?? workers, workers);
    }
  };
  const besideLine = process.env[FOCUSED_RUN_ENV] !== undefined;
  delete process.env[FOCUSED_RUN_ENV];
  if (besideLine) holdWorkers(1);
  else if (!project.vitest.config.watch && files > 0) {
    const rootMax = project.vitest.config.maxWorkers;
    const projectMax = Math.max(
      1,
      ...project.vitest.projects.map((p) => p.config.maxWorkers ?? rootMax ?? 1),
    );
    const configured =
      typeof rootMax === "number" && rootMax > 0 ? Math.min(rootMax, projectMax) : projectMax;
    const sized = vitestRunNeeds(files, configured, oneRunMostMib());
    // A direct `vitest run` waits as its own hold's program, started again once admitted, so the
    // runner and esbuild service it loaded its config with go while it waits (scripts/heavy-run-place.ts).
    // Without `process.execve` (Windows) they would stay beside the second run, so it keeps its place here.
    const direct = basename(process.argv[1] ?? "") === "vitest.mjs" && Boolean(process.execve);
    runPlace = await takeHeavyRunPlace("vitest", {
      needs: sized.needs,
      ...(direct ? { rerun: thisRun() } : {}),
    });
    if (runPlace.needs || runPlace.hold) {
      // `pnpm test` asked its own hold before Vitest counted the files (scripts/vitest-run.ts):
      // the workers stay within what that hold holds.
      holdWorkers(Math.min(sized.workers, runPlace.needs?.processors ?? sized.workers));
    }
    if (runPlace.hold) Object.assign(process.env, passHold(runPlace.hold));
  }
  // Set only once the place is taken: a run started again as its hold's program inherits this environment.
  process.env[OWNED] = "1";
  const run = await openRunTempRoot("unit");
  openChromiumTemp(run.root);
  // Every home and helper a test starts reads its administrator's policy
  // from a folder no source is in, never this computer's own profiles,
  // policy folder or registry; a test names its own folder to read one
  // (docs/managed-policy.md, "In a journey").
  const previousPolicyDir = process.env.INFINITARY_MANAGED_POLICY_DIR;
  process.env.INFINITARY_MANAGED_POLICY_DIR ??= join(run.root, "no-managed-policy");
  // Every core a test boots looks for Macs nearby and, while a link is open,
  // announces itself with dns-sd: a stand-in that finds nothing, never macOS's
  // own /usr/bin/dns-sd on the captain's network; a test names its own stand-in
  // to hear Macs (docs/devices.md, "Macs nearby").
  const previousDnsSd = process.env.INFINITARY_DNS_SD;
  const dnsSd = previousDnsSd === undefined ? standInDnsSd([]) : undefined;
  if (dnsSd) process.env.INFINITARY_DNS_SD = dnsSd;
  // The command process's one build for the run (tests/helpers/axiProcessRunBundle.ts).
  const previousAxiProcessDir = process.env[AXI_PROCESS_RUN_DIR];
  const axiProcessDir = join(run.root, "axi-process");
  process.env[AXI_PROCESS_RUN_DIR] = axiProcessDir;
  return async () => {
    delete process.env[OWNED];
    if (previousPolicyDir === undefined) delete process.env.INFINITARY_MANAGED_POLICY_DIR;
    if (previousDnsSd === undefined) delete process.env.INFINITARY_DNS_SD;
    if (previousAxiProcessDir === undefined) delete process.env[AXI_PROCESS_RUN_DIR];
    else process.env[AXI_PROCESS_RUN_DIR] = previousAxiProcessDir;
    try {
      // Tests have finished, but Vitest normally closes its browser after
      // global teardown. Its Chromium also holds files outside its profile.
      // Ask the actual owner to close it before looking for leftovers: never
      // exempt arbitrary Chromium processes or all of the runner's children.
      await Promise.all(project.vitest.projects.map((p) => p.browser?.provider.close()));
      // What a Chromium process left in its own folder goes with its browser;
      // a program still holding a file there is still found below.
      closeChromiumTemp(run.root);
      // The stand-in and the built command process belong to the run, not a
      // test, so neither is a leftover.
      if (dnsSd) rmSync(dirname(dnsSd), { recursive: true, force: true });
      rmSync(axiProcessDir, { recursive: true, force: true });
      const leaked = await closeRunTempRoot(run, 0, BROWSER_ENTRIES);
      const report = leakReport("unit", leaked);
      if (report) throw new Error(report);
    } catch (error) {
      // Vitest prints a teardown error but keeps the run's exit code.
      process.exitCode = 1;
      throw error;
    } finally {
      if (previousHold === undefined) delete process.env.INFINITARY_LOAD_HOLD;
      else process.env.INFINITARY_LOAD_HOLD = previousHold;
      if (previousPassed === undefined) delete process.env[PASSED_HOLD_ENV];
      else process.env[PASSED_HOLD_ENV] = previousPassed;
      runPlace.close();
    }
  };
}
