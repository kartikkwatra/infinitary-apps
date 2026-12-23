import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { forgeOf } from "@shared/forge";
import type { RepoView } from "@shared/repos";
import { DECIDE_TIMEOUT_MS, type DecisionModels } from "../decisions/decisionModel";
import type { Forge } from "../forge";
import type { ForgeWorkflowDispatch, ForgeWorkflows } from "../forge/workflows";
import { githubRunQuestion, githubRunState } from "./githubRunChoice";
import { type GithubRepo, GithubRuns } from "./githubRuns";
import { JOURNAL_FILE } from "./loadJournal";
import type { LoadLine } from "./loadLine";

/** The home computer's `GithubRuns`, on its projects, sign-ins and decision models. */
export function startHomeGithubRuns(host: {
  paths: { userData: string; crewmatesDir: string };
  repoOfTask: (taskId: string) => string | null | undefined;
  repos: { get: (id: string) => RepoView | undefined };
  forgeFor: (repo: RepoView) => Forge;
  line: LoadLine;
  decisions: Pick<DecisionModels, "decide">;
}): GithubRuns {
  const repoById = (repoId: string): GithubRepo | undefined => {
    const repo = host.repos.get(repoId);
    if (!repo) return undefined;
    const forge = host.forgeFor(repo);
    const { kind, owner, name } = forgeOf(repo.origin);
    const { findProject, branchHead, deleteBranch, workflows } = forge;
    if (
      (forge.kind !== "github" && kind !== "github") ||
      !owner ||
      !name ||
      !findProject ||
      !branchHead ||
      !deleteBranch ||
      !dispatches(workflows)
    )
      return undefined;
    return {
      fullName: `${owner}/${name}`,
      repoId,
      forge: {
        workflows,
        findProject: findProject.bind(forge),
        defaultBranch: forge.defaultBranch.bind(forge),
        branchHead: branchHead.bind(forge),
        deleteBranch: deleteBranch.bind(forge),
      },
    };
  };
  const folder = join(host.paths.userData, "load");
  const runs = new GithubRuns({
    stateFile: join(folder, "github-runs.json"),
    line: host.line,
    repo: (taskId) => {
      const repoId = host.repoOfTask(taskId);
      return repoId ? repoById(repoId) : undefined;
    },
    repoById,
    decide: async (taskId, facts) => {
      const { where } = await host.decisions.decide(
        { purpose: "github-runs", use: "github-runs", taskId },
        githubRunState(facts),
        { where: githubRunQuestion() },
        AbortSignal.timeout(DECIDE_TIMEOUT_MS),
      );
      return where?.outcome === "answered" && where.value === "github";
    },
    journal: () => readFile(join(folder, JOURNAL_FILE), "utf8").catch(() => ""),
    resultsDir: (taskId, id) => join(host.paths.crewmatesDir, taskId, "temp", "github-runs", id),
  });
  runs.start();
  return runs;
}

function dispatches(
  workflows: ForgeWorkflows | undefined,
): workflows is ForgeWorkflows & ForgeWorkflowDispatch {
  return !!workflows && "dispatch" in workflows;
}
