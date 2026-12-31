import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ApprovalMode } from "@shared/approvalMode";
import { INTEGRATION_APPROVAL_WORDS, INTEGRATION_ASK_WORDS } from "../../src/shared/integrations";
import { scratchDir } from "../helpers/scratchDirs";
import { askTitle, expectYeses } from "./allowMenu";
import { cardBody } from "./frames";
import { type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { answerDecisionsWithJev, type JevStandIn, startJevStandIn } from "./jevStandIn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  GITHUB_MODE_CALLS,
  GITHUB_MODE_MARKER,
  GITHUB_MODE_REASON,
  GITHUB_TOOL_MODE_MARKER,
  GITHUB_TOOL_MODE_REPORT,
  githubCrewMode,
  githubToolCrewMode,
} from "./scenarios/githubPlaceAllow";
import { showCard, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * The crew's mode inside the one consent check (INF-8232's plan, part 6;
 * the captain's pick: "the mode works inside the one check; one card per
 * write"). A Pi crewmate reads one GitHub issue, then files one, each with
 * a bare integrations command, after the captain set both actions to
 * Always allow. The action gate passes the command, so the one check
 * alone applies the mode: under Ask first the read runs and the change asks on its approval
 * card with Only this time alone; under Automatic review the reviewer
 * reads the change, not the read, and its block asks on the ordinary card.
 * The same write sent through the `github_write` tool gets the same
 * answer in both modes ("The same holds for github_write's kept writes").
 */

let launched: LaunchedApp | undefined;
let github: GitHubStub | undefined;
let jev: JevStandIn | undefined;

test.afterEach(async () => {
  await launched?.close();
  await github?.close();
  await jev?.close();
  launched = undefined;
  github = undefined;
  jev = undefined;
});

const [READ, WRITE] = GITHUB_MODE_CALLS;
/** The change's card, named by the short title of the task whose prompt `marker` starts. */
const changeTitle = (marker: string) => askTitle.change(marker, "octo/meterlab");

const titles = (page: Page) =>
  page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title));

/** Launch with the GitHub sign-in, set the crew's mode, and Always allow both GitHub actions. */
async function start(
  mode: ApprovalMode,
  env: Record<string, string> = {},
  marker: string = GITHUB_MODE_MARKER,
) {
  const userDataDir = scratchDir("infinitary-crew-mode-");
  seedGitHubSignIn(userDataDir);
  github = await startGitHubStub({ host: "github.com" });
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [githubCrewMode, githubToolCrewMode],
    userDataDir,
    env: { ...github.env, ...env },
  });
  const { page } = launched;
  if (env.INFINITARY_JEV_URL) await answerDecisionsWithJev(page);
  await page.evaluate((picked) => window.infinitary.settings.setCrewActions(picked), mode);
  const rules = await page.evaluate(async () => {
    const row = (await window.infinitary.integrations.list()).integrations.find(
      (one) => one.name === "GitHub",
    );
    await window.infinitary.integrations.rule(row?.id ?? "", "read", true, row?.runsRevision);
    const after = (await window.infinitary.integrations.list()).integrations.find(
      (one) => one.id === row?.id,
    );
    const view = await window.infinitary.integrations.rule(
      row?.id ?? "",
      "write",
      true,
      after?.runsRevision,
    );
    return view.integrations
      .find((one) => one.id === row?.id)
      ?.actions.map((action) => [action.name, action.rule]);
  });
  expect(rules).toEqual(
    expect.arrayContaining([
      ["read", "allow"],
      ["write", "allow"],
    ]),
  );
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${marker}`);
  await input.press("Enter");
  return launched;
}

async function approval(page: Page, title: string) {
  await expect.poll(() => titles(page), { timeout: 90_000 }).toContain(title);
  await showCard(page, title);
  return shownCard(page, title);
}

test("under Ask first a crewmate's GitHub read runs, and its change asks once though Always allow is set", async () => {
  test.setTimeout(240_000);
  const { app, page } = await start("ask");
  const title = changeTitle(GITHUB_MODE_MARKER);
  const card = await approval(page, title);

  // The read ran with no card: under Ask first the action gate would have
  // stopped its shell command had it not passed the integrations command.
  expect(github?.requests()).toContain(`GET ${READ.path}`);
  expect(github?.requests()).not.toContain(`POST ${WRITE.path}`);

  const body = cardBody(page, title);
  await expect(body.locator("[data-inf-ask-facts]")).toContainText(GITHUB_MODE_REASON);
  await expect(body.locator("[data-inf-ask-first]")).toHaveText(INTEGRATION_ASK_WORDS.askFirst);
  await expect(body.locator("[data-inf-ask-reach]")).toContainText(INTEGRATION_ASK_WORDS.onceLine);
  await expect(card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.task })).toHaveCount(0);
  await expect(
    card.getByRole("button", { name: INTEGRATION_ASK_WORDS.alwaysHere, exact: true }),
  ).toHaveCount(0);
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidenceDir) {
    await resizeWindow(app, page, { width: 1280, height: 900 });
    const maximize = card.locator('[data-card-size-toggle="maximize"]');
    if (await maximize.count()) await pressKey(maximize, "Enter");
    await regionShot(card, join(evidenceDir, "ask-first-card-after.png"));
    await heroShot(app, page, { region: card, name: "integration-ask-first-asks-once" });
  }

  await pressKey(
    card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.once, exact: true }),
    "Enter",
  );
  await expect
    .poll(() => github?.requests().filter((one) => one === `POST ${WRITE.path}`).length, {
      timeout: 30_000,
    })
    .toBe(1);
  await expect.poll(() => titles(page), { timeout: 30_000 }).not.toContain(title);
});

test("under Automatic review the reviewer reads a crewmate's GitHub change, not its read, and its block asks the captain", async () => {
  test.setTimeout(240_000);
  jev = await startJevStandIn((id) => (id === "review" ? "block-data" : undefined));
  const { page } = await start("auto", { INFINITARY_JEV_URL: jev.url });
  const title = changeTitle(GITHUB_MODE_MARKER);
  const card = await approval(page, title);

  expect(github?.requests()).toContain(`GET ${READ.path}`);
  expect(github?.requests()).not.toContain(`POST ${WRITE.path}`);
  // The reviewer read the change once, named as the integrations call it is.
  const reviewed = (jev?.asked ?? []).flatMap((one) =>
    one.id === "review" ? [String(one.state.action_input ?? "")] : [],
  );
  expect(reviewed).toHaveLength(1);
  expect(JSON.parse(reviewed[0] ?? "{}")).toMatchObject({
    name: "GitHub",
    action: "write",
    input: { method: WRITE.method, path: WRITE.path },
  });
  // Its block asks on the ordinary card, which keeps the task's yes.
  await expectYeses(card, ["once", "task", "place"]);
  await expect(cardBody(page, title).locator("[data-inf-ask-first]")).toHaveCount(0);
});

test("under Ask first a crewmate's github_write asks once on the same card though Always allow is set", async () => {
  test.setTimeout(240_000);
  const { page } = await start("ask", {}, GITHUB_TOOL_MODE_MARKER);
  const title = changeTitle(GITHUB_TOOL_MODE_MARKER);
  const card = await approval(page, title);

  expect(github?.requests()).not.toContain(`POST ${WRITE.path}`);
  const body = cardBody(page, title);
  await expect(body.locator("[data-inf-ask-facts]")).toContainText(GITHUB_MODE_REASON);
  await expect(body.locator("[data-inf-ask-first]")).toHaveText(INTEGRATION_ASK_WORDS.askFirst);
  await expect(card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.task })).toHaveCount(0);
  await expect(
    card.getByRole("button", { name: INTEGRATION_ASK_WORDS.alwaysHere, exact: true }),
  ).toHaveCount(0);

  await pressKey(
    card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.once, exact: true }),
    "Enter",
  );
  await expect
    .poll(() => github?.requests().filter((one) => one === `POST ${WRITE.path}`).length, {
      timeout: 30_000,
    })
    .toBe(1);
  // The crewmate heard the click's answer and reported after it.
  await expect
    .poll(
      () =>
        page.evaluate(async (marker) => {
          const row = (await window.infinitary.tasks.board()).tasks.find((task) =>
            task.title.includes(marker),
          );
          return row ? ((await window.infinitary.tasks.detail(row.id))?.outcome ?? "") : "";
        }, GITHUB_TOOL_MODE_MARKER),
      { timeout: 45_000 },
    )
    .toContain(GITHUB_TOOL_MODE_REPORT);
});

test("under Automatic review the reviewer reads a crewmate's github_write once, and its block asks the captain", async () => {
  test.setTimeout(240_000);
  jev = await startJevStandIn((id) => (id === "review" ? "block-data" : undefined));
  const { page } = await start("auto", { INFINITARY_JEV_URL: jev.url }, GITHUB_TOOL_MODE_MARKER);
  const title = changeTitle(GITHUB_TOOL_MODE_MARKER);
  const card = await approval(page, title);

  expect(github?.requests()).not.toContain(`POST ${WRITE.path}`);
  const reviewed = (jev?.asked ?? []).flatMap((one) =>
    one.id === "review" ? [String(one.state.action_input ?? "")] : [],
  );
  expect(reviewed).toHaveLength(1);
  expect(reviewed[0]).toContain(WRITE.path);
  await expectYeses(card, ["once", "task", "place"]);
  await expect(cardBody(page, title).locator("[data-inf-ask-first]")).toHaveCount(0);
});
