import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { REVIEW_ADVICE_FOLD } from "../../src/core/orchestrator/reviewAdviceWords";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { DEFAULT_WORDS } from "../../src/shared/plugins/bridge";
import type { TaskView } from "../../src/shared/tasks";
import { workPostureLabel } from "../../src/shared/workPostureWords";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { type GitHubStub, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { GROK, GROK_NAME, HEAVY, HEAVY_NAME, placeModels, xaiWorld } from "./grokWorld";
import { type LaunchedApp, launchApp } from "./launch";
import { atRest, resizeWindow } from "./layout";
import { MOCK_MODEL_ID } from "./mockModels";
import { REVIEWED_TIER_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot, windowShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { dockRegion, expandDock } from "./rails";
import {
  REVIEW_ADVICE_BLOCK_WORDS,
  REVIEW_ADVICE_BLOCKED_REASON,
  REVIEW_ADVICE_HOLD_WORDS,
  REVIEW_ADVICE_NEW_OPTION,
  REVIEW_ADVICE_PASS_ANSWER,
  REVIEW_ADVICE_PASS_WORDS,
  REVIEW_ADVICE_STATES,
  REVIEW_ADVICE_WHY,
  reviewAdvice,
} from "./scenarios/reviewAdvice";
import {
  MOCK_REVIEW_ASK_CARD_TITLE,
  MOCK_REVIEW_KEEP_LABEL,
  MOCK_REVIEWED_CHANGE,
  reviewedTier,
} from "./scenarios/reviewedTier";
import { cardReply, clickInBody, showCard, shownCard, shownEntry } from "./stack";
import { commandSearch, pressWindowKey, untilWindowCommands } from "./windowKeys";

/**
 * Advise on a Review finding card (docs/delivery-rigor.md, "Advising on
 * review findings"). The ask: "an 'advise' button on review finding cards
 * ... somewhat similar to 'critique' on plan cards", where another model
 * assesses "whether the finding is correct, whether there are better options
 * not listed, or whether the recommendation should be on a different option",
 * with the plan's answer that the reviewer revises its card. What the card
 * then says is a later ask: it must "make it more clear what the outcome of
 * the advise is".
 *
 * Real: the app, the card, its footer, menu and keys, the press, the
 * advice's start, routing, working copy and record, the verdict's intake,
 * the reviewer's wake and the review's close. Stand-ins: the models (the mock
 * provider): a scripted adviser and reviewer prove the host's side only; how
 * a real adviser judges findings is scored under `tests/review-advice-eval/`;
 * and GitHub (`./githubStub.ts`).
 *
 * Each test keeps pictures of its views, and the first the release note's
 * hero pair, in its `evidence/` folder (docs/testing.md, "Per-run e2e evidence").
 */

const BUILDER_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER}`;
const PRESS_WORDS = "Is there a smaller way?";

let launched: LaunchedApp;
let github: GitHubStub;
let repoDir: string;

/** The app over one project; `grok` serves the stand-in xAI models in the mock model's place. */
async function open(grok: boolean): Promise<void> {
  const userDataDir = scratchDir("infinitary-review-advice-");
  ({ repoDir } = seedRepo(userDataDir));
  github = await startGitHubStub();
  github.servePull({ number: 58, ...MOCK_REVIEWED_CHANGE });
  github.headOf((branch) =>
    execFileSync("git", ["-C", repoDir, "rev-parse", `refs/heads/${branch}`], {
      encoding: "utf8",
    }).trim(),
  );
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "direct-pr",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  const world = grok ? xaiWorld(userDataDir) : undefined;
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [reviewAdvice, reviewedTier],
    userDataDir,
    ...(world ? { modelsJson: world.modelsJson } : {}),
    env: { ...github.env, ...(world ? { INFINITARY_QUOTA_FIXTURE_DIR: world.quotaDir } : {}) },
  });
}
test.afterEach(async () => {
  await launched?.close();
  await github?.close();
});

const evidence = (name: string): string => test.info().outputPath("evidence", name);

const board = async (page: Page): Promise<TaskView[]> =>
  (await page.evaluate(() => window.infinitary.tasks.board())).tasks;

const detail = (page: Page, id: string) =>
  page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id);

/** The reviewer's finding card on the stack, with the builder and the review it belongs to. */
async function findingCardUp({ grok = false } = {}): Promise<{
  builderId: string;
  reviewId: string;
}> {
  await open(grok);
  const { page, app } = launched;
  await resizeWindow(app, page, { width: 1200, height: 900 });
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${BUILDER_TITLE}`);
  await input.press("Enter");
  if (grok) {
    // Placed once the builder runs on Grok 5, so its review goes to Heavy at Hard.
    await expect
      .poll(async () => {
        const task = (await board(page)).find((each) => each.title === BUILDER_TITLE);
        return task && (await detail(page, task.id)).modelLabel;
      })
      .toBe(GROK_NAME);
    await placeModels(page);
  }
  await expect(shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE)).toBeVisible({ timeout: 90_000 });
  const tasks = await board(page);
  const builder = tasks.find((task) => task.title === BUILDER_TITLE);
  const review = tasks.find((task) => task.reviewOf === builder?.id);
  if (!builder || !review) throw new Error("no reviewed task on the board");
  return { builderId: builder.id, reviewId: review.id };
}

/** Presses Advise by its key, with words in the reply field, and waits for the card to leave. */
async function advise(words: string): Promise<void> {
  const { page, app } = launched;
  await cardReply(page).field.fill(words);
  await untilWindowCommands(page);
  await pressWindowKey(app, "2", ["meta"]);
  await expect(shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE)).toHaveCount(0);
}

/** The Advice block, which opens the card above everything its reviewer wrote. */
const adviceBlock = (page: Page) =>
  cardBody(page, MOCK_REVIEW_ASK_CARD_TITLE).locator(
    "body > [data-inf-review-advice-block]:first-child",
  );

/** An option by the words a screen reader hears for it, its tags included. */
const option = (page: Page, name: string) =>
  cardBody(page, MOCK_REVIEW_ASK_CARD_TITLE).getByRole("radio", { name, exact: true });

type AdviceStep = { name: string; words: string; says: string[]; state: "ok" | "warn" };

/** Ask for advice once per step and read what the block says as the card comes back. */
async function expectStates(steps: AdviceStep[]) {
  const { page } = launched;
  const block = adviceBlock(page);
  for (const { name, words, says, state } of steps) {
    await advise(words);
    await expect(shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE)).toBeVisible({ timeout: 90_000 });
    for (const line of says) await expect(block).toContainText(line);
    await expect(block).toHaveAttribute("data-state", state);
    await regionShot(shownEntry(page), evidence(`after-finding-card-${name}.png`));
  }
}

test("Advise sends a finding card away, answers nothing, and the card comes back revised by its reviewer", async () => {
  test.setTimeout(240_000);
  const { builderId, reviewId } = await findingCardUp();
  const { page, app } = launched;
  const card = shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE);
  const button = card.getByRole("button", { name: m.cardReviewAdvice(), exact: true });
  const main = card.getByRole("button", { name: MOCK_REVIEW_KEEP_LABEL, exact: true });
  await expect(button).toBeVisible();
  const [adviseBox, mainBox] = [await button.boundingBox(), await main.boundingBox()];
  expect(adviseBox && mainBox && adviseBox.x < mainBox.x).toBe(true);
  await regionShot(shownEntry(page), evidence("after-finding-card.png"));

  // The menu on its arrow is the review model menu, Auto checked; opening it starts nothing.
  await card.locator("[data-review-model-menu]").click();
  await expect(page.getByRole("menu").first()).toHaveAccessibleName(
    m.cardReviewModelHead({ button: m.cardReviewAdvice() }),
  );
  await expect(page.locator('[data-menu-item="auto"]')).toHaveAttribute("aria-checked", "true");
  await atRest(page.getByRole("menu").first());
  await windowShot(page, evidence("after-advise-menu.png"));
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await advise(PRESS_WORDS);
  await expect(card).toBeVisible({ timeout: 90_000 });
  const body = cardBody(page, MOCK_REVIEW_ASK_CARD_TITLE);
  await expect(body.getByText(REVIEW_ADVICE_FOLD)).toBeVisible();
  // The reviewer moved its recommendation to the option the advice added.
  await expect(body.locator('input[value="dash"]')).toHaveAttribute("data-inf-recommended", "");
  // The block says what it concluded, why, and what became of it, with its evidence folded.
  const block = adviceBlock(page);
  await expect(block).toContainText(m.cardAdviserOptionAdded({ model: MOCK_MODEL_ID }));
  await expect(block).toContainText(REVIEW_ADVICE_WHY);
  await expect(block).toContainText(m.cardAdviserFindingPartly());
  await expect(block).toContainText(m.cardAdviserRecommendationToPick());
  await expect(block).toHaveAttribute("data-state", "warn");
  const checked = block.getByText("src/meter.ts:40", { exact: false });
  await expect(checked).toBeHidden();
  await expect(
    option(
      page,
      `${REVIEW_ADVICE_NEW_OPTION}, one line ${DEFAULT_WORDS} ${m.cardAdviserAdvisersPick()}`,
    ),
  ).toBeVisible();
  await expect(
    option(page, `Say Nothing yet, one line ${m.cardAdviserWasRecommended()}`),
  ).toBeVisible();
  await expect(
    shownEntry(page).getByRole("button", { name: m.cardReviewAdviceAgain(), exact: true }),
  ).toBeVisible();
  await expect(
    shownEntry(page).getByText(m.cardReviewAdviceStartedWords({ words: PRESS_WORDS })),
  ).toBeVisible();
  await regionShot(shownEntry(page), evidence("after-finding-card-revised.png"));
  await heroShot(app, page, {
    region: shownEntry(page),
    name: "advice-outcome",
    dir: evidence("hero"),
  });
  await clickInBody(block.getByText(m.cardAdviserChecked()));
  await expect(checked).toBeVisible();
  await regionShot(shownEntry(page), evidence("after-finding-card-advice-fold.png"));

  for (const id of [builderId, reviewId]) {
    const { status, events } = await detail(page, id);
    expect(status).toBe("active");
    expect(events.some((event) => event.kind === "card_resolved")).toBe(false);
  }
  const advice = (await board(page)).find((task) => task.title.startsWith("Advice:"));
  expect(advice && (await detail(page, advice.id))).toMatchObject({
    status: "done",
    parentId: reviewId,
  });

  // The tags are the app's drawing: the recorded answer holds the option's own words.
  await clickInBody(body.locator('input[value="dash"]'));
  await shownEntry(page).getByRole("button", { name: MOCK_REVIEW_KEEP_LABEL, exact: true }).click();
  await expect
    .poll(async () => {
      const { events } = await detail(page, reviewId);
      const answers = events.findLast((event) => event.kind === "card_resolved")?.data?.answers;
      return Array.isArray(answers) && answers.find((answer) => answer.name === "later-copy");
    })
    .toMatchObject({ values: ["dash"], labels: [`${REVIEW_ADVICE_NEW_OPTION}, one line`] });
});

test("A finding card comes back saying whether its adviser agrees, what it picks and what the reviewer did", async () => {
  test.setTimeout(300_000);
  await findingCardUp();
  const { page } = launched;
  const { agrees, kept, leftOut, wrongKept, several } = REVIEW_ADVICE_STATES;
  const model = MOCK_MODEL_ID;
  await expectStates([
    { name: "agrees", words: agrees.words, says: [m.cardAdviserAgrees({ model })], state: "ok" },
    { name: "kept", words: kept.words, says: [m.cardAdviserPickKept({ model })], state: "warn" },
    {
      name: "left-out",
      words: leftOut.words,
      says: [m.cardAdviserOptionLeftOut({ model }), m.cardAdviserNewByReply()],
      state: "warn",
    },
    {
      name: "wrong-kept",
      words: wrongKept.words,
      says: [m.cardAdviserWrongKept({ model })],
      state: "warn",
    },
    {
      name: "several",
      words: several.words,
      says: [
        m.cardAdviserDiffers({ model, differs: "1", questions: "2" }),
        m.cardAdviserRowPickMoved({ option: "Keep the copy, nothing to change" }),
        m.cardAdviserRowAgrees(),
      ],
      state: "warn",
    },
  ]);
  await expect(
    option(
      page,
      `As built Keep the copy, nothing to change ${DEFAULT_WORDS} ${m.cardAdviserAdvisersPick()}`,
    ),
  ).toBeVisible();
});

test("A finding card says the recommendation moved to its adviser's pick, and that a finding holds only in part", async () => {
  test.setTimeout(240_000);
  await findingCardUp();
  const { page } = launched;
  const { pickMoved, partlySame } = REVIEW_ADVICE_STATES;
  const model = MOCK_MODEL_ID;
  await expectStates([
    {
      name: "pick-moved",
      words: pickMoved.words,
      says: [m.cardAdviserPickMoved({ model }), m.cardAdviserFindingYes()],
      state: "warn",
    },
  ]);
  await expect(
    option(page, `Say Nothing yet, one line ${m.cardAdviserWasRecommended()}`),
  ).toBeVisible();
  await expectStates([
    {
      name: "partly-same",
      words: partlySame.words,
      says: [m.cardAdviserPartlySame({ model }), m.cardAdviserNothingMoved()],
      state: "warn",
    },
  ]);
});

test("A finding its reviewer withdrew after advice comes back as a note that says why", async () => {
  test.setTimeout(240_000);
  await findingCardUp();
  const { page } = launched;
  await advise(REVIEW_ADVICE_STATES.withdrawn.words);
  await expect(shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE)).toBeVisible({ timeout: 90_000 });
  const block = adviceBlock(page);
  await expect(block).toContainText(m.cardAdviserWrongWithdrawn({ model: MOCK_MODEL_ID }));
  await expect(block).toContainText(m.cardAdviserNothingWaits());
  await expect(
    shownEntry(page).getByRole("button", { name: m.cardReviewAdviceAgain(), exact: true }),
  ).toHaveCount(0);
  await regionShot(shownEntry(page), evidence("after-finding-card-withdrawn.png"));
});

test("A finding card away for its advice names it on the builder's row and opens early from command search", async () => {
  test.setTimeout(240_000);
  const { builderId } = await findingCardUp();
  const { page, app } = launched;
  await advise(REVIEW_ADVICE_HOLD_WORDS);
  const running = new RegExp(
    `^${m.taskPostureAdvice({ model: "\u0000" }).replace("\u0000", ".+")}$`,
  );
  await expect
    .poll(async () => {
      const row = (await board(page)).find((task) => task.id === builderId);
      return row?.workPosture && workPostureLabel(row.workPosture);
    })
    .toMatch(running);
  // The adviser's working copy stands at the version the review read, which main does not hold.
  const heads = new Map(
    execFileSync("git", ["-C", repoDir, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n\n")
      .map((tree) => [
        /^worktree .*\/(.+)$/m.exec(tree)?.[1] ?? "",
        /^HEAD (.+)$/m.exec(tree)?.[1] ?? "",
      ]),
  );
  const advice = (await board(page)).find((task) => task.title.startsWith("Advice:"));
  const main = execFileSync("git", ["-C", repoDir, "rev-parse", "main"], { encoding: "utf8" });
  expect(heads.get(advice?.id ?? "")).toBe(heads.get(builderId));
  expect(heads.get(advice?.id ?? "")).not.toBe(main.trim());
  await expandDock(page, "now");
  await atRest(dockRegion(page, "now"));
  await windowShot(page, evidence("after-advice-running-row.png"));

  const search = commandSearch(page);
  await pressWindowKey(app, "k", ["meta"]);
  await expect(search.field).toBeFocused();
  await search.field.fill("Later copy");
  const row = search.dialog
    .locator("[role='option'][data-command-card]")
    .filter({ hasText: MOCK_REVIEW_ASK_CARD_TITLE });
  await expect(row).toContainText(m.shellCardSearchAwayAdvice());
  await row.click();
  await expect(shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE)).toBeVisible();
  await expect(adviceBlock(page)).toHaveAttribute("data-state", "running");
  await regionShot(shownEntry(page), evidence("after-finding-card-early.png"));
});

test("Advise runs on the model picked on its menu, which tags the builder's model and the reviewer's", async () => {
  test.setTimeout(240_000);
  const { reviewId } = await findingCardUp({ grok: true });
  const { page } = launched;
  expect((await detail(page, reviewId)).modelLabel).toBe(HEAVY_NAME);
  await page.evaluate(
    (id) => window.infinitary.models.setSlotMembership(id, "high", true),
    `xai/${GROK}`,
  );
  const card = shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE);
  const item = (id: string) => page.locator(`[data-menu-item="${id}"]`);
  await card.locator("[data-review-model-menu]").click();
  await item("level:high").hover();
  // Left alone the advice takes Grok 5, so only a kept pick runs it on Heavy.
  await expect(item("auto:high")).toContainText(m.recordModelMenuAutoPick({ model: GROK_NAME }));
  await expect(item("auto:high")).not.toContainText(HEAVY_NAME);
  await expect(item(`model:high:xai/${GROK}`)).toContainText(m.cardReviewModelBuilt());
  await expect(item(`model:high:xai/${HEAVY}`)).toContainText(m.cardReviewModelReviewed());
  await atRest(page.getByRole("menu").last());
  await windowShot(page, evidence("after-advise-menu-models.png"));
  await item(`model:high:xai/${HEAVY}`).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  const picked = m.cardReviewModelWith({ button: m.cardReviewAdvice(), model: HEAVY_NAME });
  await expect(card.getByRole("button", { name: picked, exact: true })).toBeVisible();
  await regionShot(shownEntry(page), evidence("after-finding-card-picked.png"));
  await advise(PRESS_WORDS);
  await expect(card).toBeVisible({ timeout: 90_000 });
  const advice = (await board(page)).find((task) => task.title.startsWith("Advice:"));
  expect(advice && (await detail(page, advice.id)).modelLabel).toBe(HEAVY_NAME);
  await expect(adviceBlock(page)).toContainText(HEAVY_NAME);
});

test("A finding card whose advice did not run comes back at once with Advise and the reason", async () => {
  test.setTimeout(240_000);
  await findingCardUp();
  const { page } = launched;
  await advise(REVIEW_ADVICE_BLOCK_WORDS);
  await expect(adviceBlock(page)).toContainText(REVIEW_ADVICE_BLOCKED_REASON, { timeout: 90_000 });
  await expect(adviceBlock(page)).toHaveAttribute("data-state", "warn");
  await expect(
    shownEntry(page).getByRole("button", { name: m.cardReviewAdvice(), exact: true }),
  ).toBeVisible();
  await regionShot(shownEntry(page), evidence("after-finding-card-not-run.png"));
});

test("Advice pressed after the review closed comes back on the card as it was given", async () => {
  test.setTimeout(240_000);
  const { reviewId } = await findingCardUp();
  const { page } = launched;
  await cardReply(page).field.fill(REVIEW_ADVICE_PASS_WORDS);
  await cardReply(page).send.click();
  await expect(shownEntry(page).getByText(REVIEW_ADVICE_PASS_ANSWER)).toBeVisible({
    timeout: 60_000,
  });
  await expect.poll(async () => (await detail(page, reviewId)).status).toBe("done");
  await advise(PRESS_WORDS);
  // The passed review brings the builder's merge card up, so this one may come back behind it.
  await expect(
    shownCard(page, MOCK_REVIEW_ASK_CARD_TITLE)
      .or(page.getByRole("button", { name: "Next card", exact: true }))
      .first(),
  ).toBeVisible({ timeout: 90_000 });
  await showCard(page, MOCK_REVIEW_ASK_CARD_TITLE);
  const block = adviceBlock(page);
  await expect(block).toContainText(m.cardAdviserOption({ model: MOCK_MODEL_ID }));
  await expect(block).toContainText(m.cardAdviserFindingPartly());
  await expect(block).toContainText(REVIEW_ADVICE_WHY);
  await expect(block).toContainText(REVIEW_ADVICE_NEW_OPTION);
  await expect(block).toContainText(m.cardAdviserClosed());
  await regionShot(shownEntry(page), evidence("after-finding-card-closed-review.png"));
});
