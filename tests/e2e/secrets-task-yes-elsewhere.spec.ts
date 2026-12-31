import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { SECRET_APPROVAL_CARD_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { allowButton, askTitle, pressAllow } from "./allowMenu";
import { cardBody } from "./frames";
import { resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { readSavedData } from "./savedData";
import { savedText } from "./savedText";
import { TASK_YES_GOAL, TASK_YES_REPORT, taskYesElsewhere } from "./scenarios/taskYesElsewhere";
import { type SecretsJourneyGlobal, secretsArea } from "./secretsHarness";
import { settingsSection } from "./settings";
import { showCard, shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";
import {
  adoptProject,
  ask,
  homeAndComputer,
  MINI,
  projectWithOrigin,
  secretsView,
  stopHomesAndComputers,
} from "./workComputerSecrets";

/**
 * Intent: INF-10598's approved plan, part 1, for the outside request #532
 * (asked again and again for the same secret while one task runs on a Mac and
 * a Linux computer that run work): Allow for this task, pressed in the first
 * mate's computer's window, covers that task's later run with the same secret
 * on the computer that runs work, with no second card, in place so the file
 * beside the script loads; since INF-15946's approved plan, part 2, which the
 * captain asked for, that later run is another program. The card line, the
 * secret's End access row and the use history name that computer, and
 * neither names a program.
 *
 * INF-18860's goal adds For this project, whose yes covers "any program in any
 * task of that project, on any of the person's computers": given for the run
 * on the computer that runs work, it covers that task's next run there and
 * another task's run on the home, and Settings names no computer for it.
 *
 * The home is the built app with disposable Secrets custody and a
 * confirmation stand-in (`launchSecrets`); the computer that runs work is the
 * helper as the work mode composes it, in this test's own process, joined as
 * another macOS user of this Mac. The crewmate's choices are scripted; its
 * command, the home's card, the allowance and the runs are the app's own.
 * No real account, Keychain or sign-in is touched.
 */

const SH = basename(realpathSync("/bin/sh"));
const ENTRY = { ref: "release-upload", label: "Release upload", environment: "Production" };
const TOKEN = "invented-release-upload-token";
const TASK_TITLE = "Upload the release";

test.afterEach(stopHomesAndComputers);

/**
 * The task's scripts: `upload.sh` needs nothing beside it; `check.sh` loads
 * `lib/helpers.sh`, which only a run in place finds, since an exact run
 * starts from a private copy (docs/secrets.md, "The recipient").
 */
function scripts() {
  const cwd = realpathSync(scratchDir("secrets-task-yes-elsewhere-scripts-"));
  const ran = join(cwd, "ran");
  mkdirSync(join(cwd, "lib"));
  writeFileSync(join(cwd, "lib", "helpers.sh"), "LOADED=yes\n");
  writeFileSync(
    join(cwd, "upload.sh"),
    `[ "$DEPLOY_KEY" = '${TOKEN}' ] && echo upload >> '${ran}'\n`,
  );
  writeFileSync(
    join(cwd, "check.sh"),
    `. "$(dirname "$0")/lib/helpers.sh"\n[ "$LOADED" = yes ] && [ "$DEPLOY_KEY" = '${TOKEN}' ] && echo check >> '${ran}'\n`,
  );
  return {
    cwd,
    ran: () => (existsSync(ran) ? readFileSync(ran, "utf8") : "").split("\n").filter(Boolean),
  };
}

test("Allow for this task on a computer that runs work covers the task's later run there with no second card, and names the computer", async () => {
  test.setTimeout(240_000);
  const f = scripts();
  const { app: launched, deviceId } = await homeAndComputer([taskYesElsewhere(f.cwd, ENTRY.ref)]);
  const { app, page, userDataDir } = launched;
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  await resizeWindow(app, page, { width: 1280, height: 860 });
  // Trusted fixture entry only; the crewmate's command, the card and the runs stay real.
  const put = await app.evaluate(
    (_electron, input) =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async (core) => {
        const saved = await core.services.secrets.put(input);
        return { saved: saved.saved?.ref, message: saved.message };
      }),
    { ...ENTRY, value: TOKEN, expectedVersion: 0, expectedRevision: null },
  );
  expect(put).toMatchObject({ saved: ENTRY.ref });
  const { repo } = await page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result;
    },
    { path: projectWithOrigin(), device: deviceId },
  );

  // e2e-typed-words: the captain asks for a task in the project that runs on the Mac mini
  await ask(launched, "Upload the release from website.", [
    {
      name: "spawn_crewmate",
      args: {
        title: TASK_TITLE,
        goal: TASK_YES_GOAL,
        user_words: "Upload the release from website.",
        repo_id: repo.id,
        shape: { skipped_plan_because: "One protected upload and its check" },
      },
    },
  ]);

  // The first run's card offers Allow for this task, its line naming that computer.
  const title = askTitle.secret(TASK_TITLE, ENTRY.label);
  const card = shownCard(page, title);
  // The computer's own setup card may be shown first; the approval waits beside it.
  await expect.poll(() => secretsView(app).then((v) => v.uses.length), { timeout: 90_000 }).toBe(1);
  await showCard(page, title);
  const body = cardBody(card, title).locator("body");
  await expect(body).toContainText(SECRET_APPROVAL_CARD_WORDS.taskOn(false, MINI));
  const allow = await allowButton(card, "task");
  if (evidence) {
    await regionShot(card, join(evidence, "card-after.png"));
    await heroShot(app, page, { region: card, name: "secret-task-yes-elsewhere" });
  }
  await pressKey(allow, "Enter");

  // The second run went without a card: the crewmate reports after both ran,
  // and the one confirmation is the card's.
  await expect
    .poll(
      () =>
        readSavedData(
          userDataDir,
          (db) =>
            (
              db.prepare("SELECT outcome FROM tasks WHERE title = ?").get(TASK_TITLE) as
                | { outcome: string | null }
                | undefined
            )?.outcome,
        ),
      { timeout: 90_000 },
    )
    .toBe(TASK_YES_REPORT);
  // check.sh, run by /bin/bash, found the file beside it, so it ran where it is.
  expect(basename(realpathSync("/bin/bash"))).not.toBe(SH);
  expect(f.ran()).toEqual(["upload", "check"]);
  expect(
    await app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations),
  ).toBe(1);
  expect((await secretsView(app)).history.filter((item) => item.forTask)).toMatchObject([
    { computer: MINI },
  ]);
  const traffic = (launched.mockProvider?.requestBodies() ?? []).join("\n");
  expect(traffic).not.toContain(TOKEN);
  for (const { file, text } of savedText(userDataDir)) expect(text, file).not.toContain(TOKEN);

  // Settings names the computer on the secret's End access row and in the history.
  await runFromSearch(app, page, "settings.secrets");
  const section = settingsSection(page, "secrets");
  const row = section.locator(`[data-secret-row="${ENTRY.ref}"]`);
  const allowance = row.getByText(
    m.settingsSecretsAllowedForTaskRowOn({
      task: TASK_TITLE,
      computer: MINI,
      secrets: ENTRY.label,
    }),
  );
  await expect(allowance).toBeVisible();
  await expect(
    row.getByRole("button", { name: m.settingsSecretsEndAllowance(), exact: true }),
  ).toBeVisible();
  if (evidence) await regionShot(row, join(evidence, "settings-row-after.png"));
  await secretsArea(page, "history");
  const history = section.locator('details[data-secrets-area="history"]');
  await expect(history).toContainText(m.settingsSecretsAllowedForItsTaskOn({ computer: MINI }));
  if (evidence) await regionShot(history, join(evidence, "history-after.png"));
});

test("Allow for this project, given for a run on a computer that runs work, covers its next run there and another task's run on the home", async () => {
  test.setTimeout(240_000);
  const f = scripts();
  const { app: launched, deviceId } = await homeAndComputer([taskYesElsewhere(f.cwd, ENTRY.ref)]);
  const { app, page, userDataDir } = launched;
  await resizeWindow(app, page, { width: 1280, height: 860 });
  // Trusted fixture entry only; the crewmate's command, the card and the runs stay real.
  await app.evaluate(
    (_electron, input) =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async (core) => {
        await core.services.secrets.put(input);
      }),
    { ...ENTRY, value: TOKEN, expectedVersion: 0, expectedRevision: null },
  );
  const repoId = await adoptProject(page, "website");
  await page.evaluate(({ repo, device }) => window.infinitary.devices.runsOn(repo, device), {
    repo: repoId,
    device: deviceId,
  });
  // e2e-typed-words: the captain asks for a task in the project that runs on the Mac mini
  await ask(launched, "Upload the release from website.", [
    {
      name: "spawn_crewmate",
      args: {
        title: TASK_TITLE,
        goal: TASK_YES_GOAL,
        user_words: "Upload the release from website.",
        repo_id: repoId,
        shape: { skipped_plan_because: "One protected upload and its check" },
      },
    },
  ]);
  const title = askTitle.secret(TASK_TITLE, ENTRY.label);
  await expect.poll(() => secretsView(app).then((v) => v.uses.length), { timeout: 90_000 }).toBe(1);
  await showCard(page, title);
  await pressAllow(shownCard(page, title), "project");

  // Both runs there went on the one press, the second by another program.
  await expect.poll(f.ran, { timeout: 90_000 }).toEqual(["upload", "check"]);
  const receipt = await app.evaluate(
    (_electron, { ref, cwd, repoId }) =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
        const task = { id: "website-check-here", title: "Check the website" };
        services.tasks.create({ ...task, prompt: task.title, repoId });
        const run = await services.secrets.commandFor({ task: task.id }).inject({
          id: "check-here",
          reason: task.title,
          cwd,
          argv: ["/bin/sh", "upload.sh"],
          env: { DEPLOY_KEY: ref },
        });
        return run.state;
      }),
    { ref: ENTRY.ref, cwd: f.cwd, repoId },
  );
  expect(["executing", "completed"]).toContain(receipt);
  await expect.poll(f.ran, { timeout: 30_000 }).toEqual(["upload", "check", "upload"]);
  expect(
    await app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations),
  ).toBe(1);
  const view = await secretsView(app);
  expect(view.uses.filter((use) => use.state === "waiting")).toEqual([]);
  expect(view.history.filter((item) => item.forProject).map((item) => item.computer)).toEqual(
    expect.arrayContaining([MINI, undefined]),
  );
  for (const { file, text } of savedText(userDataDir)) expect(text, file).not.toContain(TOKEN);

  await runFromSearch(app, page, "settings.secrets");
  const row = settingsSection(page, "secrets").locator(`[data-secret-row="${ENTRY.ref}"]`);
  await expect(row.locator("[data-secret-project-yes]")).toHaveText(
    new RegExp(m.settingsSecretsAllowedForProjectRow({ project: "website" })),
  );
});
