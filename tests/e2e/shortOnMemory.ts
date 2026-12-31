import { join } from "node:path";
import { expect } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { AUTOMATIC_COMPUTER, UNCOMPARED_WAIT } from "../../src/shared/placement";
import type { TaskDetail } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { seedRepo } from "./githubStub";
import { type LaunchedApp, type LaunchOptions, launchApp, SHORT_TICK } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { holdCpuBusy, homeReading, replayedCpu } from "./placementCpu";
import { replayMemoryShort } from "./placementMemory";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { seedQuotaFixture } from "./quotaFixtures";
import { taskKey } from "./rails";
import { starterFor } from "./starters";

/**
 * An Automatic project's tasks on a Mac short on memory (docs/routing.md,
 * "One task at a time on a Mac short on memory"): the project, the crew's
 * model, the stood-in level and recorded reading, and letting a held
 * crewmate's turn end.
 */
export const PROJECT = "ledger";
export const PROJECT_ID = "repo-ledger";

/**
 * The size the project declares for its tasks. The journey proves the wait
 * and the start against this computer's own memory, so the task asks only
 * for room every computer the suite runs on has spare beside the app and
 * the suite: a standard task asks 2 GiB above the margin, and GitHub's 7 GB
 * Mac read 1.98 GiB there (INF-6336). Counting only empty pages (FI3-1733)
 * still leaves no room even for this size.
 */
export const PROFILE = "conversation";

export async function placementState(detail: () => Promise<TaskDetail>): Promise<string> {
  const task = await detail();
  if (task.startedAt !== null) return "started";
  const words = task.runsOn?.reason;
  return words ?? UNCOMPARED_WAIT.words;
}

/**
 * The crew's model is a real routing choice, as a person's is: an isolated
 * Grok key whose catalog entry the router picks, served by the mock
 * provider (retrieval-routing.spec.ts seeds its lookup model the same way).
 *
 * @journey-area src/core/pi/accountVault.ts
 */
export function seedGrokCrew(userDataDir: string): Pick<LaunchOptions, "env" | "modelsJson"> {
  const model = starterFor("xai", "medium");
  const quota = join(userDataDir, "quota");

  const generatedAt = new Date().toISOString();
  seedQuotaFixture(
    quota,
    { generatedAt, providers: [] },
    {
      generatedAt,
      models: [{ provider: "grok", id: model, label: "Mock Grok", effectivePercentRemaining: 80 }],
    },
  );

  seedAccountStore(userDataDir, "xai", "acct_crew", { recursive: true });
  seedAccountAuth(
    userDataDir,
    "xai",
    "acct_crew",
    { xai: { type: "api_key", key: "disposable-key" } },
    {},
  );
  seedAccountRegistry(
    userDataDir,
    [
      {
        id: "acct_crew",
        providerId: "xai",
        kind: "api_key",
        label: "Crew",
        enabled: true,
        createdAt: 1,
      },
    ],
    {},
    {},
  );
  return {
    env: { INFINITARY_QUOTA_FIXTURE_DIR: quota },
    modelsJson: (port) => {
      const config = JSON.parse(mockModelsJson(port));
      config.providers.xai = {
        ...config.providers[MOCK_PROVIDER_ID],
        models: [{ id: model, name: "Mock Grok", input: ["text", "image"] }],
      };
      return JSON.stringify(config);
    },
  };
}

/**
 * A project that lives on a host, set to Automatic, as every such project is by default.
 *
 * @journey-area src/core/placed/
 */
export function seedAutomaticProject(userDataDir: string, throughVersion?: number): void {
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir, throughVersion);
  seedProject(db, {
    id: PROJECT_ID,
    path: repoDir,
    name: PROJECT,
    setupKind: "clone",
    origin: `https://github.com/o/${PROJECT}.git`,
    delivery: "direct-pr",
    rigor: "quick",
    runsOn: AUTOMATIC_COMPUTER,
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
}

/** The project's tasks declare `PROFILE`, as a person's Computer requirements setting saves it. */
export async function declareProfile(app: LaunchedApp): Promise<void> {
  const repo = await app.page.evaluate(
    ([id, profile]) =>
      window.infinitary.repos.configure(id, { placementRequirements: { profile } }),
    [PROJECT_ID, PROFILE] as const,
  );
  expect(repo.placementRequirements).toEqual({ profile: PROFILE });
}

export async function askForTask(
  app: LaunchedApp,
  title: string,
): Promise<{ key: string; id: string | undefined }> {
  const input = promptInput(app.page);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await input.press("Enter");
  const key = await taskKey(app.page, title);
  const id = (await app.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
    (task) => task.key === key,
  )?.id;
  return { key, id };
}

export type Asked = { key: string; detail: () => Promise<TaskDetail> };

/** Asks for the task `title` names and reads its record from then on. */
export async function askForRead(app: LaunchedApp, title: string): Promise<Asked> {
  const { key, id } = await askForTask(app, title);
  return {
    key,
    detail: () => app.page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id ?? ""),
  };
}

export async function expectState(task: Asked, state: string): Promise<void> {
  await expect.poll(() => placementState(task.detail), { timeout: 90_000 }).toBe(state);
}

/**
 * The app on a Mac short on memory: macOS's level stood in, a recorded
 * reading of a Mac macOS warned on, and idle processors.
 */
export async function launchShortOnMemory(
  prefix: string,
  pressure: "warning" | "critical",
  scenarios: NonNullable<LaunchOptions["scenarios"]>,
  crew: (userDataDir: string) => Pick<LaunchOptions, "env" | "modelsJson"> = () => ({}),
): Promise<LaunchedApp> {
  const userDataDir = scratchDir(prefix);
  seedAutomaticProject(userDataDir);
  const seeded = crew(userDataDir);
  const app = await launchApp({
    scenarios,
    userDataDir,
    withMockProvider: true,
    ...seeded,
    env: { ...seeded.env, ...SHORT_TICK, INFINITARY_MEMORY_PRESSURE: pressure },
  });
  await declareProfile(app);
  const memory = await replayMemoryShort(app);
  await (await holdCpuBusy(app))();
  await expect
    .poll(() => homeReading(app), { timeout: 90_000 })
    .toMatchObject({
      status: "fresh",
      observation: {
        cpu: replayedCpu("available"),
        memory: { ...memory, memoryPressure: pressure },
      },
    });
  return app;
}

/** Lets one held crewmate turn end, once the app has asked its model. */
export async function endOneTurn(app: LaunchedApp): Promise<void> {
  const mock = app.mockProvider;
  if (!mock) throw new Error("Holding a turn needs the mock provider");
  await expect.poll(() => mock.heldThreadAnswers(), { timeout: 45_000 }).toBeGreaterThan(0);
  mock.releaseThreadAnswer(1);
}
