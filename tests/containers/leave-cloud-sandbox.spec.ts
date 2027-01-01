import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { RUNS_ON_THIS_MAC } from "../../src/shared/repos";
import * as accounts from "../e2e/cloudAccounts";
import { heroShot, regionShot } from "../e2e/pictures";
import { promptInput } from "../e2e/prompt";
import { openRecord, recordBar, recordCard, showRecordTab } from "../e2e/rails";
import { CLOUD_TASK_MARKER, cloudTask } from "../e2e/scenarios/cloudRunsOn";
import { launchSecrets } from "../e2e/secretsHarness";
import { shownCard, shownCardFrame, stageAtRest } from "../e2e/stack";
import { pressKey, runFromSearch } from "../e2e/windowKeys";
import { scratchDir } from "../helpers/scratchDirs";
import { CloudStandIn, KEY } from "../worker-environments/cloudStandIn";
import {
  evidenceFolder,
  LEAVING_BY_CARD_TITLE,
  LEAVING_COMMIT,
  LEAVING_MISSING,
  LEAVING_NOTES,
  LEAVING_PAGE,
  LEAVING_REPORT,
  LEAVING_TITLE,
  LEFT_REPORT,
  leavingCrew,
  reading,
} from "./containerCrew";
import { awaitReport } from "./crewTask";
import { containers, RUNTIME } from "./runtime";

/**
 * A started task leaves its cloud sandbox, from the approved plan's "A started
 * task can move out of a cloud sandbox to a computer": a crewmate says what the
 * sandbox lacks and "a card asks first"; "if the work cannot come back, the
 * sandbox stays and the task says so"; Move to a computer "brings files and
 * commits", then deletes the sandbox, "and the same conversation goes on
 * there". The app, Secrets' own code and git are real; the provider is its
 * published requests answered on this computer, each machine a container.
 */

/** The task as its record has it: where it runs, and what its timeline says. */
const recordOf = (page: Page, key: string) =>
  page.evaluate(async (key) => {
    const { tasks } = await window.infinitary.tasks.board();
    const task = tasks.find((one) => one.key === key);
    if (!task) throw new Error(`No task ${key}`);
    const { events } = await window.infinitary.tasks.detail(task.id);
    return {
      id: task.id,
      branch: task.repo?.branch,
      moving: task.computerMove !== undefined,
      lines: events.map((event) => event.text),
    };
  }, key);

test("a started task leaves its cloud sandbox by its card and from its record, with its work, and stays while that cannot come home", async () => {
  test.setTimeout(8 * 60_000);
  const before = containers();
  const after = new Map<string, string>();
  const standIn = new CloudStandIn(RUNTIME);
  const address = await standIn.open(scratchDir("infinitary-cloud-ssh-"));
  const launched = await launchSecrets({
    scenarios: [cloudTask, leavingCrew(after)],
    env: { INFINITARY_CLOUD_SANDBOX_URL: address },
  });
  const { app, page, mockProvider } = launched;
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  const picture = async (name: string, region = recordCard(page)) => {
    if (!evidence) return;
    await stageAtRest(page);
    // The search that ran the command fades over the whole window as it goes.
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every(({ effect }) => effect?.getComputedTiming().endTime === Number.POSITIVE_INFINITY),
    );
    await regionShot(region, join(evidence, `${name}.png`));
  };
  try {
    await page.evaluate(() => window.infinitary.repos.setup({ kind: "init", name: "website" }));
    await accounts.typeE2bKey(await accounts.openE2bForm(app, page), KEY);
    await expect(accounts.cloudRow(page, "e2b")).toBeVisible();
    await page.keyboard.press("Escape");

    const start = async (title: string) => {
      const input = promptInput(page);
      await expect(input).toBeEnabled({ timeout: 30_000 });
      await input.fill(`${CLOUD_TASK_MARKER} ${title}`);
      await input.press("Enter");
    };
    const card = (title: string) => shownCard(page, m.cardSandboxLacksTitle({ task: title }));
    const arrived = async (key: string, title: string, was: { branch?: string }) => {
      await awaitReport(page, title, LEFT_REPORT);
      // The move ends once the provider answers, and Podman may take ten seconds to stop a container first.
      await expect
        .poll(async () => (await recordOf(page, key)).moving, { timeout: 60_000 })
        .toBe(false);
      expect(standIn.machines.size).toBe(0);
      const printed = after.get(title) ?? "";
      expect(reading(printed, "inside")).toBe("no");
      expect(reading(printed, "log")).toContain(LEAVING_COMMIT);
      expect(reading(printed, "status")).toBe("?? notes.md");
      expect(reading(printed, "notes")).toBe(LEAVING_NOTES.trim());
      expect((await recordOf(page, key)).branch).toBe(was.branch);
      // The conversation the model is asked to go on with still holds what it did in the sandbox.
      const asked = mockProvider?.requestBodies() ?? [];
      const last = asked.filter((body) => body.includes(LEFT_REPORT)).at(-1) ?? "";
      expect(last).toContain(title);
      expect(last).toContain(LEAVING_REPORT);
    };

    await test.step("its crewmate's word puts up a card naming what is missing, and nothing moves", async () => {
      await start(LEAVING_BY_CARD_TITLE);
      const ask = shownCard(page, m.cardCloudAskTitle({ project: "website", provider: "E2B" }));
      await expect(ask).toBeVisible({ timeout: 60_000 });
      await ask.getByRole("button", { name: m.cardCloudAskAllow(), exact: true }).click();
      await awaitReport(page, LEAVING_BY_CARD_TITLE, LEAVING_REPORT);
      await expect(card(LEAVING_BY_CARD_TITLE)).toBeVisible();
      await expect(shownCardFrame(page).locator("body")).toContainText(LEAVING_MISSING);
      await picture("after-card", card(LEAVING_BY_CARD_TITLE));
      if (evidence)
        await heroShot(app, page, {
          region: card(LEAVING_BY_CARD_TITLE),
          name: "leave-cloud-sandbox",
        });
      expect(standIn.machines.size).toBe(1);
    });

    await test.step("the card's yes takes it to this computer with its work, then the machine is gone", async () => {
      const key = await awaitReport(page, LEAVING_BY_CARD_TITLE, LEAVING_REPORT);
      const was = await recordOf(page, key);
      await card(LEAVING_BY_CARD_TITLE)
        .getByRole("button", { name: m.recordMoveOpen(), exact: true })
        .click();
      await arrived(key, LEAVING_BY_CARD_TITLE, was);
    });

    await start(LEAVING_TITLE);
    const key = await awaitReport(page, LEAVING_TITLE, LEAVING_REPORT);
    const was = await recordOf(page, key);
    const [machine] = standIn.machines.keys();
    /** Move to a computer on the record, by keys. */
    const move = async () => {
      await openRecord(page, key, was.id);
      await runFromSearch(app, page, "task.move-computer");
      await expect(recordBar(page)).toHaveAttribute("data-record-footer", "move");
      const here = page.locator(`[data-record-move-to="${RUNS_ON_THIS_MAC}"]`);
      await pressKey(here, "Space");
      await expect(here).toHaveAttribute("aria-checked", "true");
      await picture("after-record-choice");
      await pressKey(page.locator("[data-record-move-confirm]"), "Enter");
    };

    await test.step("while the provider refuses the key, the task and its machine stay, and the record says why", async () => {
      standIn.revoked = true;
      await move();
      await expect
        .poll(async () => (await recordOf(page, key)).lines.at(-1), { timeout: 60_000 })
        .toContain("It stays in its cloud sandbox");
      await showRecordTab(page, "activity");
      await picture("after-record-stays");
      expect([...standIn.machines.keys()]).toEqual([machine]);
      await runFromSearch(app, page, "settings.integrations");
      const again = accounts.cloudNewKey(page, "e2b");
      await expect(again).toBeVisible({ timeout: 30_000 });
      standIn.revoked = false;
      await accounts.typeE2bKey(again, KEY);
      await expect(again).toHaveCount(0);
      await page.keyboard.press("Escape");
    });

    await test.step("Move to a computer on its record brings it here, in the same conversation", async () => {
      await move();
      await arrived(key, LEAVING_TITLE, was);
      expect((await recordOf(page, key)).lines).toContainEqual(
        expect.stringMatching(/moved it from its cloud sandbox to /),
      );
      await showRecordTab(page, "info");
      await picture("after-record-moved");
      const folder = (mockProvider?.requestBodies() ?? [])
        .map(evidenceFolder)
        .find((path) => path.includes(was.id));
      if (!folder) throw new Error("No request names the task's evidence folder.");
      expect(readFileSync(join(folder, "drawn.html"), "utf8")).toBe(LEAVING_PAGE);
      await expect.poll(containers, { timeout: 30_000 }).toEqual(before);
    });
  } finally {
    await launched.close();
    await standIn.close();
  }
});
