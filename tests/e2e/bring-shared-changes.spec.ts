import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { listingPath, listingText } from "../../scripts/registry/rules.mjs";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { REGISTRY } from "../helpers/shareGitHub";
import { cardBody } from "./frames";
import { STUB_LOGIN, STUB_USER_ID, seedGitHubSignIn } from "./githubStub";
import { contributionGitHome } from "./homeFixtures";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { listing, standInIndex } from "./listedItems";
import { commitTurn, line, openMine, row, tab } from "./mineRows";
import { seedPersonalWorkspace } from "./personalFixtures";
import { regionShot } from "./pictures";
import { joinByLink } from "./replacedPage";
import { BRING_WORDS, cardTitles, shareItemAgain } from "./scenarios/shareItem";
import { startShareForge } from "./shareForge";
import { showCard, shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * A runbook someone else changed on GitHub, brought into the person's own from
 * another computer's window (docs/listing-share.md, "Bringing changes in"; the
 * approved plan: "Bring it in then takes one press", "Nothing in your own
 * panel changes before your yes", "Runbooks: everything here works the same
 * way", and the buttons work "from the keyboard ... and in every window").
 * A panel both sides changed, brought together and shared with one click, is
 * share-new-version.spec.ts's.
 */

const ID = "reading-desk";
const ITEM = `runbook-${ID}`;
const NAME = "Reading desk";
const HOME = `${STUB_LOGIN}/${ID}`;
const GUIDE = "Keep the reading list short.\n\n\n\nAsk before a purchase.\n";
const LIMIT = "Name a limit";
const evidence = (name: string) => test.info().outputPath("evidence", name);

let closers: (() => Promise<unknown>)[] = [];

test.afterEach(async () => {
  for (const close of closers.reverse()) await close();
  closers = [];
});

test("another window brings what changed on GitHub into a runbook, and publishes nothing", async () => {
  test.setTimeout(300_000);
  const userDataDir = scratchDir("infinitary-bring-");
  const workspace = seedPersonalWorkspace(
    userDataDir,
    "tests/fixtures/personal-skills/tokyo-clock",
    "tokyo-clock",
  );
  const own = join(workspace, "runbooks", ID);
  const manifest = {
    id: ID,
    name: NAME,
    description: "Keeps a reading list beside your work.",
    author: STUB_LOGIN,
    version: "1.0.0",
    firstmate: "guide.md",
  };
  const files = {
    "runbook.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "guide.md": GUIDE,
    "LICENSE.txt": "MIT License\n\nCopyright octocat\n",
  };
  mkdirSync(own, { recursive: true });
  // e2e-fixture: input -- Author the person's own runbook, which is level with its shared copy.
  for (const [path, text] of Object.entries(files)) writeFileSync(join(own, path), text);
  seedGitHubSignIn(userDataDir);
  const forge = await startShareForge(scratchDir("infinitary-bring-github-"));
  closers.push(forge.close);
  const { hub } = forge;
  const { id: repositoryId } = hub.make(HOME, { id: STUB_USER_ID, login: STUB_LOGIN });
  const commit = hub.commit(HOME, "main", files, "Share Reading desk 1.0.0");
  const listed = listing({
    id: ID,
    kind: "runbook",
    name: NAME,
    author: STUB_LOGIN,
    repository: `https://github.com/${HOME}`,
    repositoryId,
    folder: undefined,
    versions: [{ version: "1.0.0", commit, listedOn: "2026-12-24" }],
  });
  hub.commit(REGISTRY, "registry", { [listingPath(ID)]: listingText(listed) }, "List Reading desk");
  const index = await standInIndex([listed]);
  closers.push(index.close);
  const homeDir = scratchDir("infinitary-bring-home-");
  contributionGitHome(homeDir, forge.owners);
  const home: LaunchedApp = await launchApp({
    withMockProvider: true,
    scenarios: [shareItemAgain],
    userDataDir,
    homeDir,
    env: { ...forge.env, ...SHORT_TICK, INFINITARY_LISTINGS_URL: index.url },
  });
  closers.push(home.close);
  await resizeWindow(home.app, home.page, { width: 1280, height: 900 });
  const invite = await home.page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
  const view = await launchApp({ env: { INFINITARY_DEVICE_NAME: "MacBook Air" } });
  closers.push(view.close);
  await joinByLink(view.page, invite.link);
  await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
    "data-remote-control",
    "in-reach",
    { timeout: 30_000 },
  );
  const { app, page } = view;
  await resizeWindow(app, page, { width: 1280, height: 900 });
  const version = { version: "1.0.0" };
  const mine = join(own, "guide.md");
  const loans = GUIDE.replace("a purchase", "a purchase or a loan");

  await test.step("the item's page says the shared copy is ahead, and brings it in with one press", async () => {
    await runFromSearch(app, page, "settings.community");
    await tab(page, "mine").click();
    await expect(line(page, ITEM)).toHaveText(m.communityMineShared(version), { timeout: 30_000 });
    // e2e-fixture: input -- The person's own runbook after a turn changed it, committed as the app commits a turn.
    writeFileSync(mine, loans);
    commitTurn(workspace, "The desk asks before a loan too.");
    hub.commit(
      HOME,
      "main",
      {
        "guide.md": GUIDE.replace("short", "short, five books at most"),
        "sources.md": "The library first.\n",
      },
      LIMIT,
    );
    await openMine(page);
    await expect(line(page, ITEM)).toHaveText(m.communityCopyBoth(version), { timeout: 30_000 });
    await regionShot(row(page, ITEM), evidence("after-mine-runbook-both.png"));
    await pressKey(row(page, ITEM).getByRole("button", { name: NAME, exact: true }), "Enter");
    const shown = page.locator("[data-own-copy]");
    await expect(shown).toContainText(m.communityCopyBoth(version), { timeout: 30_000 });
    await regionShot(shown, evidence("after-item-page-runbook.png"));
    await pressKey(
      shown.getByRole("button", { name: m.communityBringBothNamed({ name: NAME }), exact: true }),
      "Enter",
    );
    const says = shown.getByText(m.communityMineBringing(), { exact: true });
    await expect(says).toBeFocused({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  const sent = hub.asked;
  await test.step("its card offers both choices, and nothing of the person's has changed yet", async () => {
    const title = cardTitles.bring(NAME);
    await expect
      .poll(
        () =>
          page.evaluate(
            async (asked) =>
              (await window.infinitary.cards.list()).some(
                (card) => card.title === asked && !card.awaiting,
              ),
            title,
          ),
        { timeout: 90_000 },
      )
      .toBe(true);
    await showCard(page, title);
    const brought = cardBody(page, title).locator("[data-inf-call-bring]");
    for (const words of [
      BRING_WORDS.runbook,
      BRING_WORDS.reach,
      m.listingStripGithubBy({ words: LIMIT, by: "ana-r" }),
      "guide.md",
      "sources.md",
    ])
      await expect(brought).toContainText(words);
    const press = (name: string) =>
      shownCard(page, title).getByRole("button", { name, exact: true });
    await expect(press(m.listingBringShareButton())).toBeVisible();
    await resizeWindow(app, page, { width: 1280, height: 1400 });
    await regionShot(shownCard(page, title), evidence("after-bring-card-runbook.png"));
    await resizeWindow(app, page, { width: 1280, height: 900 });
    expect(readFileSync(mine, "utf8")).toBe(loans);
    expect(existsSync(join(own, "sources.md"))).toBe(false);
    await pressKey(press(m.listingBringOnlyButton()), "Enter");
  });

  await test.step("the runbook holds both sides, nothing was published, and Mine says so by itself", async () => {
    // The click writes one file after another, so the first is there before the last.
    const holds = (path: string) => existsSync(path) && readFileSync(path, "utf8");
    await expect
      .poll(() => [holds(mine), holds(join(own, "sources.md"))], { timeout: 30_000 })
      .toEqual([loans.replace("short", "short, five books at most"), "The library first.\n"]);
    await runFromSearch(app, page, "settings.community");
    await openMine(page);
    // What is still only the person's own is their loan.
    await expect(line(page, ITEM)).toHaveText(m.communityCopyYours(version), { timeout: 90_000 });
    await regionShot(row(page, ITEM), evidence("after-mine-runbook-yours.png"));
    expect(hub.asked).toBe(sent);
    expect(hub.pulls).toHaveLength(0);
  });
});
