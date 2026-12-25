/**
 * The intake shadow's agent steps when a run is started again on GitHub, run for real
 * (docs/outside-intake.md, "On GitHub, in shadow"): the workflow's own shell and values against a
 * stand-in Claude Code. The intent is INF-17301: starting only a run's failed jobs again reuses the
 * first attempt's list, so its agents ran batches the day's ledger had not counted.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

type Job = {
  outputs?: Record<string, string>;
  env?: Record<string, string>;
  steps: { run?: string; env?: Record<string, string> }[];
};
const { jobs } = loadYamlFile(".github/workflows/intake-shadow.yml") as {
  jobs: Record<string, Job>;
};

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Runs job `id`'s agent step in attempt `now` of a run whose list last ran in attempt `listed`. */
function agentStep(id: string, { listed, now }: { listed: number; now: number }) {
  const temp = mkdtempSync(join(tmpdir(), "intake-rerun-"));
  dirs.push(temp);
  const bin = join(temp, "claude-code/node_modules/.bin");
  for (const dir of [bin, join(temp, "out"), join(temp, "checkout")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(join(temp, "items.json"), "{}");
  const answer = JSON.stringify({ type: "result", num_turns: 1, result: '{"items":[]}' });
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\ncat >/dev/null\ntouch "${temp}/started"\necho '${answer}'\n`,
    { mode: 0o755 },
  );
  const known = {
    needs: {
      list: {
        outputs: {
          attempt: workflowString(jobs.list!.outputs!.attempt!, {
            github: { run_attempt: listed },
          }),
        },
      },
    },
    github: { run_attempt: now },
    matrix: { batch: { index: 1, items: "330,350" } },
    secrets: { CLAUDE_CODE_OAUTH_TOKEN: "plan-token" },
  };
  const job = jobs[id]!;
  const step = job.steps.find((s) => s.run?.includes("shadow/agent.mjs"))!;
  const env = Object.entries({ ...job.env, ...step.env }).map(([k, v]) => [
    k,
    workflowString(v, known),
  ]);
  // A pipe from Node is a socket, on which bash reads the person's rc file and drops this PATH.
  const ran = spawnSync("bash", ["--norc", "-e", "-c", step.run!], {
    encoding: "utf8",
    env: {
      PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
      RUNNER_TEMP: temp,
      GITHUB_WORKSPACE: join(temp, "checkout"),
      GITHUB_RUN_ATTEMPT: String(now),
      ...Object.fromEntries(env),
    },
  });
  return { status: ran.status, said: ran.stdout, started: existsSync(join(temp, "started")) };
}

describe("an intake shadow run started again", { timeout: 20_000 }, () => {
  it.each(["read", "draft", "check"])(
    "starts the %s job's agent only in the attempt whose list counted its batch",
    (id) => {
      expect(agentStep(id, { listed: 1, now: 1 })).toMatchObject({ status: 0, started: true });
      // A new attempt that runs the list again, as after a list that failed.
      expect(agentStep(id, { listed: 2, now: 2 })).toMatchObject({ status: 0, started: true });
      // Re-run failed jobs: the new attempt reuses the first one's list.
      const failedOnly = agentStep(id, { listed: 1, now: 2 });
      expect(failedOnly.started).toBe(false);
      expect(failedOnly.status).not.toBe(0);
      expect(failedOnly.said).toMatch(/^::error::.*Start a new run/m);
    },
  );
});
