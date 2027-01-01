/**
 * The fences of GitHub's review of outside pull requests (docs/outside-intake.md, "Reviewed on
 * GitHub"; docs/public-ci.md, "Intake"). The intent is INF-20364's approved plan, part 3: the
 * reviewer runs "on the intake-agents plan token, through scripts/intake/shadow/agent.mjs", "has no
 * shell, web or write tool and never checks out the pull request", "3 at once", and the sender
 * "holds no key"; and the maintainer's choice of Dec 30, 2026, "Improve it and test again": "a job
 * with no key runs main's own scripts on each change", "several readers each look for one kind of
 * fault", and "the reviews GitHub now makes every 30 minutes and posts nowhere" stop.
 */

import { describe, expect, it } from "vitest";
import { LOOKS } from "../scripts/intake/review/gate";
import { JOBS, WORKFLOW } from "../scripts/intake/review/list";
import { AT_ONCE } from "../scripts/intake/review/queue";
import { GITHUB_REVIEWS } from "../scripts/intake/sending.mjs";
import {
  claudeArgs,
  FORBIDDEN_TOOLS,
  ROLES,
  settingsFor,
} from "../scripts/intake/shadow/agent.mjs";
import { loadYamlFile, workflowValue } from "./helpers/releaseWorkflows";

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Job = {
  name: string;
  if?: string;
  "runs-on": string;
  environment?: string;
  permissions?: Record<string, string>;
  "timeout-minutes"?: number;
  strategy?: { "max-parallel"?: number; matrix?: Record<string, unknown> };
  env?: Record<string, string>;
  steps: Step[];
};
const workflow = loadYamlFile(".github/workflows/outside-review.yml") as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: Record<string, Job>;
};
const jobs = Object.entries(workflow.jobs);
const TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";
/** The role each agent job names, as its command spells it. */
const AGENTS = { review: "reviewer", look: '"$ROLE"', second: "confirmer" } as const;

describe("the workflow that reviews outside pull requests", () => {
  it("starts by hand alone while nothing it says is posted, one run at a time", () => {
    expect(GITHUB_REVIEWS).toBe(false);
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.concurrency).toEqual({ group: "outside-review", "cancel-in-progress": false });
  });

  it("checks out main alone, on GitHub's own Ubuntu, with a time cap", () => {
    for (const [id, job] of jobs) {
      expect(job["runs-on"], id).toBe("ubuntu-24.04");
      expect(job["timeout-minutes"], id).toBeGreaterThan(0);
      for (const step of job.steps) {
        expect(step.run ?? "", id).not.toMatch(/\$\{\{/);
        if (!step.uses?.startsWith("actions/checkout@")) continue;
        expect(step.with?.ref, id).toBeUndefined();
        expect(step.with?.repository, id).toBeUndefined();
        expect(step.with?.["persist-credentials"], id).toBe(false);
      }
    }
  });

  // Only the jobs named here may reach a cache, which an earlier run can have written. An action of
  // this repository's own can hold one unseen, so each counts as one.
  it("uses a cache in the checks job alone, for pnpm, before the change is on the machine", () => {
    const reaches = (step: Step) =>
      /^\.|cache/i.test(step.uses ?? "") || step.with?.cache !== undefined;
    expect(
      jobs.flatMap(([id, { steps }]) => steps.filter(reaches).map(({ uses }) => `${id} ${uses}`)),
    ).toEqual(["checks ./.github/actions/pnpm"]);
    const steps = workflow.jobs.checks!.steps;
    const fetched = steps.findIndex((step) => step.name === "Fetch the version as git objects");
    expect(fetched).toBeGreaterThan(-1);
    expect(steps.findIndex(reaches)).toBeLessThan(fetched);
  });

  it("gives a write to the posting job alone, on main alone, and only once something is to be said", () => {
    const writes = jobs.flatMap(([id, job]) =>
      Object.entries(job.permissions ?? {}).flatMap(([scope, level]) =>
        level === "read" ? [] : [`${id} ${scope}: ${level}`],
      ),
    );
    expect(writes).toEqual(["post issues: write", "post pull-requests: write"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const runs = (ref: string, posts: string, result = "success", versions = "") =>
      workflowValue(workflow.jobs.post!.if!, {
        github: { ref },
        inputs: { versions },
        needs: { decide: { result, outputs: { posts } } },
      });
    expect(runs("refs/heads/main", "true")).toBe(true);
    expect(runs("refs/heads/try", "true")).toBe(false);
    expect(runs("refs/heads/main", "false")).toBe(false);
    expect(runs("refs/heads/main", "true", "failure")).toBe(false);
    // A trial posts nothing: INF-20447's goal, "run the trial on main, posting nothing".
    expect(runs("refs/heads/main", "true", "success", "50@…")).toBe(false);
  });

  it("names the plan's token only in the agent steps, in jobs of the intake environment", () => {
    for (const [id, job] of jobs) {
      const naming = job.steps.filter((step) => JSON.stringify(step).includes(TOKEN));
      const role = AGENTS[id as keyof typeof AGENTS];
      expect(job.environment, id).toBe(role && "intake-agents");
      expect(naming, id).toHaveLength(role ? 1 : 0);
      if (!role) continue;
      expect(naming[0]!.run, id).toContain(`node scripts/intake/shadow/agent.mjs --role ${role} `);
      expect(naming[0]!.env, id).toEqual({ [TOKEN]: `\${{ secrets.${TOKEN} }}` });
      expect(job.env!.LIST_ATTEMPT, id).toBe("${{ needs.list.outputs.attempt }}");
      expect(job.permissions, id).toEqual({ contents: "read" });
    }
    expect(JSON.stringify(workflow).split("secrets.")).toHaveLength(4);
    expect(workflow.jobs.look!.strategy!.matrix!.role).toEqual([...LOOKS]);
  });

  it("gives every reader file reads inside the checkout and nothing else", () => {
    for (const role of ["reviewer", ...LOOKS, "confirmer"]) {
      const { tools, model } = ROLES[role as keyof typeof ROLES];
      expect(tools).toEqual(["Read", "Glob", "Grep"]);
      expect(model).toBe("claude-opus-5-5");
      const { allow, deny } = settingsFor(role, "/work/checkout").permissions;
      expect(allow).toEqual(["Read(./**)", "Glob", "Grep"]);
      expect(deny).toEqual(expect.arrayContaining([...FORBIDDEN_TOOLS, "Read(./.git/**)"]));
      const args = claudeArgs(role, { settingsFile: "/s.json", promptFile: "/p.md" });
      expect(args[args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
      expect(args).toContain("--strict-mcp-config");
    }
  });

  it("runs at most three of each reader at once, in jobs the day's count finds by name", () => {
    for (const id of Object.keys(AGENTS))
      expect(workflow.jobs[id]!.strategy!["max-parallel"], id).toBe(AT_ONCE);
    const named = (id: string) =>
      workflow.jobs[id]!.name.replace("${{ matrix.role }}", "states").replace(
        "${{ matrix.pick.index }}",
        "2",
      );
    expect(WORKFLOW).toBe("outside-review.yml");
    expect(named("list")).toBe(`Manual request · ${JOBS.list}`);
    expect(named("review")).toMatch(JOBS.unit);
    for (const id of ["list", "checks", "look", "second", "decide", "post"])
      expect(named(id), id).not.toMatch(JOBS.unit);
  });
});
