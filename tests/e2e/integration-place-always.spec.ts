import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATION_APPROVAL_WORDS, INTEGRATION_ASK_WORDS } from "../../src/shared/integrations";
import { scratchDir } from "../helpers/scratchDirs";
import { askTitle, expectYeses, pressAllow } from "./allowMenu";
import { cardBody } from "./frames";
import { type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  GITHUB_ALWAYS_CALLS,
  GITHUB_ALWAYS_MARKER,
  GITHUB_LATER_CALLS,
  GITHUB_LATER_MARKER,
  githubAlwaysHere,
  githubLaterCalls,
} from "./scenarios/githubPlaceAllow";
import { settingsSection } from "./settings";
import { showCard, shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

let launched: LaunchedApp | undefined;
let github: GitHubStub | undefined;

test.afterEach(async () => {
  await launched?.close();
  await github?.close();
});

const titles = (page: Page) =>
  page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title));

async function approval(page: Page, title: string) {
  await expect.poll(() => titles(page), { timeout: 60_000 }).toContain(title);
  await showCard(page, title);
  return shownCard(page, title);
}

async function brief(page: Page, marker: string) {
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${marker}`);
  await input.press("Enter");
}

const sent = (call: { method: string; path: string }) => `${call.method} ${call.path}`;

// INF-7339 piece 2, the captain's pick "The same place only; the whole action
// stays a Settings choice": Always allow here on one task's change in a GitHub
// project lets another task change that project without a card, while another
// project and a removal still ask; Settings lists the place with its Remove,
// and each open task's yes by task.
test("Always allow here on GitHub lets any task change that project, and Remove in Settings makes it ask again", async () => {
  test.setTimeout(300_000);
  const userDataDir = scratchDir("infinitary-place-always-");
  seedGitHubSignIn(userDataDir);
  github = await startGitHubStub({ host: "github.com" });
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [githubAlwaysHere, githubLaterCalls],
    userDataDir,
    env: github.env,
  });
  const { app, page } = launched;
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidenceDir) await resizeWindow(app, page, { width: 1280, height: 900 });
  const changeTitle = askTitle.change(GITHUB_ALWAYS_MARKER, "octo/meterlab");
  const otherTitle = askTitle.change(GITHUB_LATER_MARKER, "octo/meterbox");
  const removalTitle = askTitle.removal(GITHUB_LATER_MARKER, "octo/meterlab");

  await brief(page, GITHUB_ALWAYS_MARKER);
  const card = await approval(page, changeTitle);
  await expect(cardBody(page, changeTitle).locator("[data-inf-ask-reach]")).toContainText(
    INTEGRATION_ASK_WORDS.alwaysHereLine,
  );
  if (evidenceDir) {
    await regionShot(card, join(evidenceDir, "change-card-always-after.png"));
    await heroShot(app, page, { region: card, name: "integration-always-allow-here" });
  }
  await pressAllow(card, "place");
  await expect
    .poll(() => github?.requests() ?? [], { timeout: 60_000 })
    .toContain(sent(GITHUB_ALWAYS_CALLS[0]));

  // Another task: its change in the same project runs with no card; one in
  // another project asks, and the captain turns it down.
  await brief(page, GITHUB_LATER_MARKER);
  const other = await approval(page, otherTitle);
  expect(github.requests()).toContain(sent(GITHUB_LATER_CALLS[0]));
  await expect(cardBody(page, otherTitle).locator("[data-inf-ask-facts]")).toContainText(
    "octo/meterbox",
  );
  await pressKey(
    other.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.deny, exact: true }),
    "Enter",
  );
  // A removal in the kept project asks, and its card offers no lasting yes.
  const removal = await approval(page, removalTitle);
  await expectYeses(removal, ["once", "task"]);
  if (evidenceDir) await regionShot(removal, join(evidenceDir, "removal-card-always-after.png"));
  await pressAllow(removal, "task");
  await expect
    .poll(() => github?.requests() ?? [], { timeout: 60_000 })
    .toContain(sent(GITHUB_LATER_CALLS[2]));
  expect(github.requests()).not.toContain(sent(GITHUB_LATER_CALLS[1]));

  // Settings lists the place under its action, and the task's yes by task.
  await runFromSearch(app, page, "settings.integrations");
  const settings = settingsSection(page, "integrations");
  await pressKey(settings.locator('[data-integration-toggle="github"]'), "Enter");
  const list = settings.locator('[data-integration-actions="github"]');
  const place = list.locator('[data-integration-place="changes /repos/octo/meterlab"]');
  await expect(place).toContainText(m.settingsIntegrationsPlace());
  await expect(place).toContainText(m.integrationsPlaceChanges({ project: "octo/meterlab" }));
  const yeses = settings.locator('[data-integration-task-yeses="github"]');
  // The yes sits under the task that chose it, and the first task holds none.
  await expect(yeses.locator("[data-integration-task-yes]")).toHaveCount(1);
  const laterTask = yeses
    .locator("[data-integration-task-yes]")
    .filter({ hasText: GITHUB_LATER_MARKER });
  await expect(laterTask.locator('[data-integration-task-yes-action="write"]')).toHaveText(
    m.settingsIntegrationsTaskYes({
      action: "Change something on GitHub",
      place: m.integrationsPlaceRemovals({ project: "octo/meterlab" }),
    }),
  );
  if (evidenceDir) {
    await regionShot(list, join(evidenceDir, "settings-github-after.png"));
    await regionShot(yeses, join(evidenceDir, "settings-task-yeses-after.png"));
  }
  await pressKey(
    place.getByRole("button", { name: m.settingsIntegrationsPlaceRemove(), exact: true }),
    "Enter",
  );
  await expect(place).toHaveCount(0);

  // With the place removed, the same change from a new task asks again.
  await page.keyboard.press("Escape");
  await brief(page, GITHUB_ALWAYS_MARKER);
  await approval(page, changeTitle);
  expect(github.requests().filter((one) => one === sent(GITHUB_ALWAYS_CALLS[0]))).toHaveLength(1);
});
