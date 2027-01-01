import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { TaskService } from "../../src/core/tasks/taskService";
import { LIVE_VALIDATION_RESULT_WORDS } from "../../src/shared/liveValidationSummary";
import { MERGE_WORDS } from "../../src/shared/vocabulary";
import { ACCEPTED_ROW, acceptedReading } from "../helpers/liveValidation";
import { scratchDir } from "../helpers/scratchDirs";
import { baseEnv } from "../helpers/standInGh";
import { cardBody } from "./frames";
import { type GitHubStub, hostRepo, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { nowRow, openGroup, openRecord, recordCard, reportLine, showRecordTab } from "./rails";
import { captainWords } from "./scenarios/agentsReach";
import {
  CAREFUL_MARKER,
  CAREFUL_PASSED_MARKER,
  CAREFUL_TITLE,
  changeStoryCard,
  FOUND_HELD_TASK,
  FOUND_NEW_TASK,
  FOUND_STORY_MARKER,
  FOUND_STORY_TITLE,
  NO_RULE_REASON,
  OLD_WORDS_MARKER,
  OLD_WORDS_TITLE,
  PUSHED_MARKER,
  PUSHED_TITLE,
  SECTION_MARKER,
  SECTION_TITLE,
  SLIP_MARKER,
  SLIP_TITLE,
  STORY,
  STORY_MARKER,
  STORY_OPEN,
  STORY_TITLE,
} from "./scenarios/changeStoryCard";
import { FILE_TASK_PROMPT_MARKER, fileTask } from "./scenarios/fileTask";
import { mergeShellTurn } from "./scenarios/mergeShell";
import { showCard, shownCard, stageAtRest } from "./stack";

/**
 * INF-21966's approved plan: every change, Careful included, ends with one change story in one
 * form, sent with the one command the crewmate's instructions write out. The first call shows the
 * merge card with every part a card shows, and the story is the one report, whose open list the
 * first mate files. A command in the retired words still ends its change (docs/forge.md, "The
 * change story").
 *
 * Its data is a disposable local project and the scripted crewmate in scenarios/changeStoryCard.ts.
 */

const ORIGIN = "https://github.com/o/meterlab.git";

let launched: LaunchedApp | undefined;
let hosted: GitHubStub | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await hosted?.close();
  hosted = undefined;
});

async function open(userDataDir: string, env: Record<string, string> = {}): Promise<LaunchedApp> {
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [changeStoryCard, fileTask],
    userDataDir,
    env,
  });
  await resizeWindow(launched.app, launched.page, { width: 1280, height: 1400 });
  return launched;
}

/** The app over a new project, which goes through pull requests on `github` where one is given. */
async function start(
  runbooks: Record<string, boolean> = {},
  github?: GitHubStub,
): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-change-story-");
  const dir = join(userDataDir, "meterlab");
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" });
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "--allow-empty", "-m", "chore: seed the meter");
  if (github) {
    hostRepo(github, dir, ORIGIN);
    seedGitHubSignIn(userDataDir);
  }
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: dir,
    name: "meterlab",
    setupKind: github ? "clone" : "init",
    origin: github ? ORIGIN : null,
    runsOn: null,
    delivery: github ? "direct-pr" : "local-only",
    autonomy: false,
    rigor: "quick",
    addedAt: 1,
  });
  new SettingsStore(db).setRunbookStates(runbooks);
  db.close();
  return open(userDataDir, github?.env);
}

async function commission(page: Page, marker: string): Promise<void> {
  const input = promptInput(page);
  await input.fill(`${SPAWN_PROMPT_MARKER} meterlab ${marker}`);
  await input.press("Enter");
}

/** What each shell command of the crewmate answered, in the order it ran them. */
function answers(app: LaunchedApp, marker: string): string[] {
  const bodies = app.mockProvider?.requestBodies() ?? [];
  const last = bodies.filter((b) => b.includes(marker) && !b.includes(FIRSTMATE_PERSONA)).at(-1);
  if (!last) return [];
  const { results, pending } = mergeShellTurn(last, marker);
  return pending ? [] : results;
}

const taskKey = (page: Page, marker: string) =>
  page.evaluate(
    async (words) =>
      (await window.infinitary.tasks.board()).tasks.find((task) => task.title.includes(words))
        ?.key ?? null,
    marker,
  );

/** What a person decides on: the headings, the risk chart and the choices under the card. */
async function decidedOn(page: Page, title: string) {
  await showCard(page, title);
  await stageAtRest(page);
  const card = shownCard(page, title);
  return {
    headings: await cardBody(page, title).locator("h3").allTextContents(),
    risks: await card
      .locator("[data-risk-dot]")
      .evaluateAll((dots) => dots.map((dot) => dot.getAttribute("data-risk-level"))),
    choices: await card.locator("[data-card-actions] button").allTextContents(),
  };
}

/** Resolves once the crewmate's `call`th shell command after its commit has answered. */
async function answered(app: LaunchedApp, marker: string, call: number): Promise<string> {
  await expect.poll(() => answers(app, marker).length, { timeout: 90_000 }).toBeGreaterThan(call);
  return answers(app, marker)[call] ?? "";
}

/** The card's picture for the task's evidence, once. */
async function keepPicture(page: Page, title: string, name: string): Promise<void> {
  const dir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (dir && test.info().repeatEachIndex === 0)
    await regionShot(shownCard(page, title), join(dir, name));
}

test("one call of the served command shows every part of the card and is the one report", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  const { page } = app;
  await commission(page, STORY_MARKER);
  const first = await answered(app, STORY_MARKER, 1);
  expect(first).toContain("Showed the merge card from story revision 1");
  expect(first).toContain("Story revision 1 is your report");
  await expect(shownCard(page, STORY_TITLE)).toBeVisible({ timeout: 30_000 });

  const key = (await taskKey(page, STORY_MARKER)) as string;
  await expect(reportLine(page, key)).toHaveCount(1);
  const wakes = () =>
    (app.mockProvider?.requestBodies() ?? []).filter(
      (body) =>
        body.includes(FIRSTMATE_PERSONA) &&
        providerMessages(body).at(-1)?.text.includes(STORY_OPEN),
    );
  await expect.poll(() => wakes().length, { timeout: 60_000 }).toBeGreaterThan(0);

  const shown = await decidedOn(page, STORY_TITLE);
  await keepPicture(page, STORY_TITLE, "change-story-card.png");
  expect(shown.headings).toEqual(["Why", "What changed", "Before and after", "Checked"]);
  expect(shown.risks).toEqual(["low", "medium", "low", "low", "low", "low", "low"]);
  expect(shown.choices.length).toBeGreaterThan(0);
  const body = cardBody(page, STORY_TITLE).locator("body");
  for (const words of [
    ...STORY.why,
    ...STORY.whatChanged,
    ...STORY.before,
    ...STORY.after,
    STORY.noPicture,
    ...STORY.checked.flatMap(({ check, result }) => [check, result]),
    ...STORY.verification,
    STORY_OPEN,
  ])
    await expect(body).toContainText(words);
});

test("a story missing a risk's reason or naming a field nothing reads is refused by name", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  await commission(app.page, SLIP_MARKER);
  const shown = await answered(app, SLIP_MARKER, 3);
  const [, unreasoned, unread] = answers(app, SLIP_MARKER);
  expect(unreasoned).toContain("risk.deps.why");
  expect(unread).toContain("outcome");
  for (const refusal of [unreasoned, unread]) expect(refusal).not.toContain("story revision");
  // Neither refusal saved anything.
  expect(shown).toContain("Showed the merge card from story revision 1");
  await expect(shownCard(app.page, SLIP_TITLE)).toBeVisible({ timeout: 30_000 });
});

test("the served command carries the section the task needs", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start({ "formal-verification": true });
  await commission(app.page, SECTION_MARKER);
  const shown = await answered(app, SECTION_MARKER, 2);
  expect(answers(app, SECTION_MARKER)[1]).toContain("formal-verification-none");
  expect(answers(app, SECTION_MARKER)[1]).not.toContain("Showed the merge card");
  expect(shown).toContain("Showed the merge card");
  await decidedOn(app.page, SECTION_TITLE);
  await expect(cardBody(app.page, SECTION_TITLE).locator("body")).toContainText(NO_RULE_REASON);
});

test("a pushed change's one call opens its pull request, shows the card and is the one report", async () => {
  test.setTimeout(3 * 60_000);
  hosted = await startGitHubStub();
  const passed = [{ name: "build", status: "completed", conclusion: "success" }];
  hosted.setChecks(passed);
  hosted.setOpenedChecks(passed);
  const app = await start({}, hosted);
  const { page } = app;
  await commission(page, PUSHED_MARKER);
  const first = await answered(app, PUSHED_MARKER, 1);
  expect(first).toContain("Showed the merge card from story revision 1");
  expect(first).toContain("Story revision 1 is your report");
  const [pull, ...others] = hosted.pulls();
  expect(others).toEqual([]);
  expect(pull?.title).toBe(PUSHED_TITLE);
  // The description a reader of the project finds holds every part the author wrote.
  // GitHub's Markdown shows an escaped mark as the mark itself.
  const read = pull?.body.replace(/\\([^\w\s])/g, "$1");
  for (const words of [...STORY.why, ...STORY.before, ...STORY.after, STORY_OPEN])
    expect(read).toContain(words);

  await decidedOn(page, PUSHED_TITLE);
  await keepPicture(page, PUSHED_TITLE, "pushed-story-card.png");
  const key = (await taskKey(page, PUSHED_MARKER)) as string;
  await expect(reportLine(page, key)).toHaveCount(1);
});

test("a Careful change's served command shows its recorded scenarios in one call", async () => {
  test.setTimeout(4 * 60_000);
  const before = await start();
  await commission(before.page, CAREFUL_MARKER);
  const committed = await answered(before, CAREFUL_MARKER, 0);
  const head = committed.match(/\b[0-9a-f]{40}\b/g)?.at(-1);
  if (!head) throw new Error("The Careful change has no commit.");
  const taskId = await before.page.evaluate(
    async (words) =>
      (await window.infinitary.tasks.board()).tasks.find((task) => task.title.includes(words))?.id,
    CAREFUL_MARKER,
  );
  if (!taskId) throw new Error("The Careful task was not recorded.");
  const key = (await taskKey(before.page, CAREFUL_MARKER)) as string;
  await expect(reportLine(before.page, key)).toHaveCount(1, { timeout: 30_000 });
  const { userDataDir } = before;
  // The app is the one writer of its record while it runs.
  await before.close();
  const db = openDatabase(userDataDir);
  acceptedReading(new TaskService({ db, strict: true }), taskId, head);
  db.close();

  const app = await open(userDataDir);
  const { page } = app;
  const words = "tell the meter crewmate its review passed";
  app.mockProvider?.scriptFirstmateTurn(captainWords(words), [
    { name: "steer_crewmate", args: { task_id: taskId, message: CAREFUL_PASSED_MARKER } },
  ]);
  await promptInput(page).fill(words);
  await promptInput(page).press("Enter");
  const shown = await answered(app, CAREFUL_PASSED_MARKER, 0);
  expect(shown).toContain("Showed the merge card from story revision 1");
  expect(shown).toContain("Story revision 1 is your report");

  await decidedOn(page, CAREFUL_TITLE);
  await keepPicture(page, CAREFUL_TITLE, "careful-story-card.png");
  const table = cardBody(page, CAREFUL_TITLE).locator("[data-live-validation]");
  for (const part of [
    ACCEPTED_ROW.scenario,
    LIVE_VALIDATION_RESULT_WORDS.passedLive,
    ACCEPTED_ROW.evidence,
  ])
    await expect(table).toContainText(part);
});

test("a command in the retired words still ends its change", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  await commission(app.page, OLD_WORDS_MARKER);
  const shown = await answered(app, OLD_WORDS_MARKER, 1);
  expect(shown).toContain("Showed the merge card from story revision 1");
  expect(shown).toContain("Story revision 1 is your report");
  await decidedOn(app.page, OLD_WORDS_TITLE);
  await keepPicture(app.page, OLD_WORDS_TITLE, "old-words-card.png");
  await expect(cardBody(app.page, OLD_WORDS_TITLE).locator("body")).toContainText(STORY_OPEN);
});

/**
 * The captain's ask that the one-command story change nothing the card shows: what the first mate
 * files from its open list, or names as already holding a finding, is listed on that change's card.
 */
test("the open merge card lists the task filed for a finding and the task that already had one", async () => {
  test.setTimeout(4 * 60_000);
  const app = await start();
  const { page } = app;
  const board = () => page.evaluate(() => window.infinitary.tasks.board());
  const titled = async (title: string) =>
    (await board()).tasks.filter((task) => task.title === title);

  const input = promptInput(page);
  await input.fill(`${FILE_TASK_PROMPT_MARKER} ${FOUND_HELD_TASK}`);
  await input.press("Enter");
  await expect.poll(async () => (await titled(FOUND_HELD_TASK)).length).toBe(1);
  const [held] = await titled(FOUND_HELD_TASK);

  await commission(page, FOUND_STORY_MARKER);
  await expect(shownCard(page, FOUND_STORY_TITLE)).toBeVisible({ timeout: 90_000 });
  await expect.poll(async () => (await titled(FOUND_NEW_TASK)).length, { timeout: 60_000 }).toBe(1);
  const [filed] = await titled(FOUND_NEW_TASK);
  const change = (await board()).tasks.find((task) => task.title.includes(FOUND_STORY_MARKER));
  if (!held || !filed || !change) throw new Error("A task of this journey is not on the board.");

  await showCard(page, FOUND_STORY_TITLE);
  await stageAtRest(page);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  await openGroup(page, "backlog");
  if (evidence) {
    await regionShot(shownCard(page, FOUND_STORY_TITLE), join(evidence, "found-tasks-card.png"));
    await regionShot(nowRow(page, filed.key), join(evidence, "found-task-row.png"));
  }
  const rows = cardBody(page, FOUND_STORY_TITLE).locator("[data-followup]");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: FOUND_NEW_TASK })).toContainText(filed.key);
  await expect(rows.filter({ hasText: FOUND_HELD_TASK })).toContainText(held.key);

  // The filed task says where it was found; the captain's own task keeps its place on the board.
  await expect(nowRow(page, filed.key)).toContainText(change.key);
  await expect(nowRow(page, held.key)).not.toContainText(change.key);
  await openRecord(page, filed.key, filed.id);
  await showRecordTab(page, "timeline");
  if (evidence) await regionShot(recordCard(page), join(evidence, "found-task-timeline.png"));
  // The filed task's timeline also says whose report it was filed after, so the line is read whole.
  const holds = `holds what "${change.title}" (${change.key}) left open`;
  for (const { id } of [filed, held]) {
    const record = await page.evaluate((task) => window.infinitary.tasks.detail(task), id);
    expect(record?.events.filter((event) => event.text === holds)).toHaveLength(1);
  }

  // Both listed tasks are still unstarted, and the merge waits on neither.
  await showCard(page, FOUND_STORY_TITLE);
  await stageAtRest(page);
  await shownCard(page, FOUND_STORY_TITLE)
    .getByRole("button", { name: MERGE_WORDS.land, exact: true })
    .click();
  await expect
    .poll(async () =>
      page.evaluate(async (id) => (await window.infinitary.tasks.detail(id))?.status, change.id),
    )
    .toBe("done");
  expect((await titled(FOUND_NEW_TASK)).map((task) => task.status)).toEqual(["open"]);
  expect((await titled(FOUND_HELD_TASK)).map((task) => task.status)).toEqual(["open"]);
});
