/**
 * A started task's change of reasoning effort (docs/task-record.md,
 * "Changing a started task's effort"; outside request #1964, part 2). The
 * captain's picks on its plan: a bare change applies when the current turn
 * ends, reopening the same conversation, and the effort is named through
 * the first mate. The footer shows the waiting change with Change now and
 * Keep <level>, and the Activity tab names who changed which effort to which.
 */

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CONTEXT_CONTINUE_TEXT } from "../../src/core/orchestrator/crewRenewals";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import * as m from "../../src/shared/i18n/messages.generated";
import { reasoningWord } from "../../src/shared/reasoning";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { waitForFirstmateIdle } from "./crew";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";
import { seedQuotaFixture } from "./quotaFixtures";
import { expandDock, nowRow, recordCard, recordFrame, recordTab } from "./rails";
import { HELD_MOVE_TURN_MARKER, heldMoveTurn } from "./scenarios/heldMoveTurn";
import { starterFor } from "./starters";
import { setThemeViaSettings } from "./theme";
import { pressKey, pressWindowKey, typeInto } from "./windowKeys";

const GROK = starterFor("xai", "medium");
const MODEL = "Mock Grok";

let app: LaunchedApp | undefined;
test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

function project(): string {
  const root = scratchDir("infinitary-e2e-effort-");
  const origin = join(root, "origin.git");
  const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd });
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  git(website, ["add", "-A"]);
  git(website, ["-c", "user.name=E2E", "-c", "user.email=e2e@localhost", "commit", "-qm", "start"]);
  git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  return website;
}

/** One xAI key and one reasoning model, so the session serves the effort it was asked for. */
async function launch(): Promise<LaunchedApp> {
  process.env.PI_OFFLINE = "1";
  const dir = scratchDir("infinitary-e2e-effort-home-");
  seedAccountStore(dir, "xai", "acct_crew");
  seedAccountAuth(dir, "xai", "acct_crew", { xai: { type: "api_key", key: "disposable-key" } });
  seedAccountRegistry(dir, [
    {
      id: "acct_crew",
      providerId: "xai",
      kind: "api_key",
      label: "Crew",
      enabled: true,
      createdAt: 1,
    },
  ]);
  const quota = join(dir, "quota");
  const generatedAt = new Date().toISOString();
  seedQuotaFixture(
    quota,
    { generatedAt, providers: [] },
    {
      generatedAt,
      models: [{ provider: "grok", id: GROK, label: MODEL, effectivePercentRemaining: 80 }],
    },
  );
  return launchApp({
    userDataDir: dir,
    withMockProvider: true,
    scenarios: [heldMoveTurn],
    modelsJson: (port) => {
      const config = JSON.parse(mockModelsJson(port));
      config.providers.xai = {
        ...config.providers[MOCK_PROVIDER_ID],
        models: [{ id: GROK, name: MODEL, input: ["text", "image"], reasoning: true }],
      };
      return JSON.stringify(config);
    },
    env: { INFINITARY_QUOTA_FIXTURE_DIR: quota },
  });
}

/** The captain's words to the first mate, whose turn makes `calls`. */
async function ask(launched: LaunchedApp, words: string, calls: ScriptedCall[]): Promise<void> {
  const mock = launched.mockProvider;
  if (!mock) throw new Error("The stand-in provider did not start.");
  await waitForFirstmateIdle(launched.page);
  const answer = mock.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    calls,
  );
  const input = promptInput(launched.page);
  await pressWindowKey(launched.app, "l", ["meta"]);
  await input.press("ControlOrMeta+A");
  await typeInto(input, words);
  await input.press("Enter");
  await expect
    .poll(answer.outcome, { timeout: 30_000 })
    .toMatchObject({ state: "closed", results: calls.map(() => expect.any(String)) });
}

const view = (page: Page, id: string): Promise<TaskView | undefined> =>
  page.evaluate(
    (taskId) =>
      window.infinitary.tasks
        .board()
        .then((board) => board.tasks.find((task) => task.id === taskId)),
    id,
  );

const servedLevel = (page: Page, id: string) =>
  page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id).then((d) => d.reasoning);

/** A task whose crewmate's first step is held open, so its turn is mid-way. */
async function heldTask(launched: LaunchedApp) {
  const { page } = launched;
  const mock = launched.mockProvider;
  if (!mock) throw new Error("The stand-in provider did not start.");
  const { repo } = await page.evaluate(async (path) => {
    const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
    await window.infinitary.devices.runsOn(result.repo.id, null);
    return result;
  }, project());
  const words = `Fix the header in website ${HELD_MOVE_TURN_MARKER}.`;
  await ask(launched, words, [
    {
      name: "spawn_crewmate",
      args: {
        title: "Fix the header",
        goal: `The header is fixed ${HELD_MOVE_TURN_MARKER}.`,
        user_words: words,
        repo_id: repo.id,
        shape: { skipped_plan_because: "A one-line fix" },
      },
    },
  ]);
  await expect.poll(() => mock.heldRequests(), { timeout: 60_000 }).toBe(1);
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  const task = tasks.find((each) => each.title === "Fix the header");
  if (!task) throw new Error('No task "Fix the header" was started');
  return { mock, task };
}

/**
 * The record's footer in each theme, for the change's pictures, and the
 * record as the release note's hero pair, when a task's evidence folder is named.
 */
async function pictureFooter(launched: LaunchedApp, name: string): Promise<void> {
  const { page } = launched;
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  if (!evidence) return;
  const footer = recordCard(page).locator("[data-record-footer]");
  for (const theme of ["dark", "light"] as const) {
    await setThemeViaSettings(page, theme);
    await expect(recordCard(page)).toBeVisible();
    await regionShot(footer, join(evidence, `${name}-${theme}.png`));
  }
  await setThemeViaSettings(page, "dark");
  await heroShot(launched.app, page, { region: recordCard(page), name: "effort-switch-waits" });
}

test("a change of effort asked mid-turn waits on the record's footer, ends with Keep, and reopens the same conversation with Change now, by keys", async () => {
  test.setTimeout(240_000);
  app = await launch();
  const { page } = app;
  await resizeWindow(app.app, page, { width: 1280, height: 800 });
  const { mock, task } = await heldTask(app);
  const running = await servedLevel(page, task.id);
  if (!running) throw new Error("The started session named no effort.");
  const to = running.level === "low" ? "high" : "low";
  await ask(app, "Give the header fix less reasoning.", [
    { name: "update_task", args: { task: task.key, reasoning: to } },
  ]);
  await expandDock(page, "now");
  await pressKey(nowRow(page, task.key), "Enter");
  await expect(recordCard(page)).toBeVisible();
  const line = recordCard(page).locator("[data-record-effort]");
  await expect(line).toHaveAttribute("data-record-effort", "waiting");
  await expect(line.locator("[data-record-effort-line]")).toHaveText(
    m.recordEffortWaiting({
      to: reasoningWord({ level: to }),
      running: reasoningWord({ level: running.level }),
    }),
  );
  // Never cut short: the held step still waits, and nothing reopened yet.
  expect(mock.heldRequests()).toBe(1);
  expect((await servedLevel(page, task.id))?.level).toBe(running.level);
  await pictureFooter(app, "after-effort-waiting");

  // Keep, from the keyboard: the change ends, the task's own effort goes
  // back to what it was, and the turn goes on as it was.
  const keep = recordCard(page).locator("[data-record-effort-keep]");
  await expect(keep).toHaveAccessibleName(
    m.recordEffortKeep({ running: reasoningWord({ level: running.level }) }),
  );
  await pressKey(keep, "Enter");
  await expect(line).toHaveCount(0);
  expect((await view(page, task.id))?.effortSwitch).toBeUndefined();
  expect(mock.heldRequests()).toBe(1);

  // Asked again, then Change now: the turn ends as the Crewmate tab's Stop
  // ends it, the same conversation reopens at the new effort, and the work
  // carries on there.
  const requestsBefore = mock.requestBodies().length;
  await ask(app, "Give the header fix less reasoning after all.", [
    { name: "update_task", args: { task: task.key, reasoning: to } },
  ]);
  await expect(line).toHaveAttribute("data-record-effort", "waiting");
  const now = recordCard(page).locator("[data-record-effort-now]");
  await expect(now).toHaveAccessibleName(m.recordEffortNow());
  await pressKey(now, "Enter");
  await expect
    .poll(async () => (await servedLevel(page, task.id))?.level, { timeout: 60_000 })
    .toBe(to);
  await expect(line).toHaveCount(0);
  const carried = async () =>
    mock
      .requestBodies()
      .slice(requestsBefore)
      .find((body) => body.includes(CONTEXT_CONTINUE_TEXT));
  await expect.poll(carried, { timeout: 60_000 }).toBeTruthy();
  // The same conversation: the carry-on request still holds the task's first ask.
  expect(await carried()).toContain(`The header is fixed ${HELD_MOVE_TURN_MARKER}.`);
  expect((await view(page, task.id))?.model).toBe(`xai/${GROK}`);

  // The Activity tab names each step: asked, kept, asked again, and changed.
  await pressKey(recordTab(page, "activity"), "Enter");
  const activity = recordFrame(page).locator('[data-record][data-view="activity"]');
  const toWord = reasoningWord({ level: to });
  const runningWord = reasoningWord({ level: running.level });
  await expect(activity).toContainText(m.crewmateEffortAskedFirstmate({ to: toWord }));
  await expect(activity).toContainText(
    m.crewmateEffortKeptCaptain({ running: runningWord, to: toWord }),
  );
  await expect(activity).toContainText(
    m.crewmateEffortChangedFirstmate({ from: runningWord, to: toWord }),
  );
});

test("a change of effort asked mid-turn reopens the same conversation at the new effort once the turn ends", async () => {
  test.setTimeout(240_000);
  app = await launch();
  const { page } = app;
  const { mock, task } = await heldTask(app);
  const running = await servedLevel(page, task.id);
  if (!running) throw new Error("The started session named no effort.");
  const to = running.level === "low" ? "high" : "low";
  await ask(app, "Give the header fix less reasoning.", [
    { name: "update_task", args: { task: task.key, reasoning: to } },
  ]);
  expect((await view(page, task.id))?.effortSwitch).toMatchObject({ to, state: "waiting" });
  mock.releaseHeldCrew();
  await expect
    .poll(async () => (await servedLevel(page, task.id))?.level, { timeout: 60_000 })
    .toBe(to);
  await expect.poll(async () => (await view(page, task.id))?.effortSwitch).toBeUndefined();
  expect((await view(page, task.id))?.model).toBe(`xai/${GROK}`);
});
