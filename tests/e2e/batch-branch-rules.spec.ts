import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { PROJECT_POLICY_WORDS } from "../../src/renderer/src/settings/projectsWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { hostRepo, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { leaveSettings } from "./handoverCards";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { heroShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { projectLine, projectSettings } from "./projects";
import { promptInput } from "./prompt";
import {
  addedNameTitle,
  BATCH_WORKFLOW,
  batchNameCrew,
  batchWorkflow,
  removedNameTitle,
} from "./scenarios/batchNameCrew";
import { ownBatch, ownBatchPrompt, ownBatchTitle } from "./scenarios/ownBatch";
import { completionAction, showCard } from "./stack";
import { pressKey, typeInto } from "./windowKeys";

const PASSED = [{ name: "unit-tests", status: "completed", conclusion: "success" }];
const RUNNING = [{ name: "unit-tests", status: "in_progress", conclusion: null }];
const ORIGIN = "https://github.com/o/meterlab.git";
const ID = "repo-meterlab";
const OLD = "infinitary-batch/";
const NEW = "acme/batch-";
const NOTES = "docs/batches.md";
/** A teammate's branch under the old name, which is no batch. */
const LEFT = `${OLD}by-hand`;

/**
 * INF-23525, the captain's ask: "when user changes the batch branch name, all their CI workflows
 * may still be tied to the old one. do we have anything that helps them manage the transition
 * here?" Each test starts a project of its own whose workflow runs on the app's own batch branch
 * name, on a disposable GitHub with real git behind it. The crewmates' moves are scripted
 * (`scenarios/ownBatch.ts`, `scenarios/batchNameCrew.ts`); the briefs they read, the batches and
 * every branch are the app's own. Requires desktop Electron and local git.
 */
async function home() {
  const userDataDir = scratchDir("infinitary-batch-branch-rules-");
  const { repoDir } = seedRepo(userDataDir);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repoDir, path)), { recursive: true });
    writeFileSync(join(repoDir, path), text);
  };
  write(BATCH_WORKFLOW, batchWorkflow(OLD));
  write(NOTES, `Each batch's branch starts with ${OLD}.\n`);
  execFileSync("git", ["-C", repoDir, "add", "-A"], { stdio: "pipe" });
  execFileSync("git", ["-C", repoDir, "commit", "-m", "ci: run on batches"], { stdio: "pipe" });
  const github = await startGitHubStub();
  const hosted = hostRepo(github, repoDir, ORIGIN);
  github.setChecks(PASSED);
  github.setOpenedChecks(RUNNING);
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: ID,
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: ORIGIN,
    runsOn: null,
    delivery: "queue-pr",
    rigor: "quick",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();

  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios: [batchNameCrew, ownBatch],
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  let launched: LaunchedApp | undefined = await launch();
  const running = () => {
    if (!launched) throw new Error("The app is open");
    return launched;
  };
  const page = () => running().page;
  const project = async () =>
    (await page().evaluate(() => window.infinitary.repos.list())).find((repo) => repo.id === ID);
  const cardTitles = async () =>
    (await page().evaluate(() => window.infinitary.cards.list())).map((card) => card.title);
  const row = () => projectSettings(page(), ID).locator(`[data-batch-branch="${ID}"]`);
  const field = () => row().getByRole("textbox", { name: m.settingsProjectsBatchBranch() });
  const branches = () => github.pulls().map((pull) => pull.branch);
  return {
    github,
    hosted,
    page,
    running,
    project,
    row,
    field,
    branches,
    cardTitles,
    cardUp: (title: string) => expect.poll(cardTitles, { timeout: 120_000 }).toContain(title),
    async relaunch() {
      await launched?.close();
      launched = undefined;
      launched = await launch();
    },
    async approve(title: string) {
      await showCard(page(), title);
      await pressKey(await completionAction(page(), title), "Enter");
      await expect.poll(cardTitles, { timeout: 20_000 }).not.toContain(title);
    },
    /** The branch of the batch numbered `number`, once it opened. */
    async batch(number: number): Promise<string> {
      await expect.poll(() => branches().length, { timeout: 40_000 }).toBe(number);
      return branches()[number - 1] ?? "";
    },
    async merge(number: number) {
      github.setPullChecks(99 + number, PASSED);
      await expect
        .poll(() => github.merges().map((merged) => merged.number), { timeout: 40_000 })
        .toContain(99 + number);
    },
    async openSettings() {
      await pressKey(page().getByRole("button", { name: "Settings" }), "Enter");
      await pressKey(page().getByRole("tab", { name: "Projects" }), "Enter");
      await pressKey(projectLine(page(), ID).getByRole("button"), "Enter");
      await expect(field()).toBeVisible();
    },
    async typeName(name: string) {
      await pressKey(field(), "ControlOrMeta+a");
      await typeInto(field(), name);
      await pressKey(field(), "Enter");
    },
    press: (name: string) => pressKey(row().getByRole("button", { name, exact: true }), "Enter"),
    async close() {
      await launched?.close();
      await github.close();
    },
  };
}

test("a new batch branch name waits until the checks know it, and the old one comes out last (INF-23525)", async () => {
  test.setTimeout(8 * 60_000);
  const h = await home();
  try {
    const input = promptInput(h.page());
    await input.fill(ownBatchPrompt("meterlab", ["legend", "axis", "grid"]));
    await input.press("Enter");
    for (const change of ["legend", "axis", "grid"]) await h.cardUp(ownBatchTitle(change));
    h.hosted("branch", LEFT, "main");

    // Nothing is saved while the check files name the one in use.
    await h.openSettings();
    await h.typeName(NEW);
    const files = h.row().locator("[data-batch-branch-files]");
    await expect(files).toContainText(m.settingsProjectsBatchBranchNamed({ count: 1, name: OLD }));
    await expect(files.getByRole("listitem")).toHaveText([BATCH_WORKFLOW]);
    await pressKey(
      files.getByRole("button", { name: m.settingsProjectsBatchBranchOthersShow({ count: 1 }) }),
      "Enter",
    );
    await expect(files.getByRole("listitem")).toHaveText([BATCH_WORKFLOW, NOTES]);
    expect(await h.project()).not.toHaveProperty("batchBranch");
    expect(await h.project()).not.toHaveProperty("batchNames");
    await pressKey(
      files.getByRole("button", { name: m.settingsProjectsBatchBranchOthersHide({ count: 1 }) }),
      "Enter",
    );
    const inView = () => h.row().evaluate((node) => node.scrollIntoView({ block: "center" }));
    const picture = async (name: string) => {
      await inView();
      await heroShot(h.running().app, h.page(), {
        region: h.row(),
        anchors: [
          projectSettings(h.page(), ID).getByText(PROJECT_POLICY_WORDS.checksTitle, {
            exact: true,
          }),
        ],
        name,
        ready: inView,
      });
    };
    await picture("batch-branch-rules");

    await h.press(m.settingsProjectsBatchBranchAddFirst({ name: NEW }));
    const waits = h.row().locator("[data-batch-branch-wait='adding']");
    await expect(waits).toBeVisible();
    await picture("batch-branch-rules-waits");
    const wait = (await h.project())?.batchNames?.wait;
    expect(wait).toMatchObject({ name: NEW, listed: { main: [BATCH_WORKFLOW] } });
    await leaveSettings(h.page());
    await h.cardUp(addedNameTitle(NEW));

    // Batches keep the old name while the change waits, across a restart.
    await h.approve(ownBatchTitle("legend"));
    expect(await h.batch(1)).toMatch(/^infinitary-batch\//);
    await h.relaunch();
    expect((await h.project())?.batchNames?.wait).toMatchObject({ name: NEW, task: wait?.task });
    await h.openSettings();
    await expect(h.row().locator("[data-batch-branch-wait='adding']")).toBeVisible();
    await leaveSettings(h.page());

    // The change that adds the new name goes in as a batch of the old one.
    await h.approve(addedNameTitle(NEW));
    await h.merge(1);
    expect(await h.batch(2)).toMatch(/^infinitary-batch\//);
    await h.merge(2);
    await h.approve(ownBatchTitle("axis"));
    expect(await h.batch(3)).toMatch(/^acme\/batch-[0-9a-f]{8}$/);
    expect(await h.project()).toMatchObject({ batchBranch: NEW });
    expect(h.hosted("show", `main:${BATCH_WORKFLOW}`)).toBe(batchWorkflow(OLD, NEW).trim());

    // Nobody takes the old name out before a batch of the new one merged with its checks.
    expect((await h.project())?.batchNames?.leaving).toEqual([
      expect.not.objectContaining({ task: expect.anything() }),
    ]);
    await h.merge(3);
    await expect
      .poll(async () => (await h.project())?.batchNames?.leaving?.[0]?.merged, { timeout: 30_000 })
      .toBe(true);

    // Nor while any branch starts with it: a whole batch opens and merges, and still nobody does.
    await h.approve(ownBatchTitle("grid"));
    expect(await h.batch(4)).toMatch(/^acme\/batch-/);
    await h.merge(4);
    expect((await h.project())?.batchNames?.leaving).toEqual([
      expect.not.objectContaining({ task: expect.anything() }),
    ]);
    h.hosted("branch", "-D", LEFT);
    // The app looks again every ten minutes, and at once as it opens.
    await h.relaunch();
    await h.cardUp(removedNameTitle(OLD));
    expect((await h.cardTitles()).filter((title) => title === removedNameTitle(OLD))).toHaveLength(
      1,
    );
    await h.openSettings();
    await expect(h.row()).toContainText(
      (await h.project())?.batchNames?.leaving?.[0]?.task?.key ?? "a removal task",
    );
    await picture("batch-branch-rules-removes");
    await leaveSettings(h.page());
    await h.approve(removedNameTitle(OLD));
    expect(await h.batch(5)).toMatch(/^acme\/batch-/);
    await h.merge(5);
    expect(h.hosted("show", `main:${BATCH_WORKFLOW}`)).toBe(batchWorkflow(NEW).trim());
    await expect
      .poll(async () => (await h.project())?.batchNames, { timeout: 30_000 })
      .toBeUndefined();
  } finally {
    await h.close();
  }
});

test("Keep ends a waiting batch branch name with its task, and a dropped task leaves the choice on the row (INF-23525)", async () => {
  test.setTimeout(6 * 60_000);
  const h = await home();
  const wait = async () => (await h.project())?.batchNames?.wait;
  const status = (id: string) =>
    h
      .page()
      .evaluate((task) => window.infinitary.tasks.detail(task), id)
      .then((task) => task.status);
  try {
    const input = promptInput(h.page());
    await input.fill(ownBatchPrompt("meterlab", ["legend", "axis"]));
    await input.press("Enter");
    for (const change of ["legend", "axis"]) await h.cardUp(ownBatchTitle(change));
    await h.openSettings();
    const add = async () => {
      await h.typeName(NEW);
      await h.press(m.settingsProjectsBatchBranchAddFirst({ name: NEW }));
      await expect.poll(async () => (await wait())?.state).toBe("adding");
      return (await wait())?.task?.id ?? "";
    };
    const kept = await add();
    await h.press(m.settingsProjectsBatchBranchKeep({ name: OLD }));
    await expect.poll(async () => (await h.project())?.batchNames).toBeUndefined();
    await expect.poll(() => status(kept), { timeout: 30_000 }).toBe("dropped");
    await expect(h.field()).toHaveValue(OLD);

    const dropped = await add();
    await expect.poll(() => status(dropped), { timeout: 30_000 }).toBe("active");
    await h.page().evaluate((id) => window.infinitary.task.run(id, "stop-task"), dropped);
    const closed = h.row().locator("[data-batch-branch-wait='closed']");
    await expect(closed).toBeVisible({ timeout: 30_000 });
    expect(await h.project()).not.toHaveProperty("batchBranch");

    // The next batch keeps the old name until the person chooses.
    await leaveSettings(h.page());
    await h.approve(ownBatchTitle("legend"));
    const first = await h.batch(1);
    expect(first).toMatch(/^infinitary-batch\//);
    await h.openSettings();
    await h.press(m.settingsProjectsBatchBranchAskAgain());
    await expect.poll(async () => (await wait())?.state).toBe("adding");
    const again = (await wait())?.task?.id ?? "";
    expect(again).not.toBe(dropped);

    await h.press(m.settingsProjectsBatchBranchUseNow());
    await expect.poll(async () => (await h.project())?.batchBranch).toBe(NEW);
    expect(await wait()).toBeUndefined();
    // The checks still need the new name, so its task goes on.
    expect(["open", "active"]).toContain(await status(again));

    // The open batch keeps its branch, and the next one takes the name.
    await leaveSettings(h.page());
    expect(h.branches()).toEqual([first]);
    await h.merge(1);
    await h.approve(ownBatchTitle("axis"));
    expect(await h.batch(2)).toMatch(/^acme\/batch-[0-9a-f]{8}$/);
  } finally {
    await h.close();
  }
});
