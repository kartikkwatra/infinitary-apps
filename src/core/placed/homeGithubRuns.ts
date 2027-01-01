import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DECIDE_TIMEOUT_MS, type DecisionModels } from "../decisions/decisionModel";
import type { HomeDevices } from "../devices/homeDevices";
import { githubCliFor } from "../forge";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { AutomaticPlacement } from "./automaticPlacement";
import { ghCodespaces, socketsFolder } from "./codespaces";
import { lineReadings } from "./computerNotices";
import { githubRunQuestion, githubRunState, ownRunQuestion, ownRunState } from "./githubRunChoice";
import { gitleaksProgram, scanForSecrets } from "./githubRunScan";
import { GithubRuns } from "./githubRuns";
import { JOURNAL_FILE } from "./loadJournal";
import { type LoadLine, MOVED_PLACE_MS } from "./loadLine";
import { ownComputers } from "./ownComputers";

/** The home computer's `GithubRuns`, on its GitHub CLI sign-in and decision models. */
export function startHomeGithubRuns(host: {
  paths: { userData: string; crewmatesDir: string };
  app: { packaged: boolean };
  loadLine: LoadLine;
  decisions: Pick<DecisionModels, "decide">;
}): GithubRuns {
  const folder = join(host.paths.userData, "load");
  const cli = githubCliFor({ packaged: host.app.packaged });
  const runs = new GithubRuns({
    stateFile: join(folder, "github-runs.json"),
    line: {
      snapshot: () => host.loadLine.snapshot(),
      handOver: (id, computer) => host.loadLine.handOver(id, computer),
      peak: (id) => host.loadLine.leftPeak(id),
      githubDone: (id) => host.loadLine.githubDone(id),
      takeBack: (id) => host.loadLine.takeBack(id),
      takeContainerRuns: () => host.loadLine.takeContainerRuns(),
    },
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

/** Lets the router send runs to the person's own computers too, over the sign-ins already held. */
export function attachComputers(
  runs: GithubRuns,
  host: {
    paths: { userData: string };
    decisions: Pick<DecisionModels, "decide">;
    homeDevices: Pick<HomeDevices, "computerResourceFeed" | "pairing" | "work">;
    tasks: Pick<TaskService, "get" | "listActive">;
    repos: Pick<RepoRegistry, "get">;
    automaticPlacement: Pick<AutomaticPlacement, "runRefusal">;
  },
): void {
  const { pairing } = host.homeDevices;
  const folder = join(host.paths.userData, "load");
  runs.attachComputers(
    ownComputers({
      ...lineReadings(host.homeDevices, host.homeDevices.work),
      comingTo: (id) =>
        host.tasks.listActive().some((record) => {
          const move = record.shape?.computer_move;
          if (move?.to === id) return move.phase === "waiting" || move.phase === "moving";
          const landed = record.shape?.wait_move?.landed;
          return record.deviceId === id && Date.now() - (landed ?? 0) < MOVED_PLACE_MS;
        }),
      refusal: async (taskId, { id, label }) => {
        const record = host.tasks.get(taskId);
        const repo = record?.repoId ? host.repos.get(record.repoId) : undefined;
        return record && host.automaticPlacement.runRefusal(record, repo, id, label);
      },
      sooner: async (taskId, facts) => {
        const { turn } = await host.decisions.decide(
          { purpose: "github-runs", use: "github-runs", taskId },
          ownRunState(facts),
          { turn: ownRunQuestion() },
          AbortSignal.timeout(DECIDE_TIMEOUT_MS),
        );
        return turn?.outcome === "answered" && turn.value === "other";
      },
      addresses: (id) => {
        const own = pairing.sshConnections().filter(({ deviceId }) => deviceId === id);
        return [...new Set([...own.map(({ address }) => address), ...pairing.trustedAddresses()])];
      },
      sshOptions: (address) => pairing.sshOptions(address),
      sockets: async () => socketsFolder(await installName(folder)),
    }),
  );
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
