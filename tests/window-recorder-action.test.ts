import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import {
  ActionsCacheStandIn,
  cachePaths,
  type RunnerKind,
  runnerFolders,
} from "./helpers/actionsCacheStandIn";
import { loadYamlFile, workflowString, workflowValue } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * .github/actions/window-recorder installs Playwright's FFmpeg build from the
 * Actions cache. A held batch's Mac confirm job on GitHub's Mac lost its three
 * rounds when Playwright's download hosts did not resolve, and main's Mac
 * journeys run on the placement service's virtual Macs, whose home, where
 * Playwright keeps the build, differs (docs/testing.md, "One cache path on
 * every runner"). These run the action's own steps, with the project's
 * Playwright, on each runner's folders, carry what its cache paths name as the
 * Actions cache does, and point Playwright's downloads at a port nothing
 * listens on.
 */

const repoRoot = join(__dirname, "..");

// Each case starts the project's Playwright up to six times, about a second each (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 40_000 });

type Step = {
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
const { runs } = loadYamlFile(".github/actions/window-recorder/action.yml") as {
  runs: {
    steps: [
      recorder: Step,
      restore: Step,
      place: Step,
      install: Step,
      keep: Step,
      save: Step,
      clean: Step,
    ];
  };
};
const [recorder, restore, place, install, keep, save, clean] = runs.steps;

/** Every Playwright download host, as one that never answers. */
const unreachable = { PLAYWRIGHT_DOWNLOAD_HOST: "http://127.0.0.1:9" };

describe(".github/actions/window-recorder", () => {
  let folder: string;

  beforeEach(() => {
    folder = scratchDir("infinitary-window-recorder-action-");
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  function runner(name: string, kind: RunnerKind) {
    return runnerFolders(join(folder, name), kind);
  }
  type Runner = ReturnType<typeof runner>;

  /** A step as a runner runs it: from the checkout, with that runner's home and workspace. */
  function runStep(step: Step, at: Runner, env: Record<string, string> = {}) {
    const { XDG_CACHE_HOME: _, PLAYWRIGHT_BROWSERS_PATH: __, ...host } = hostEnv();
    return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run ?? ""], {
      cwd: repoRoot,
      env: {
        ...host,
        PATH: `${dirname(process.execPath)}${delimiter}${host.PATH ?? ""}`,
        HOME: at.home,
        GITHUB_WORKSPACE: at.workspace,
        RUNNER_OS: "macOS",
        RUNNER_ARCH: "ARM64",
        ...unreachable,
        ...env,
      },
      encoding: "utf8",
    });
  }

  function passes(step: Step, at: Runner, env: Record<string, string> = {}) {
    const result = runStep(step, at, env);
    expect(result.status, result.stderr).toBe(0);
  }

  /** The first step's outputs on `at`. */
  function runRecorder(at: Runner): Record<string, string> {
    const output = join(at.temp, "recorder-output");
    writeFileSync(output, "");
    passes(recorder, at, { GITHUB_OUTPUT: output });
    return Object.fromEntries(
      readFileSync(output, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
  }

  /** A step's env as the runner hands it over, its expressions evaluated. */
  function stepEnv(step: Step, context: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(
      Object.entries(step.env ?? {}).map(([name, value]) => [name, workflowString(value, context)]),
    );
  }

  /**
   * The build where Playwright's install leaves it, marker last: the
   * download itself is the one thing these runs cannot reach.
   */
  function fetched(dir: string): string {
    mkdirSync(dir, { recursive: true });
    const body = "#!/bin/sh\necho ffmpeg\n";
    writeFileSync(join(dir, "ffmpeg"), body, { mode: 0o755 });
    writeFileSync(join(dir, "INSTALLATION_COMPLETE"), "");
    return body;
  }

  it("installs on GitHub's Mac, with no download host, the build a virtual Mac saved", () => {
    const cache = new ActionsCacheStandIn();

    // A virtual Mac, as main's journeys run: no build kept, none restored.
    const main = runner("main", "a virtual Mac");
    const ours = runRecorder(main);
    expect(ours.kept).toBe("false");
    expect(relative(main.home, ours.dir ?? "").startsWith("..")).toBe(false);
    expect(ours.key).toBe(`playwright-ffmpeg-macOS-ARM64-${basename(ours.dir ?? "")}`);
    const missed = {
      steps: {
        recorder: { outputs: ours, outcome: "success" },
        restore: { outcome: "success", outputs: { "cache-hit": "false" } },
      },
    };
    expect(workflowValue(restore.if ?? "", missed)).toBe(true);
    expect(
      cache.restore(
        workflowString(restore.with?.key ?? "", missed),
        cachePaths(workflowString(restore.with?.path ?? "", missed)),
        main.workspace,
      ).hit,
    ).toBe(false);
    expect(workflowValue(place.if ?? "", missed)).toBe(false);
    // With nothing restored the install has to download, and fails where no host answers.
    expect(runStep(install, main).status).not.toBe(0);
    const body = fetched(ours.dir ?? "");
    expect(workflowValue(keep.if ?? "", missed)).toBe(true);
    passes(keep, main, stepEnv(keep, missed));
    const kept = { steps: { ...missed.steps, keep: { outcome: "success" } } };
    expect(workflowValue(save.if ?? "", kept)).toBe(true);
    const name = basename(ours.dir ?? "");
    expect(
      cache.save(
        workflowString(save.with?.key ?? "", kept),
        cachePaths(workflowString(save.with?.path ?? "", kept)),
        main.workspace,
      ),
    ).toEqual([
      `.actions-cache/window-recorder/${name}/INSTALLATION_COMPLETE`,
      `.actions-cache/window-recorder/${name}/ffmpeg`,
    ]);
    passes(clean, main, stepEnv(clean, kept));
    expect(existsSync(join(main.workspace, ".actions-cache"))).toBe(false);

    // GitHub's Mac, as a batch's confirm job runs: it reads that entry.
    const lane = runner("lane", "GitHub's Mac");
    const next = runRecorder(lane);
    expect(next.key).toBe(ours.key);
    expect(next.kept).toBe("false");
    const asked = { steps: { recorder: { outputs: next, outcome: "success" } } };
    expect(workflowValue(restore.if ?? "", asked)).toBe(true);
    const { hit } = cache.restore(
      workflowString(restore.with?.key ?? "", asked),
      cachePaths(workflowString(restore.with?.path ?? "", asked)),
      lane.workspace,
    );
    expect(hit).toBe(true);
    const restored = {
      steps: { ...asked.steps, restore: { outcome: "success", outputs: { "cache-hit": "true" } } },
    };
    expect(workflowValue(place.if ?? "", restored)).toBe(true);
    passes(place, lane, stepEnv(place, restored));
    // Playwright's own install, which reaches no host and finds the build installed.
    passes(install, lane);
    expect(workflowValue(keep.if ?? "", restored)).toBe(false);
    expect(
      workflowValue(save.if ?? "", { steps: { ...restored.steps, keep: { outcome: "skipped" } } }),
    ).toBe(false);
    passes(clean, lane, stepEnv(clean, restored));

    // In the lane's own cache folder, where Playwright reads it, and nowhere in its workspace.
    expect(relative(lane.home, next.dir ?? "").startsWith("..")).toBe(false);
    expect(readFileSync(join(next.dir ?? "", "ffmpeg"), "utf8")).toBe(body);
    expect(existsSync(join(lane.workspace, ".actions-cache"))).toBe(false);
    expect(runRecorder(lane).kept).toBe("true");
  });

  it("skips the restore on a machine that keeps the build", () => {
    const at = runner("kept", "a virtual Mac");
    fetched(runRecorder(at).dir ?? "");
    const outputs = runRecorder(at);
    expect(outputs.kept).toBe("true");
    const context = { steps: { recorder: { outputs, outcome: "success" } } };
    expect(workflowValue(restore.if ?? "", context)).toBe(false);
    passes(install, at);
  });
});
