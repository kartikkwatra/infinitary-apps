import { generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { hostPlatform } from "../../src/core/platform";
import * as m from "../../src/shared/i18n/messages.generated";
import { SECRET_DEVICE_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { allowButton, askTitle, expectYeses, pressAllow } from "./allowMenu";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot, windowShot } from "./pictures";
import { joinByLink } from "./replacedPage";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { showCard, shownCard, shownEntry } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { pressKey } from "./windowKeys";
import { adoptProject } from "./workComputerSecrets";

/**
 * INF-10968's approved plan, part 3, for the outside request #901 (approving
 * a series of secret uses asked for the Windows password seven times in a
 * row): an approving Mac's window offers Allow for this task beside Only
 * this time, and one press there, under one confirmation there, lets one
 * task's series of seven runs of one script run; the home asks nothing and
 * holds the task's allowance, and another task's run of the same script
 * still asks (docs/secrets.md, "Allow for this task" and "Remote decisions").
 * INF-18860's goal adds For this project, "signed by an approving Mac": one
 * press in the window lets another task of that project run with no card, and
 * the home asks nothing (docs/secrets.md, "For this project").
 * Data: two apps on `launchSecrets`' disposable custody with counting
 * confirmations, the window's own P-256 approval key, one invented secret,
 * two tasks and a shell script that notes each run.
 * Completion signal: both apps' confirmation counts, which runs the script
 * noted, the cards the window shows, and the home's allowances.
 * Prerequisites: Electron and the built renderer; macOS, since the home
 * names a window that reports macOS as an approver. No account, native
 * store or network beyond the loopback link between the two apps.
 */

const PRO = "MacBook Pro";
const AIR = "MacBook Air";
const LABEL = "Release signing key";
const TASK = { id: "window-task-series", title: "Upload the nightly builds" };
const OTHER = { id: "window-task-other", title: "Check the nightly upload" };
const SITE = { id: "window-project-first", title: "Publish the site preview" };
const SITE_NEXT = { id: "window-project-next", title: "Publish the site news" };
const THIRD = { id: "window-task-third", title: "Mirror the nightly builds" };

test("an approving Mac's window allows a task's series of seven runs with one press", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(hostPlatform() !== "darwin", "the home lists a window that reports macOS");
  test.setTimeout(240_000);
  const cwd = realpathSync(scratchDir("secrets-window-task-series-"));
  const ran = join(cwd, "ran");
  writeFileSync(join(cwd, "upload.sh"), `test -n "$KEY" && echo "$1" >> "${ran}"\n`);
  const notes = (file: string) =>
    existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  const runs = () => notes(ran);
  // The project's runs are noted apart from the task's series.
  const published = join(cwd, "published");
  writeFileSync(join(cwd, "publish.sh"), `test -n "$KEY" && echo "$1" >> "${published}"\n`);
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const own = {
    device: randomUUID(),
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
  const policyDir = scratchDir("secrets-window-task-series-policy-");
  const pro = await launchSecrets({
    env: { INFINITARY_DEVICE_NAME: PRO, INFINITARY_MANAGED_POLICY_DIR: policyDir },
  });
  let air: LaunchedApp | undefined;
  try {
    const confirmations = (app: LaunchedApp["app"]) =>
      app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations);
    const ref = await pro.app.evaluate(
      (_electron, label) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          const view = await services.secrets.put({
            label,
            value: "invented-release-signing-value",
            expectedVersion: 0,
            expectedRevision: null,
            environment: "",
          });
          return view.entries.find((entry) => entry.label === label)?.ref ?? "";
        }),
      LABEL,
    );

    const invite = await pro.page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
    air = await launchSecrets({
      approver: Buffer.from(JSON.stringify(own)),
      env: { INFINITARY_DEVICE_NAME: AIR },
    });
    const win = air;
    await joinByLink(win.page, invite.link);
    await expect(win.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
      { timeout: 30_000 },
    );
    const paired = (await pro.page.evaluate(() => window.infinitary.devices.list())).find(
      ({ name }) => name === AIR,
    );
    if (!paired) throw new Error("The home did not list the linked window");

    await test.step("the window's key is enrolled on the home", async () => {
      await pro.page.evaluate(
        (id) => window.infinitary.secrets.action({ kind: "ask-phone", paired: id }),
        paired.id,
      );
      await pressKey(
        shownCard(pro.page, SECRET_DEVICE_WORDS.enrollTitle(AIR)).getByRole("button", {
          name: SECRET_DEVICE_WORDS.confirm,
          exact: true,
        }),
        "Enter",
      );
      await expect
        .poll(async () =>
          (await pro.page.evaluate(() => window.infinitary.secrets.view())).devices.map(
            ({ device }) => device,
          ),
        )
        .toEqual([own.device]);
    });

    /** One run of the script from `task`, as a crewmate's tool asks it; answers its receipt's state. */
    const run = (
      task: { id: string; title: string },
      n: number,
      { script, repoId }: { script: string; repoId: string | null } = {
        script: "upload.sh",
        repoId: null,
      },
    ) =>
      pro.app.evaluate(
        (_electron, { ref, task, n, cwd, script, repoId }) =>
          (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
            if (!services.tasks.get(task.id))
              services.tasks.create({ ...task, prompt: task.title, repoId });
            const receipt = await services.secrets.commandFor({ task: task.id }).inject({
              id: `${task.id}-${n}`,
              reason: task.title,
              cwd,
              argv: ["/bin/sh", script, `--run-${n}`],
              env: { KEY: ref },
            });
            return receipt.state;
          }),
        { ref, task, n, cwd, script, repoId },
      );

    await test.step("one press of Allow for this project in the window covers the project's other task", async () => {
      const site = { script: "publish.sh", repoId: await adoptProject(pro.page, "Harbor site") };
      const [atHome, inWindow] = [await confirmations(pro.app), await confirmations(win.app)];
      expect(await run(SITE, 1, site)).toBe("waiting");
      const title = askTitle.secret(SITE.title, LABEL);
      await expect(shownEntry(win.page)).toBeVisible({ timeout: 30_000 });
      await showCard(win.page, title);
      const card = shownCard(win.page, title);
      await expectYeses(card, ["once", "task", "project", "always"]);
      await pressAllow(card, "project");
      await expect.poll(() => notes(published), { timeout: 30_000 }).toEqual(["--run-1"]);
      expect(["executing", "completed"]).toContain(await run(SITE_NEXT, 2, site));
      await expect
        .poll(() => notes(published), { timeout: 30_000 })
        .toEqual(["--run-1", "--run-2"]);
      expect(await confirmations(win.app)).toBe(inWindow + 1);
      expect(await confirmations(pro.app)).toBe(atHome);
    });

    const homeBefore = await confirmations(pro.app);
    const windowBefore = await confirmations(win.app);

    await test.step("one press of Allow for this task in the window lets all seven runs run", async () => {
      expect(await run(TASK, 1)).toBe("waiting");
      await resizeWindow(win.app, win.page, { width: 1280, height: 1100 });
      const card = shownEntry(win.page);
      await expect(card.getByRole("button", { name: SECRETS_WORDS.task, exact: true })).toBeVisible(
        { timeout: 30_000 },
      );
      await expectYeses(card, ["once", "task", "always"]);
      // A pick shows in every window of the home, whichever window made it (INF-18856's approved plan).
      const title = askTitle.secret(TASK.title, LABEL);
      await showCard(pro.page, title);
      const atHome = shownCard(pro.page, title);
      const names = (shown: Locator, words: string) =>
        expect(shown.getByRole("button", { name: words, exact: true })).toBeVisible();
      await allowButton(card, "once");
      await names(atHome, m.allowButtonOnce());
      await allowButton(atHome, "task");
      await names(card, SECRETS_WORDS.task);
      await regionShot(shownEntry(win.page), test.info().outputPath("window-task-card.png"));
      await heroShot(win.app, win.page, {
        region: shownEntry(win.page),
        name: "secret-task-yes-on-devices",
        dir: test.info().outputPath("hero"),
      });
      await pressAllow(card, "task");
      await expect.poll(runs, { timeout: 30_000 }).toEqual(["--run-1"]);
      for (let n = 2; n <= 7; n++) expect(["executing", "completed"]).toContain(await run(TASK, n));
      // Runs 2-7 start once the run before has begun, so two can note in either order.
      await expect
        .poll(() => runs().sort(), { timeout: 30_000 })
        .toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `--run-${n}`));
      await expect(card.getByRole("button", { name: SECRETS_WORDS.task, exact: true })).toHaveCount(
        0,
      );
      await windowShot(win.page, test.info().outputPath("window-after-series.png"));
      expect(await confirmations(win.app)).toBe(windowBefore + 1);
      expect(await confirmations(pro.app)).toBe(homeBefore);
      const allowances = await pro.page.evaluate(
        async () => (await window.infinitary.secrets.view()).allowances,
      );
      expect(allowances?.map(({ secrets, task }) => ({ secrets, task }))).toEqual([
        { secrets: [ref], task: TASK.title },
      ]);
    });

    await test.step("another task's run of the same script still asks", async () => {
      expect(await run(OTHER, 8)).toBe("waiting");
      expect(runs()).not.toContain("--run-8");
      expect(await confirmations(win.app)).toBe(windowBefore + 1);
    });

    // INF-18856's approved plan: a revision that no longer offers the pick goes back to the card's start.
    await test.step("a pick a revision no longer offers goes back to the start in both windows", async () => {
      await showCard(pro.page, askTitle.secret(OTHER.title, LABEL));
      const [there, here] = [shownEntry(win.page), shownEntry(pro.page)];
      const names = (words: string) =>
        Promise.all(
          [there, here].map((card) =>
            expect(card.getByRole("button", { name: words, exact: true })).toBeVisible(),
          ),
        );
      await allowButton(there, "always");
      await names(SECRETS_WORDS.always);
      // The administrator of the home's computer turns Always allowed off, and the next run to join draws the card again.
      writeFileSync(
        join(policyDir, "managed-policy.json"),
        JSON.stringify({ disableSecretsWithoutAsking: true }),
      );
      await expect
        .poll(
          async () =>
            (await pro.page.evaluate(() => window.infinitary.secrets.view())).alwaysOff === true,
          { timeout: 40_000 },
        )
        .toBe(true);
      expect(await run(THIRD, 9)).toBe("waiting");
      await names(m.secretsAllowEachTask());
      expect(runs()).toHaveLength(7);
    });
  } finally {
    await air?.close();
    await pro.close();
  }
});
