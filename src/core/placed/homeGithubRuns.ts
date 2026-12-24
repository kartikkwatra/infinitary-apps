import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DECIDE_TIMEOUT_MS, type DecisionModels } from "../decisions/decisionModel";
import { githubCliFor } from "../forge";
import { ghCodespaces } from "./codespaces";
import { githubRunQuestion, githubRunState } from "./githubRunChoice";
import { GithubRuns } from "./githubRuns";
import { gitleaksProgram, scanForSecrets } from "./githubRunScan";
import { JOURNAL_FILE } from "./loadJournal";
import type { LoadLine } from "./loadLine";

/** The home computer's `GithubRuns`, on its GitHub CLI sign-in and decision models. */
export function startHomeGithubRuns(host: {
  paths: { userData: string; crewmatesDir: string };
  packaged: boolean;
  line: LoadLine;
  decisions: Pick<DecisionModels, "decide">;
}): GithubRuns {
  const folder = join(host.paths.userData, "load");
  const cli = githubCliFor({ packaged: host.packaged });
  const runs = new GithubRuns({
    stateFile: join(folder, "github-runs.json"),
    line: host.line,
    codespaces: ghCodespaces({
      program: () => cli.find(),
      folder: join(folder, "ssh"),
      install: () => installName(folder),
    }),
    home: homedir(),
    scan: async (files) => scanForSecrets(await gitleaksProgram(join(folder, "tools")), files),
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

/** A random name kept with this app's data, never the computer's own name. */
async function installName(folder: string): Promise<string> {
  const file = join(folder, "github-runs-name");
  const kept = await readFile(file, "utf8").catch(() => "");
  if (kept) return kept;
  const name = createHash("sha256").update(randomUUID()).digest("hex").slice(0, 6);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(file, name, { mode: 0o600 });
  return name;
}
