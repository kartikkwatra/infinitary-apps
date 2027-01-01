import { expect, type Page, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { signInPlace } from "../../src/shared/signIns";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { seedRepo } from "./githubStub";
import { GROK, HEAVY, HEAVY_NAME, placeModels, MINI as SPENT, xaiWorld } from "./grokWorld";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { joinAsView } from "./joinView";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { openRecord, recordAttention } from "./rails";
import { buildMenu } from "./scenarios/buildMenu";
import {
  PLAN_CRITIQUE_APPROVE,
  PLAN_CRITIQUE_CARD_TITLE,
  PLAN_CRITIQUE_MARKER,
  PLAN_CRITIQUE_PARTS,
  planCritique,
} from "./scenarios/planCritique";
import { putAwayAndRestore, showCard, shownCard } from "./stack";
import { pressKey, pressWindowKey, untilWindowCommands } from "./windowKeys";

/**
 * The settings menu on a ready plan's approval (INF-21588's plan, part
 * build-menu; docs/task-graph.md, "Settings picked at approval"). The
 * captain's words: "i would consider a dropdown menu on the approve and
 * build button, like how we did on critique", for "other things a user may
 * want to override", and "don't bloat the UI". A pick starts nothing, stands
 * above the buttons in every window and stays while the card is put aside;
 * the press files every build with the picks on it; and with nothing picked
 * an approval files builds as it always has.
 *
 * Real: the app, the card footer, the menu, the keys, the press, start_plan,
 * the task records, routing, a second app joined over 127.0.0.1 and a
 * computer that runs work, joined the same way. Stand-ins: the models (the
 * mock provider, serving a stand-in xAI catalog of three models).
 *
 * Pictures land in SHOT_DIR when it is set.
 */

const SHOTS = process.env.SHOT_DIR;
const HERO = process.env.HERO_DIR;
const HEAVY_KEY = `xai/${HEAVY}`;
const BUILDER = { name: "builder", uid: (process.getuid?.() ?? 501) + 1000 };
const COMPUTER = signInPlace({ name: "Mac mini", user: BUILDER.name, onThisMac: true }).label;
const [FIRST, PAGE] = PLAN_CRITIQUE_PARTS.map((part) => part.title) as [string, string];

const apps: LaunchedApp[] = [];
const runs: HelperRun[] = [];
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  for (const app of apps.splice(0).reverse()) await app.close();
});

const menus = (page: Page) => page.getByRole("menu");
/** A row with the value it stands at beside its name. */
const rowNow = (name: string, value: string) => new RegExp(`^${name}.*${value}`);
const item = (page: Page, id: string) => page.locator(`[data-menu-item="${id}"]`);
const plan = (page: Page) => shownCard(page, PLAN_CRITIQUE_CARD_TITLE);
const chevron = (page: Page) => plan(page).locator("[data-build-menu]");
const picks = (page: Page) => plan(page).locator("[data-build-picks] > span");
const detail = (page: Page, id: string) =>
  page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id);

async function pick(page: Page, row: string, choice: string): Promise<void> {
  await chevron(page).click();
  await item(page, row).hover();
  await item(page, choice).click();
  await expect(menus(page)).toHaveCount(0);
}

/** The home with one plan card up, its three stand-in models placed once the planner runs. */
async function planUp(): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-build-menu-");
  const repo = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repo.repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: null,
    runsOn: null,
    delivery: "local-only",
    rigor: "standard",
  });
  db.close();
  const world = xaiWorld(userDataDir);
  const app = await launchApp({
    withMockProvider: true,
    scenarios: [planCritique, buildMenu],
    userDataDir,
    modelsJson: world.modelsJson,
    env: { INFINITARY_QUOTA_FIXTURE_DIR: world.quotaDir, INFINITARY_DEVICE_NAME: "MacBook Pro" },
  });
  apps.push(app);
  const { page } = app;
  await resizeWindow(app.app, page, { width: 1200, height: 900 });
  const input = promptInput(page);
  await input.click();
  await input.fill(`${PLAN_CRITIQUE_MARKER} meterlab first paint`);
  await input.press("Enter");
  await expect(plan(page)).toBeVisible({ timeout: 60_000 });
  await placeModels(page);
  return app;
}

/** A computer that runs work, as the helper composes it in this process, joined to the home and in reach. */
async function joinComputer(page: Page): Promise<string> {
  const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
  const dataDir = scratchDir("infinitary-build-menu-computer-");
  const joined = await joinHome({
    text: invite.link,
    dataDir,
    io: { say: () => {}, ask: async () => "yes" },
    device: { name: "Mac mini", user: BUILDER },
    timeoutMs: 5_000,
  });
  if (!joined.ok) throw new Error(joined.reason);
  const started = startHelper({ dataDir, say: () => {}, retryMs: [50], log: () => {} });
  if (!started.ok) throw new Error(started.reason);
  runs.push(started.run);
  await expect
    .poll(() => started.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
    .toBe("in-reach");
  return joined.grant.deviceId;
}

/** Both builds the approval filed, once they are on the board. */
async function builds(page: Page): Promise<{ first: TaskView; docs: TaskView }> {
  const find = async (title: string) =>
    (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
      (task) => task.title === title,
    );
  await expect.poll(async () => Boolean(await find(PAGE)), { timeout: 60_000 }).toBe(true);
  return { first: (await find(FIRST)) as TaskView, docs: (await find(PAGE)) as TaskView };
}

/** How many of the approval's builds the home has filed. */
const filed = async (page: Page) =>
  (await page.evaluate(() => window.infinitary.tasks.board())).tasks.filter((task) =>
    [FIRST, PAGE].includes(task.title),
  ).length;

test("keys open the approval's menu on Usual settings, picks stand in every window and start nothing, and the press puts them on every build", async () => {
  test.setTimeout(240_000);
  const { app, page } = await planUp();
  const approve = plan(page).getByRole("button", { name: PLAN_CRITIQUE_APPROVE, exact: true });
  await expect(approve).toBeVisible();
  await expect(picks(page)).toHaveCount(0);
  if (SHOTS) await regionShot(plan(page), `${SHOTS}/build-menu-rest.png`);

  await test.step("⌥⌘1 and ↓ open it with Usual settings checked, and Esc returns to the arrow", async () => {
    await untilWindowCommands(page);
    await pressWindowKey(app, "1", ["meta", "alt"]);
    await expect(menus(page).first()).toHaveAccessibleName(
      m.buildMenuHead({ button: PLAN_CRITIQUE_APPROVE }),
    );
    await expect(item(page, "usual")).toHaveAttribute("aria-checked", "true");
    // One computer leaves nothing to choose there, so the row is not drawn.
    await expect(page.locator("[data-menu-item]")).toHaveText([
      m.buildMenuUsual(),
      rowNow(m.buildMenuStart(), m.buildMenuAsSoonAsItCan()),
      rowNow(m.uiTaskFactsModel(), m.buildMenuAutomatic()),
      rowNow(m.uiTaskFactsPriority(), m.uiTaskPriorityNormal()),
      rowNow(m.buildMenuMerging(), m.buildMenuAsProject()),
    ]);
    await page.keyboard.press("Escape");
    await expect(chevron(page)).toBeFocused();
    await pressKey(chevron(page), "ArrowDown");
    await expect(menus(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
  });

  await test.step("Model lists each placed model once at its strongest level, a spent one dim", async () => {
    await chevron(page).click();
    await item(page, "model").hover();
    await expect(page.locator('[data-menu-item^="model:"]')).toHaveCount(4);
    await expect(item(page, `model:${HEAVY_KEY}`)).toContainText(m.uiSlotPremium());
    await expect(item(page, `model:xai/${GROK}`)).toContainText(m.uiSlotMedium());
    await expect(item(page, `model:xai/${SPENT}`)).toHaveAttribute("aria-disabled", "true");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/build-menu-models.png` });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(menus(page)).toHaveCount(0);
  });

  await test.step("picks stand in one line, starting nothing, and Delete clears them", async () => {
    await pick(page, "priority", "priority:low");
    await expect(picks(page)).toHaveText([m.buildMenuLowPriority()]);
    await expect(approve).toBeVisible();
    await pressKey(chevron(page), "Delete");
    await expect(picks(page)).toHaveCount(0);
  });

  const PICKED = [HEAVY_NAME, m.buildMenuHighPriority(), m.recordMergingOnItsOwn()];
  await test.step("another Mac shows the picks, and they stay while the card is put aside", async () => {
    await pick(page, "model", `model:${HEAVY_KEY}`);
    await pick(page, "priority", "priority:high");
    const air = await joinAsView(apps[0] as LaunchedApp, {
      INFINITARY_DEVICE_NAME: "MacBook Air",
    });
    apps.push(air);
    await showCard(air.page, PLAN_CRITIQUE_CARD_TITLE);
    await expect(picks(air.page)).toHaveText(PICKED.slice(0, 2));
    await pick(air.page, "merging", "merging:own");
    await expect(picks(page)).toHaveText(PICKED);
    await putAwayAndRestore(page, PLAN_CRITIQUE_CARD_TITLE);
    await expect(picks(page)).toHaveText(PICKED);
    expect(await filed(page)).toBe(0);
  });
  if (SHOTS) await regionShot(plan(page), `${SHOTS}/build-menu-picked.png`);
  if (HERO) {
    await chevron(page).click();
    await expect(menus(page)).toHaveCount(1);
    await heroShot(app, page, {
      region: plan(page),
      anchors: [menus(page)],
      name: "build-menu",
      dir: HERO,
    });
    await page.keyboard.press("Escape");
  }

  await test.step("the press puts each pick on both builds, and the one that can start runs on the picked model", async () => {
    await approve.click();
    await expect(plan(page)).toHaveCount(0);
    const { first, docs } = await builds(page);
    for (const build of [first, docs]) {
      expect(build.priority).toBe(1);
      // Work filed in no project merges on its own unpicked, so the source shows the pick was filed.
      expect((await detail(page, build.id)).policies?.autonomy).toMatchObject({
        value: true,
        source: "task",
      });
    }
    await expect
      .poll(async () => (await detail(page, first.id)).modelLabel, { timeout: 60_000 })
      .toBe(HEAVY_NAME);
  });
});

test("a picked computer and start time hold every build for that time there, and its record says so", async () => {
  test.setTimeout(240_000);
  const { page } = await planUp();
  const mini = await joinComputer(page);
  await pick(page, "computer", `computer:${mini}`);
  await chevron(page).click();
  await item(page, "start").hover();
  const time = page.locator("[data-build-time]");
  await expect(time).toHaveValue("03:00");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/build-menu-start.png` });
  // An hour that is always ahead by at least one, whenever the test runs.
  const at = new Date(Date.now() + 2 * 3_600_000);
  await time.fill(`${String(at.getHours()).padStart(2, "0")}:00`);
  await page.getByRole("button", { name: m.buildMenuSet(), exact: true }).click();
  await expect(menus(page)).toHaveCount(0);
  const clock = `${at.getHours() % 12 || 12}:00 ${at.getHours() < 12 ? "AM" : "PM"}`;
  await expect(picks(page)).toHaveText([COMPUTER, m.buildMenuStartsAt({ time: clock })]);

  await plan(page).getByRole("button", { name: PLAN_CRITIQUE_APPROVE, exact: true }).click();
  const { first, docs } = await builds(page);
  for (const build of [first, docs]) {
    const record = await detail(page, build.id);
    expect(record.status).toBe("open");
    expect(record.runsOn).toEqual({ label: COMPUTER, source: "task" });
    expect(record.hold?.text).toContain(clock);
  }
  await openRecord(page, first.key, first.id);
  await expect(recordAttention(page)).toContainText(clock);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/build-menu-held.png` });
});

test("with nothing picked, an approval files its builds as it always has", async () => {
  test.setTimeout(240_000);
  const { page } = await planUp();
  await plan(page).getByRole("button", { name: PLAN_CRITIQUE_APPROVE, exact: true }).click();
  const { first, docs } = await builds(page);
  for (const build of [first, docs]) {
    expect(build.priority).toBe(2);
    const record = await detail(page, build.id);
    expect(record.policies?.autonomy.source).toBe("project");
    expect(record.hold).toBeUndefined();
  }
  await expect
    .poll(async () => (await detail(page, first.id)).status, { timeout: 60_000 })
    .not.toBe("open");
});
