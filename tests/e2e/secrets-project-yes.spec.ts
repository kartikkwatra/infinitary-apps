import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { allowButton, askTitle, expectYeses, pressAllow } from "./allowMenu";
import { cardBody } from "./frames";
import { leaveSettings } from "./handoverCards";
import type { LaunchedApp } from "./launch";
import { atRest, resizeWindow } from "./layout";
import { heroShot } from "./pictures";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";
import { adoptProject } from "./workComputerSecrets";

/**
 * Intent: INF-18860, from the captain's "i clicked "allow for this task" so
 * many times for this one. why is it still asking me??" after six tasks of one
 * project asked for one secret: For this project, picked on the first card,
 * lets the other five tasks run with no card, a task of another project still
 * asks, it holds through a restart ("Never; it stays until I end it"), and End
 * access in Settings makes the next run ask and say why (docs/secrets.md,
 * "For this project").
 * Data: one invented secret, two small projects, a shell script that notes
 * each run, and the disposable custody carried across the relaunch as the
 * computer's password store is; its confirmation stands in for the person's.
 * Completion signal: which runs the script noted, the asks' receipts, the
 * confirmation count, and the card and Settings line shown.
 * Prerequisites: Electron and the built renderer. No account, native store or network.
 */

const TOKEN = "invented-project-yes-token";
const ENTRY = { ref: "release-upload", label: "Release upload key", environment: "" };
const PROJECT = "Harbor-site";
const TITLES = [
  "Publish the news page",
  "Upload the photo set",
  "Refresh the map tiles",
  "Rebuild the price list",
  "Post the tide tables",
  "Check the booking form",
];

test("For this project on one card lets the project's other tasks run, until End access", async () => {
  test.setTimeout(240_000);
  const cwd = realpathSync(scratchDir("secrets-project-yes-"));
  const ran = join(cwd, "ran");
  writeFileSync(join(cwd, "upload.sh"), `[ "$KEY" = '${TOKEN}' ] && echo "$1" >> '${ran}'\n`);
  const runs = () => (existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n").sort() : []);

  let launched: LaunchedApp = await launchSecrets();
  let open = true;
  const { userDataDir, homeDir } = launched;
  /** One run of the script from a task, as its crewmate's tool asks it; answers its receipt's state. */
  const run = (title: string, repoId: string, name: string) =>
    launched.app.evaluate(
      (_electron, { ref, title, repoId, name, cwd }) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          const task = `project-yes-${name}`;
          services.tasks.create({ id: task, title, prompt: title, repoId });
          const receipt = await services.secrets.commandFor({ task }).inject({
            id: task,
            reason: title,
            cwd,
            argv: ["/bin/sh", "upload.sh", name],
            env: { KEY: ref },
          });
          return receipt.state;
        }),
      { ref: ENTRY.ref, title, repoId, name, cwd },
    );
  const confirmations = () =>
    launched.app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations);
  const cardOf = (title: string) => shownCard(launched.page, askTitle.secret(title, ENTRY.label));

  try {
    await resizeWindow(launched.app, launched.page, { width: 1280, height: 860 });
    await launched.app.evaluate(
      (_electron, entry) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          await services.secrets.put(entry);
        }),
      { ...ENTRY, value: TOKEN, expectedVersion: 0, expectedRevision: null },
    );
    const site = await adoptProject(launched.page, PROJECT);
    const shop = await adoptProject(launched.page, "Shop");
    const [first = "", ...others] = TITLES;

    await test.step("one press on the first task's card lets the other five run with no card", async () => {
      expect(await run(first, site, "n1")).toBe("waiting");
      const card = cardOf(first);
      await expectYeses(card, ["once", "task", "project", "always"]);
      await allowButton(card, "project");
      const menu = launched.page.getByRole("menu", { name: m.allowMenuHead(), exact: true });
      await heroShot(launched.app, launched.page, {
        region: card,
        anchors: [menu],
        name: "secret-project-yes",
        ready: async () => {
          if ((await menu.count()) === 0)
            await pressKey(card.locator("[data-allow-menu]"), "ArrowDown");
          await expect(menu).toBeVisible();
          await atRest(menu);
        },
      });
      await launched.page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await pressAllow(card, "project");
      await expect.poll(runs, { timeout: 30_000 }).toEqual(["n1"]);
      for (const [index, title] of others.entries())
        expect(["executing", "completed"]).toContain(await run(title, site, `n${index + 2}`));
      await expect.poll(runs, { timeout: 30_000 }).toEqual(["n1", "n2", "n3", "n4", "n5", "n6"]);
      expect(await confirmations()).toBe(1);
    });

    await test.step("a task of another project still asks", async () => {
      expect(await run("Publish the shop page", shop, "shop")).toBe("waiting");
      const deny = cardOf("Publish the shop page").getByRole("button", {
        name: m.secretsDeny(),
        exact: true,
      });
      await pressKey(deny, "Enter");
      await expect(deny).toHaveCount(0);
    });

    await test.step("it holds through a restart", async () => {
      const slots = await launched.app.evaluate(() =>
        [...(globalThis as SecretsJourneyGlobal).secretsJourney.custody.slots].map(
          ([slot, bytes]) => [slot, bytes.toString("base64")] as const,
        ),
      );
      open = false;
      expect(await launched.close()).toBe("quit");
      launched = await launchSecrets({
        userDataDir,
        homeDir,
        leftCustody: new Map(slots.map(([slot, bytes]) => [slot, Buffer.from(bytes, "base64")])),
      });
      open = true;
      expect(["executing", "completed"]).toContain(await run("Print the menu", site, "n7"));
      await expect.poll(runs, { timeout: 30_000 }).toContain("n7");
      expect(await confirmations()).toBe(0);
    });

    await test.step("End access in Settings makes the next run ask, and its card says why", async () => {
      await runFromSearch(launched.app, launched.page, "settings.secrets");
      const row = settingsSection(launched.page, "secrets").locator(
        `[data-secret-row="${ENTRY.ref}"]`,
      );
      await pressKey(row.locator("summary").first(), "Enter");
      const line = row.locator("[data-secret-project-yes]");
      await expect(line).toContainText(m.settingsSecretsAllowedForProjectRow({ project: PROJECT }));
      await pressKey(
        line.getByRole("button", { name: m.settingsSecretsEndAllowance(), exact: true }),
        "Enter",
      );
      await expect(line).toHaveCount(0);
      await leaveSettings(launched.page);
      expect(await run("Update the opening hours", site, "n8")).toBe("waiting");
      const title = askTitle.secret("Update the opening hours", ENTRY.label);
      await expect(
        cardBody(cardOf("Update the opening hours"), title).locator("body"),
      ).toContainText(m.allowWhyEndedProjectSettings());
      expect(runs()).not.toContain("n8");
    });
  } finally {
    if (open) await launched.close();
  }
});
