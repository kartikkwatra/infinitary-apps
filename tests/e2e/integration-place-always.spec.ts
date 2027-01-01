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
import { expandDock, expectRecordSized, openRecord, recordFrame, showRecordTab } from "./rails";
import {
  GITHUB_ALWAYS_CALLS,
  GITHUB_ALWAYS_MARKER,
  GITHUB_LATER_CALLS,
  GITHUB_LATER_MARKER,
  GITHUB_LOOK_CALLS,
  GITHUB_LOOK_MARKER,
  GITHUB_PLACE_CALLS,
  GITHUB_PLACE_MARKER,
  githubAlwaysHere,
  githubLaterCalls,
  githubLookOnly,
  githubPlaceAllow,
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

// The captain's words: "Always ask, whatever lasting yes is saved", and "make it
// clear the ask is only triggered because the task is not originally allowed to
// change anything".
test("a task told to change nothing asks in a project Always allow here covers, and says why", async () => {
  test.setTimeout(300_000);
  const userDataDir = scratchDir("infinitary-place-look-");
  seedGitHubSignIn(userDataDir);
  github = await startGitHubStub({ host: "github.com" });
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [githubPlaceAllow, githubLookOnly],
    userDataDir,
    env: github.env,
  });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 900 });
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;

  // A task meant to change things: Always allow here lets its later changes run.
  await brief(page, GITHUB_PLACE_MARKER);
  await pressAllow(
    await approval(page, askTitle.change(GITHUB_PLACE_MARKER, "octo/meterlab")),
    "place",
  );
  const removal = await approval(page, askTitle.removal(GITHUB_PLACE_MARKER, "octo/meterlab"));
  await expect(
    cardBody(page, askTitle.removal(GITHUB_PLACE_MARKER, "octo/meterlab")).locator(
      "[data-inf-ask-asks]",
    ),
  ).not.toHaveText(m.allowWhyOnlyAnswers());
  expect(github.requests()).toContain(sent(GITHUB_PLACE_CALLS[2]));
  await pressKey(
    removal.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.deny, exact: true }),
    "Enter",
  );

  // Its timeline names the saved yes each of them went on.
  const changer = await page.evaluate(async (marker) => {
    const task = (await window.infinitary.tasks.board()).tasks.find((one) =>
      one.title.includes(marker),
    );
    return task && { id: task.id, key: task.key };
  }, GITHUB_PLACE_MARKER);
  if (!changer) throw new Error("the changing task has no row");
  await expandDock(page, "now");
  await openRecord(page, changer.key, changer.id);
  await showRecordTab(page, "activity");
  const activity = recordFrame(page).locator('[data-record-section="timeline"]');
  await pressKey(activity.locator("[data-record-earlier] > summary"), "Enter");
  // The click on Always allow here has a line of its own, so the words around the yes are read too.
  const [savedYes = ""] = m
    .recordNoteSavedYes({
      yes: INTEGRATION_ASK_WORDS.alwaysHere,
      action: "write",
      connection: "GitHub",
      words: "|",
      ended: "",
    })
    .split("|");
  await expect(activity).toContainText(savedYes, { useInnerText: true });
  await expectRecordSized(page);
  if (evidenceDir) await regionShot(activity, join(evidenceDir, "timeline-after.png"));

  // The task told to change nothing asks for the same place, and says that is why.
  const before = github.requests().filter((one) => one === sent(GITHUB_LOOK_CALLS[0])).length;
  await brief(page, GITHUB_LOOK_MARKER);
  const lookTitle = askTitle.change(GITHUB_LOOK_MARKER, "octo/meterlab");
  const look = await approval(page, lookTitle);
  await expect(cardBody(page, lookTitle).locator("[data-inf-ask-asks]")).toHaveText(
    m.allowWhyOnlyAnswers(),
  );
  // No decision model screens such a task's asks, so its card must not say one may.
  await expect(cardBody(page, lookTitle).locator("body")).not.toContainText(
    INTEGRATION_ASK_WORDS.stillScreened,
  );
  await expectYeses(look, ["once", "task"]);
  if (evidenceDir) await regionShot(look, join(evidenceDir, "look-only-card-after.png"));
  const lookSent = () =>
    github?.requests().filter((one) => one === sent(GITHUB_LOOK_CALLS[0])).length;
  expect(lookSent()).toBe(before);
  await pressAllow(look, "task");
  await expect.poll(lookSent, { timeout: 60_000 }).toBe(before + 1);
});
