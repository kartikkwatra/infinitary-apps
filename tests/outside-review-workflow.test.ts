/**
 * The fences of GitHub's review of outside pull requests (docs/outside-intake.md, "Reviewed on
 * GitHub"; docs/public-ci.md, "Intake"). The intent is INF-20364's approved plan, part 3: the
 * reviewer runs "on the intake-agents plan token, through scripts/intake/shadow/agent.mjs", "has no
 * shell, web or write tool and never checks out the pull request", "3 at once", and the sender
 * "holds no key".
 */

import { describe, expect, it } from "vitest";
import { JOBS, WORKFLOW } from "../scripts/intake/review/list";
import { AT_ONCE } from "../scripts/intake/review/queue";
import {
  claudeArgs,
  FORBIDDEN_TOOLS,
  ROLES,
  settingsFor,
} from "../scripts/intake/shadow/agent.mjs";
import { loadYamlFile, workflowValue } from "./helpers/releaseWorkflows";

type Step = {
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
  strategy?: { "max-parallel"?: number };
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
const AGENTS = { review: "reviewer", second: "confirmer" } as const;

describe("the workflow that reviews outside pull requests", () => {
  it("starts on a timer and by hand, one run at a time, never on a pull request's event", () => {
    expect(Object.keys(workflow.on).toSorted()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.concurrency).toEqual({ group: "outside-review", "cancel-in-progress": false });
  });

  it("checks out main alone, on GitHub's own Ubuntu, with a time cap and no cache", () => {
    for (const [id, job] of jobs) {
      expect(job["runs-on"], id).toBe("ubuntu-24.04");
      expect(job["timeout-minutes"], id).toBeGreaterThan(0);
      for (const step of job.steps) {
        expect(step.uses ?? "", id).not.toMatch(/^actions\/cache/);
        expect(step.with?.cache, id).toBeUndefined();
        expect(step.run ?? "", id).not.toMatch(/\$\{\{/);
        if (!step.uses?.startsWith("actions/checkout@")) continue;
        expect(step.with?.ref, id).toBeUndefined();
        expect(step.with?.repository, id).toBeUndefined();
        expect(step.with?.["persist-credentials"], id).toBe(false);
      }
    }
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

  it("names the plan's token only in the two agent steps, in jobs of the intake environment", () => {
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
    expect(JSON.stringify(workflow).split("secrets.")).toHaveLength(3);
  });

  it("gives both readers file reads inside the checkout and nothing else", () => {
    for (const role of Object.values(AGENTS)) {
      const { tools, model } = ROLES[role];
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
      workflowValue(
        workflow.jobs[id]!.name.replace(/\$\{\{ matrix\.pick\.index \}\}/, "2").replace(
          /^\$\{\{([\s\S]*)\}\}([\s\S]*)$/,
          "${{ format('{0}$2', ($1)) }}",
        ),
        { github: { event_name: "schedule" } },
      );
    expect(WORKFLOW).toBe("outside-review.yml");
    expect(named("list")).toBe(`Every 30 minutes · ${JOBS.list}`);
    expect(named("review")).toMatch(JOBS.unit);
    for (const id of ["list", "second", "decide", "post"])
      expect(named(id), id).not.toMatch(JOBS.unit);
  });
});
