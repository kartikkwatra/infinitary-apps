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
import { ownBatch, ownBatchFitted, ownBatchPrompt, ownBatchTitle } from "./scenarios/ownBatch";
import { completionAction, showCard } from "./stack";
import { pressKey, typeInto } from "./windowKeys";

const PASSED = [{ name: "unit-tests", status: "completed", conclusion: "success" }];
const RUNNING = [{ name: "unit-tests", status: "in_progress", conclusion: null }];
const ORIGIN = "https://github.com/o/meterlab.git";
const ID = "repo-meterlab";
const DEFAULT_BRANCH = /^infinitary-batch\/[0-9a-f]{8}$/;
const NAMED_BRANCH = /^acme\/batch-[0-9a-f]{8}$/;

/**
 * INF-23273, the captain's ask about "the batch PR's branch name": "that branch name should be
 * customizable", and their earlier words that "the project setting needs to handle cases where a
 * user already started doing batches under the old naming". The promised result: the field takes a
 * name by keys and refuses one Git or the project's branches leave no room for beside the field; a
 * batch already open keeps its branch to its end across the change and a restart; the next one takes
 * the new name; changed back, the one after takes the app's own; and only those batches' branches
 * are ever deleted.
 *
 * Crewmates' moves are scripted (`scenarios/ownBatch.ts`); real git supplies their commits and the
 * app's own combine and push, and a disposable GitHub serves the project and records what the app
 * asks of it. The completion signals are that host's own records: its pull requests, merges and
 * deleted branches. Requires desktop Electron and local git, and shares nothing with another test.
 */
test("a project's next batch takes the branch name typed in Settings, and an open batch keeps its own (INF-23273)", async () => {
  test.setTimeout(5 * 60_000);
  const userDataDir = scratchDir("infinitary-batch-branch-name-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  const hosted = hostRepo(github, repoDir, ORIGIN);
  hosted("branch", "release/1.0", "main");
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
      scenarios: [ownBatch],
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  let launched: LaunchedApp | undefined = await launch();
  const page = () => {
    if (!launched) throw new Error("The app is open");
    return launched.page;
  };
  const project = async () =>
    (await page().evaluate(() => window.infinitary.repos.list())).find((repo) => repo.id === ID);
  const cardTitles = async () =>
    (await page().evaluate(() => window.infinitary.cards.list())).map((card) => card.title);
  const approve = async (change: string) => {
    const title = ownBatchTitle(change);
    await showCard(page(), title);
    await pressKey(await completionAction(page(), title), "Enter");
    await expect.poll(cardTitles, { timeout: 20_000 }).not.toContain(title);
  };
  const fitted = (...changes: string[]) =>
    expect
      .poll(async () => ownBatchFitted((await project())?.batch), { timeout: 30_000 })
      .toEqual(changes.map(ownBatchTitle));
  const branches = () => github.pulls().map((pull) => pull.branch);
  const merge = async (number: number) => {
    github.setPullChecks(number, PASSED);
    await expect
      .poll(() => github.merges().map((merged) => merged.number), { timeout: 30_000 })
      .toContain(number);
  };
  /** Settings → Projects → the project, opened and closed again by keys around `act`. */
  const inSettings = async (act: () => Promise<void>) => {
    await pressKey(page().getByRole("button", { name: "Settings" }), "Enter");
    await pressKey(page().getByRole("tab", { name: "Projects" }), "Enter");
    await pressKey(projectLine(page(), ID).getByRole("button"), "Enter");
    await act();
    await leaveSettings(page());
  };
  const row = () => projectSettings(page(), ID).locator(`[data-batch-branch="${ID}"]`);
  const field = () => row().getByRole("textbox", { name: m.settingsProjectsBatchBranch() });
  const refusal = () => row().getByRole("alert");
  const typeName = async (name: string) => {
    await pressKey(field(), "ControlOrMeta+a");
    await typeInto(field(), name);
  };

  try {
    const changes = ["legend", "axis", "grid", "dates"];
    const input = promptInput(page());
    await input.fill(ownBatchPrompt("meterlab", changes));
    await input.press("Enter");
    await expect
      .poll(async () => (await cardTitles()).sort(), { timeout: 120_000 })
      .toEqual(changes.map(ownBatchTitle).sort());

    await approve("legend");
    await expect.poll(() => branches().length, { timeout: 30_000 }).toBe(1);
    const first = branches()[0] ?? "";
    expect(first).toMatch(DEFAULT_BRANCH);

    await inSettings(async () => {
      await expect(field()).toHaveValue("infinitary-batch/");
      await expect(row()).toContainText(
        m.settingsProjectsBatchBranchPreview({ branch: "infinitary-batch/1a2b3c4d" }),
      );

      await typeName("acme batch/");
      await page().keyboard.press("Enter");
      await expect(refusal()).toContainText(
        m.settingsProjectsBatchBranchInvalid({ name: "acme batch/" }),
      );
      await expect(row()).not.toContainText("acme batch/1a2b3c4d");
      await typeName("release/");
      await expect(refusal()).toHaveCount(0);
      await page().keyboard.press("Enter");
      await expect(refusal()).toContainText(
        m.settingsProjectsBatchBranchShared({ branch: "release/1.0" }),
      );
      expect((await project())?.batchBranch).toBeUndefined();

      await typeName("acme/batch-");
      await expect(row()).toContainText(
        m.settingsProjectsBatchBranchPreview({ branch: "acme/batch-1a2b3c4d" }),
      );
      const oldChecks = m.settingsProjectsBatchBranchChecks({
        before: "infinitary-batch/",
        name: "acme/batch-",
      });
      await expect(row()).toContainText(oldChecks);
      const shown = row();
      const inView = () => shown.evaluate((node) => node.scrollIntoView({ block: "center" }));
      await inView();
      if (launched)
        await heroShot(launched.app, page(), {
          region: shown,
          anchors: [
            projectSettings(page(), ID).getByText(PROJECT_POLICY_WORDS.checksTitle, {
              exact: true,
            }),
          ],
          name: "batch-branch-name",
          ready: inView,
        });
      await pressKey(field(), "Enter");
      await expect.poll(async () => (await project())?.batchBranch).toBe("acme/batch-");
      await expect(row()).not.toContainText(oldChecks);
    });
    await approve("axis");
    await approve("grid");
    await fitted("axis", "grid");

    await launched.close();
    launched = undefined;
    launched = await launch();
    await inSettings(async () => {
      await expect(field()).toHaveValue("acme/batch-");
    });
    await merge(100);
    await expect.poll(() => branches().length, { timeout: 30_000 }).toBe(2);
    const second = branches()[1] ?? "";
    expect(second).toMatch(NAMED_BRANCH);
    expect(github.deletedBranches()).toEqual([first]);

    // Changed back while the second batch is open.
    await inSettings(async () => {
      await typeName("infinitary-batch/");
      await pressKey(field(), "Enter");
      await expect.poll(async () => (await project())?.batchBranch).toBeUndefined();
    });
    await approve("dates");
    await fitted("dates");
    await merge(101);
    await expect.poll(() => branches().length, { timeout: 30_000 }).toBe(3);
    expect(branches().slice(0, 2)).toEqual([first, second]);
    expect(branches()[2]).toMatch(DEFAULT_BRANCH);
    expect(github.deletedBranches()).toEqual([first, second]);
    expect(hosted("branch", "--list", "release/*")).toContain("release/1.0");
  } finally {
    await launched?.close();
    await github.close();
  }
});
