import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { loadYamlFile, root, workflowValue } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";
import { provideSetsid, stepCommand } from "./helpers/stepShell";

/**
 * INF-22219's ask: "On GitHub's hosted Linux machines a check that hangs up,
 * stops or kills its own process group ends its step with a readable log,
 * never the machine." GitHub's runner shares one process group with every
 * step, so each step that runs tests there gets a session of its own, and a
 * time limit for a test that only hangs (docs/testing/step-own-session.md).
 * Every step is read from the workflows, so one added later is held to it too.
 */

type Step = {
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  shell?: string;
  "timeout-minutes"?: number | string;
};
type Job = {
  "runs-on"?: unknown;
  strategy?: unknown;
  steps?: Step[];
  "timeout-minutes"?: number | string;
};

/** A line that runs tests: not one that lists, counts, summarizes or only names them. */
const RUNS_TESTS =
  /\bpnpm (?:test|check)\b|\bvitest run\b|\bplaywright test\b|\b(?:journey-runs|journey-groups|batch-confirm)\.ts\b|\be2e-alone\.ts --shard\b|\bunit-repeats\.ts\b.*--run\b/;
const runsTests = ({ run = "" }: Step) =>
  // A container's programs have process groups of their own, out of the runner's reach.
  !/\bdocker run\b/.test(run) &&
  run.split("\n").some((line) => !/^\s*(?:#|echo\b)/.test(line) && RUNS_TESTS.test(line));

/** Whether a step runs on Linux. verify.yml's one `lane` job is a Mac in every lane but `linux-checks`. */
function onLinux(job: Job, step: Step): boolean {
  if (!/ubuntu/.test(JSON.stringify([job["runs-on"], job.strategy ?? null]))) return false;
  if (!String(job["runs-on"]).includes("matrix.lane == 'linux-checks'")) return true;
  const contexts = { github: {}, inputs: {}, vars: {}, env: {} };
  const steps = { install: { outcome: "success" } };
  return Boolean(
    workflowValue(step.if ?? "true", { ...contexts, steps, matrix: { lane: "linux-checks" } }),
  );
}

const ymlFiles = readdirSync(join(root, ".github/workflows")).filter((file) =>
  file.endsWith(".yml"),
);
const jobs = ymlFiles.flatMap((file) =>
  Object.entries(
    (loadYamlFile(`.github/workflows/${file}`) as { jobs: Record<string, Job> }).jobs,
  ).map(([id, job]) => ({ where: `${file}, ${id}`, job })),
);
const actions = readdirSync(join(root, ".github/actions"))
  .filter((name) => existsSync(join(root, `.github/actions/${name}/action.yml`)))
  .map((name) => ({
    name,
    steps: (loadYamlFile(`.github/actions/${name}/action.yml`) as { runs: Job }).runs.steps ?? [],
  }));

const title = (step: Step) => step.name ?? step.run?.trim().split("\n")[0];
const jobSteps = jobs.flatMap(({ where, job }) =>
  (job.steps ?? [])
    .filter((step) => runsTests(step) && onLinux(job, step))
    .map((step) => ({ label: `${where}: ${title(step)}`, step, job })),
);
const actionSteps = actions.flatMap(({ name, steps }) =>
  steps.filter(runsTests).map((step) => ({ label: `${name}: ${title(step)}`, step })),
);

/** The ways through a step whose script chooses what it runs. */
function waysThrough(run: string): Record<string, string>[] {
  if (run.includes("$SUITE"))
    return [
      { SUITE: "full", LANE: "parallel" },
      { SUITE: "full", LANE: "desktop" },
      { SUITE: "alone", LANE: "alone" },
      { SUITE: "affected", LANE: "parallel" },
      { SUITE: "affected", LANE: "desktop" },
    ];
  if (run.includes("$PLATFORM"))
    return [
      { PLATFORM: "linux", JOURNEYS: "true" },
      { PLATFORM: "linux", JOURNEYS: "" },
    ];
  return [{}];
}

/**
 * Runs a step as GitHub's runner does, from a shell in the runner's process
 * group that says how the step ended, with a stand-in for the test runner:
 * once its own line has reached the step's log, it hangs up its process group.
 */
async function stepHungUp(step: Step, way: Record<string, string>): Promise<string> {
  const dir = scratchDir("infinitary-own-session-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const program = (name: string, lines: string[]) =>
    writeFileSync(join(bin, name), ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  const test = [
    'echo "the test ran"',
    "tries=0",
    'until grep -q "the test ran" "$STEP_LOG" || [ "$tries" -gt 2000 ]; do tries=$((tries + 1)); done',
    "kill -HUP 0",
  ];
  program("pnpm", test);
  program("node", [
    'case "$1" in',
    "scripts/park-pointer.ts) exit 0 ;;",
    // The browser tests' shell, which runs the step's script and may run it again.
    `scripts/stale-version.ts) exec "${process.execPath}" "$@" ;;`,
    "esac",
    ...test,
  ]);
  // on-screen.sh's screen, and the one a step starts itself, its number written once it is up.
  program("xvfb-run", ["shift 3", 'exec "$@"']);
  program("Xvfb", ["echo 99"]);
  program("google-chrome", []);
  program("microsoft-edge", []);
  provideSetsid(bin);

  const script = join(dir, "step.sh");
  writeFileSync(script, step.run ?? "");
  const log = join(dir, "log");
  const runner = spawn(
    "bash",
    [
      "-c",
      '"$@" > "$STEP_LOG" 2>&1; echo "the step ended with $?" >> "$STEP_LOG"',
      "runner",
      ...stepCommand(step.shell, script),
    ],
    {
      cwd: root,
      // A group of its own, so a step that shares it takes this shell, never the test run.
      detached: true,
      stdio: "ignore",
      env: {
        ...hostEnv(),
        PATH: `${bin}:${hostEnv().PATH}`,
        STEP_LOG: log,
        SCREEN: "2560x1600x24",
        FILES: "tests/on-screen.test.ts",
        RUNNER_TEMP: dir,
        GITHUB_ENV: join(dir, "env"),
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        ...way,
      },
    },
  );
  await once(runner, "close");
  return readFileSync(log, "utf8");
}

const cases = [...jobSteps, ...actionSteps].flatMap(({ label, step }) =>
  waysThrough(step.run ?? "").map((way) => ({
    label: [label, ...Object.values(way)].filter(Boolean).join(" · "),
    step,
    way,
  })),
);

describe("a Linux step that runs tests", () => {
  it("is found in each workflow and action that holds one", () => {
    const found = cases.map(({ label }) => label).join("\n");
    for (const part of [
      "ci.yml, code-checks: pnpm check",
      "ci.yml, reached-tests: ",
      "ci.yml, build: ",
      "verify.yml, lane: pnpm check",
      "verify.yml, linux-tests: ",
      "source-journeys.yml, source-desktop: Run the journeys",
      "batch-confirm: ",
    ])
      expect(found).toContain(part);
    // The Mac lanes of verify.yml's one job have no setsid and need none.
    expect(found.match(/^verify\.yml, lane: /gm)).toHaveLength(1);
  });

  it.each(cases)(
    "ends with its log, and leaves the runner up, when a test hangs up its own group: $label",
    async ({ step, way }) => {
      const log = await stepHungUp(step, way);
      expect(log).toContain("the test ran\n");
      // 128 and the hang-up's number, as a shell reports a program a signal ended.
      expect(log).toMatch(/^the step ended with 129$/m);
    },
  );

  // A test that stops its group ends only at a limit, and with none GitHub waits six hours.
  const limits = jobs.flatMap(({ where, job }) =>
    (job.steps ?? [])
      .filter(
        (step) => (runsTests(step) || step.uses?.endsWith("/batch-confirm")) && onLinux(job, step),
      )
      .flatMap((step) =>
        waysThrough(step.run ?? "").map((way) => ({
          label: [`${where}: ${title(step) ?? step.uses}`, ...Object.values(way)].join(" · "),
          minutes: Number(
            workflowValue(String(step["timeout-minutes"] ?? job["timeout-minutes"] ?? 360), {
              inputs: { suite: way.SUITE },
            }),
          ),
          // pnpm check takes about four minutes, a group of the whole journey suite 15 to 31, and
          // the longest job, the batch's confirm, runs every failed file three times.
          most: /\bpnpm check\b/.test(step.run ?? "") ? 15 : way.SUITE === "full" ? 60 : 150,
        })),
      ),
  );
  it.each(limits)("has a time limit near its work: $label", ({ minutes, most }) => {
    expect(minutes).toBeGreaterThan(0);
    expect(minutes).toBeLessThanOrEqual(most);
  });
});
