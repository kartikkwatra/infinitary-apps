import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { renderWake } from "../../src/core/orchestrator/wakes";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { setupRowToken } from "../../src/core/workspace/projectSetups";
import { PROJECT_ROW_WORDS } from "../../src/renderer/src/settings/projectsWords";
import {
  batchSetupField,
  SETUP_CARD_FIELDS,
  SETUP_CARD_WORDS,
  setupSettingsWords,
} from "../../src/shared/projectSetup";
import { devicePlace } from "../../src/shared/signIns";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { type MockProviderServer, SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { addedProjects, projectLine } from "./projects";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import {
  MOCK_BATCH_PROPOSED_WORK,
  MOCK_NEW_PROJECT_WORK,
  MOCK_PROPOSED_WORK,
  PROPOSE_BATCH_PROMPT_MARKER,
  PROPOSE_NEW_WORK_PROMPT_MARKER,
  PROPOSE_PROJECT_PROMPT_MARKER,
  projectProposal,
} from "./scenarios/projectProposal";
import { showCard, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * The setup card (docs/fleet.md, "Asking the first mate to add a project"; the
 * captain's direction A on FI3-1531): a crewmate reports that its work needs
 * a project that is not on the list, and Firstmate proposes it from that
 * report. The app checks the folder, changes nothing and puts up its own
 * card; the captain picks the Mac mini and Careful care there and clicks Add
 * project. The project is added with those choices before Firstmate hears,
 * once, that it may start the work the card named, and its row in Settings
 * shows the choices - after a restart too.
 *
 * The Mac mini is the helper as the work mode composes it, in this test's
 * own process, joined as another Mac (`INFINITARY_JOINS_FROM_ANOTHER_MAC`).
 */

const MINI = {
  name: "Mac mini",
  user: { name: "sam", uid: (process.getuid?.() ?? userInfo().uid) + 1000 },
};

const runs: HelperRun[] = [];
const apps: LaunchedApp[] = [];
let mock: MockProviderServer | undefined;
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  await catalogRefreshesSettled();
  for (const app of apps.splice(0)) await app.close();
  await mock?.close();
});

/** A project folder whose remote is a bare repository on this disk. */
function folderWithRemote(name = "dotfiles-private"): string {
  const root = scratchDir("infinitary-e2e-setup-card-");
  const origin = join(root, "origin.git");
  const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd });
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const folder = join(root, name);
  git(root, ["clone", "--quiet", origin, folder]);
  writeFileSync(join(folder, "README.md"), `# ${name}\n`);
  git(folder, ["add", "-A"]);
  git(folder, ["-c", "user.name=E2E", "-c", "user.email=e2e@localhost", "commit", "-qm", "start"]);
  git(folder, ["push", "--quiet", "origin", "HEAD:main"]);
  return folder;
}

test("Firstmate proposes a project with work, and opening Suggested settings changes a setting before Start", async () => {
  mock = await startMockProvider({ scenarios: [projectProposal] });
  const env = { INFINITARY_JOINS_FROM_ANOTHER_MAC: "1" };
  const app = await launchApp({ reuseMockProvider: mock, env });
  apps.push(app);
  const { page } = app;
  const folder = folderWithRemote();
  const name = basename(folder);
  const title = SETUP_CARD_WORDS.titleWorkFolder(MOCK_PROPOSED_WORK, name);

  const deviceId = await test.step("a Mac mini joins to run work", async () => {
    const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
    const dataDir = scratchDir("infinitary-e2e-mini-");
    const joined = await joinHome({
      text: invite.link,
      dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      device: MINI,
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
  });

  await test.step("a crewmate's report makes Firstmate propose the project with work, and nothing is added", async () => {
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${PROPOSE_PROJECT_PROMPT_MARKER}${folder}`);
    await input.press("Enter");
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.cards.list())).some(
            (card) => card.title === title,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    await showCard(page, title);
    expect(await addedProjects(page)).toHaveLength(0);
    const card = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (entry) => entry.title === title,
    );
    expect(card?.author).toBe("host");
  });

  await test.step("the captain opens Suggested settings, picks the Mac mini and Careful care, and clicks Start", async () => {
    const frame = cardBody(page, title);
    const fold = frame.locator("details[data-setup-settings]");
    await expect(fold).not.toHaveAttribute("open", "");
    await expect(
      fold
        .locator("summary")
        .getByText("Suggested settings\u2003Pull requests\u2003Asks first\u2003Default"),
    ).toBeVisible();
    await fold.locator("summary").evaluate((summary: HTMLElement) => summary.click());
    await expect(fold).toHaveAttribute("open", "");
    await expect(
      frame.locator(`input[name="${SETUP_CARD_FIELDS.landing}"][value="link"]`),
    ).toBeChecked();
    await frame
      .locator(`select[name="${SETUP_CARD_FIELDS.runsOn}"]`)
      .evaluate((select: HTMLSelectElement, id) => {
        select.value = id;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }, deviceId);
    await frame
      .locator(`input[name="${SETUP_CARD_FIELDS.care}"][value="reviewed"]`)
      .evaluate((control: HTMLInputElement) => control.click());
    await page.screenshot({ path: test.info().outputPath("project-setup-card.png") });
    await page
      .locator("[data-card-layer]")
      .getByRole("button", { name: SETUP_CARD_WORDS.start(), exact: true })
      .click();
    await expect(shownCard(page, title)).toHaveCount(0, { timeout: 10_000 });
  });

  const repo =
    await test.step("the project is added with those choices, and Firstmate hears once", async () => {
      await expect
        .poll(async () => (await addedProjects(page))[0], {
          timeout: 30_000,
        })
        .toMatchObject({
          path: folder,
          setupKind: "adopt",
          delivery: "direct-pr",
          autonomy: false,
          rigor: "reviewed",
          runsOn: deviceId,
        });
      const [added] = await addedProjects(page);
      if (!added) throw new Error("The project must be on the list");
      const devices = await page.evaluate(() => window.infinitary.devices.list());
      const told = renderWake({
        facts: {
          kind: "project-setup",
          outcome: "added",
          name,
          repoId: added.id,
          settings: setupSettingsWords(added, devices),
          work: MOCK_PROPOSED_WORK,
        },
      });
      const heard = () =>
        mock
          ?.requestBodies()
          .map(
            (body) =>
              providerMessages(body).filter(
                (message) => message.role === "user" && message.text.includes(told),
              ).length,
          )
          .filter((count) => count > 0) ?? [];
      await expect.poll(heard, { timeout: 30_000 }).not.toHaveLength(0);
      // Every request that carried it carried it once: one answer, told once.
      expect(heard().every((count) => count === 1)).toBe(true);
      return added;
    });

  await test.step("its row in Settings shows the choices", async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    const row = projectLine(page, repo.id);
    const where = devicePlace([{ id: deviceId, name: MINI.name }], deviceId).where;
    await expect(row.getByText(PROJECT_ROW_WORDS.runs(where), { exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("project-setup-row.png") });
    await page.keyboard.press("Escape");
  });

  await test.step("after a restart the project keeps them", async () => {
    const { userDataDir, homeDir } = app;
    await app.close();
    apps.splice(apps.indexOf(app), 1);
    const again = await launchApp({ reuseMockProvider: mock, env, userDataDir, homeDir });
    apps.push(again);
    expect(
      (await again.page.evaluate(() => window.infinitary.repos.list())).find(
        (entry) => entry.id === repo.id,
      ),
    ).toMatchObject({
      delivery: "direct-pr",
      autonomy: false,
      rigor: "reviewed",
      runsOn: deviceId,
    });
  });
});

test("work-first setup card Start adds with suggested settings without opening the fold and starts the work", async () => {
  mock = await startMockProvider({ scenarios: [projectProposal] });
  const app = await launchApp({ reuseMockProvider: mock });
  apps.push(app);
  const { page } = app;
  const name = "habit-tracker";
  const title = SETUP_CARD_WORDS.titleWorkNew(MOCK_NEW_PROJECT_WORK);

  const input = promptInput(page);
  await input.click();
  await input.fill(`${PROPOSE_NEW_WORK_PROMPT_MARKER}${name}`);
  await input.press("Enter");

  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.infinitary.cards.list())).some(
          (card) => card.title === title,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await showCard(page, title);
  const frame = cardBody(page, title);
  const fold = frame.locator("details[data-setup-settings]");
  await expect(fold).not.toHaveAttribute("open", "");
  await expect(
    fold
      .locator("summary")
      .getByText("Suggested settings\u2003Local merge\u2003Asks first\u2003Default"),
  ).toBeVisible();

  await page
    .locator("[data-card-layer]")
    .getByRole("button", { name: SETUP_CARD_WORDS.start(), exact: true })
    .click();
  await expect(shownCard(page, title)).toHaveCount(0, { timeout: 10_000 });

  await expect
    .poll(async () => (await addedProjects(page))[0], { timeout: 30_000 })
    .toMatchObject({
      name,
      setupKind: "init",
      delivery: "local-only",
      autonomy: false,
      rigor: "standard",
      runsOn: null,
    });

  const [added] = await addedProjects(page);
  if (!added) throw new Error("The project must be on the list");
  const devices = await page.evaluate(() => window.infinitary.devices.list());
  const told = renderWake({
    facts: {
      kind: "project-setup",
      outcome: "added",
      name,
      repoId: added.id,
      settings: setupSettingsWords(added, devices),
      work: MOCK_NEW_PROJECT_WORK,
    },
  });
  await expect
    .poll(
      () =>
        mock
          ?.requestBodies()
          .some((body) =>
            providerMessages(body).some(
              (message) => message.role === "user" && message.text.includes(told),
            ),
          ) ?? false,
      { timeout: 30_000 },
    )
    .toBe(true);
});

test("batch project-setup card adds ticked rows with chosen settings, skips unticked, continues past failure, and wakes Firstmate once", async () => {
  mock = await startMockProvider({ scenarios: [projectProposal] });
  const app = await launchApp({ reuseMockProvider: mock });
  apps.push(app);
  const { page } = app;
  const alpha = folderWithRemote("alpha-service");
  const beta = folderWithRemote("beta-cli");
  const gamma = folderWithRemote("gamma-broken");
  const title = SETUP_CARD_WORDS.titleBatch(3);

  await test.step("proposing 3 projects raises one host batch card and adds nothing", async () => {
    const input = promptInput(page);
    await input.click();
    await input.fill(`${PROPOSE_BATCH_PROMPT_MARKER}${alpha}|${beta}|${gamma}`);
    await input.press("Enter");
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.cards.list())).some(
            (card) => card.title === title,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    await showCard(page, title);
    expect(await addedProjects(page)).toHaveLength(0);
    const card = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (entry) => entry.title === title,
    );
    expect(card?.author).toBe("host");
  });

  await test.step("drive the card by keyboard: untick row 1 with Space, open row 0 with Enter, pick Local merge with ArrowRight, break row 2, then press Add projects with Enter", async () => {
    const frame = cardBody(page, title);
    const alphaToken = setupRowToken({ kind: "adopt", path: alpha });
    const betaToken = setupRowToken({ kind: "adopt", path: beta });
    const gammaToken = setupRowToken({ kind: "adopt", path: gamma });

    await expect(frame.getByText("Suggested Careful from kunchenguid/firstmate")).toBeVisible();
    for (const token of [alphaToken, betaToken, gammaToken]) {
      await expect(
        frame.locator(`input[name="${SETUP_CARD_FIELDS.include}"][value="${token}"]`),
      ).toBeChecked();
    }

    // Focus row 1's checkbox and untick it with Space; its disclosure stays closed.
    const betaCheckbox = frame.locator(
      `input[name="${SETUP_CARD_FIELDS.include}"][value="${betaToken}"]`,
    );
    await pressKey(betaCheckbox, "Space");
    await expect(betaCheckbox).not.toBeChecked();
    await expect(frame.locator('[data-setup-row="1"] details')).not.toHaveAttribute("open", "");

    // Shift+Tab moves back to row 0's summary, and Enter opens its five settings.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(frame.locator('[data-setup-row="0"] details')).toHaveAttribute("open", "");
    await expect(
      frame.locator(
        `input[name="${batchSetupField(alphaToken, SETUP_CARD_FIELDS.care)}"][value="reviewed"]`,
      ),
    ).toBeChecked();

    // Focus row 0's Where changes go radio and switch to Local merge with ArrowRight.
    const alphaDelivery = frame.locator(
      `input[name="${batchSetupField(alphaToken, SETUP_CARD_FIELDS.delivery)}"][value="direct-pr"]`,
    );
    await pressKey(alphaDelivery, "ArrowRight");
    await expect(
      frame.locator(
        `input[name="${batchSetupField(alphaToken, SETUP_CARD_FIELDS.delivery)}"][value="local-only"]`,
      ),
    ).toBeChecked();

    await page.screenshot({ path: test.info().outputPath("batch-setup-card.png") });
    // Remove gamma before submitting so row 2 fails setup while row 0 succeeds.
    rmSync(gamma, { recursive: true, force: true });

    const addButton = page
      .locator("[data-card-layer]")
      .getByRole("button", { name: SETUP_CARD_WORDS.addBatch(), exact: true });
    await pressKey(addButton, "Enter");
    await expect(shownCard(page, title)).toHaveCount(0, { timeout: 10_000 });
  });

  await test.step("only the succeeded ticked row is added and Firstmate hears every row once", async () => {
    await expect.poll(async () => (await addedProjects(page)).length, { timeout: 30_000 }).toBe(1);
    const repos = await addedProjects(page);
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({
      name: "alpha-service",
      path: alpha,
      delivery: "local-only",
      rigor: "reviewed",
    });

    const heard = () =>
      mock?.requestBodies().flatMap((body) =>
        providerMessages(body)
          .filter(
            (message) =>
              message.role === "user" &&
              message.text.includes("[fm-op] the captain answered the batch setup card:"),
          )
          .map((message) => message.text),
      ) ?? [];
    await expect.poll(() => heard().length, { timeout: 30_000 }).toBeGreaterThan(0);
    const wakeText = heard()[0] ?? "";
    expect(wakeText).toContain("- alpha-service: added (repo_id ");
    expect(wakeText).toContain("- beta-cli: not ticked, so not added.");
    expect(wakeText).toContain("- gamma-broken: it could not be added:");
    expect(wakeText).toContain(MOCK_BATCH_PROPOSED_WORK);
  });
});

test("batch project-setup card Not now declines the whole set without adding any project", async () => {
  mock = await startMockProvider({ scenarios: [projectProposal] });
  const app = await launchApp({ reuseMockProvider: mock });
  apps.push(app);
  const { page } = app;
  const delta = folderWithRemote("delta-app");
  const epsilon = folderWithRemote("epsilon-lib");
  const title = SETUP_CARD_WORDS.titleBatch(2);

  const input = promptInput(page);
  await input.click();
  await input.fill(`${PROPOSE_BATCH_PROMPT_MARKER}${delta}|${epsilon}`);
  await input.press("Enter");
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.infinitary.cards.list())).some(
          (card) => card.title === title,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await showCard(page, title);
  await page
    .locator("[data-card-layer]")
    .getByRole("button", { name: SETUP_CARD_WORDS.notNow, exact: true })
    .click();
  await expect(shownCard(page, title)).toHaveCount(0, { timeout: 10_000 });
  expect(await addedProjects(page)).toHaveLength(0);

  const declineLine = renderWake({
    facts: {
      kind: "project-setup",
      outcome: "not-now",
      name: "delta-app",
      names: ["delta-app", "epsilon-lib"],
    },
  });
  await expect
    .poll(
      () =>
        mock
          ?.requestBodies()
          .some((body) =>
            providerMessages(body).some(
              (message) => message.role === "user" && message.text.includes(declineLine),
            ),
          ) ?? false,
      { timeout: 30_000 },
    )
    .toBe(true);
});
