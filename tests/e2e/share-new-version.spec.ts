import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { panelConsentTitle } from "../../src/core/plugins/consentWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { SHARE_AGREEMENT_FIELD } from "../../src/shared/listingShare";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { STUB_LOGIN, seedGitHubSignIn } from "./githubStub";
import { contributionGitHome } from "./homeFixtures";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { standInIndex } from "./listedItems";
import { commitTurn, line, openMine, press, row, tab } from "./mineRows";
import { seedPersonalWorkspace } from "./personalFixtures";
import { heroShot, regionShot } from "./pictures";
import { BRING_WORDS, cardTitles, shareItemAgain, VERSION_WORDS } from "./scenarios/shareItem";
import { startShareForge } from "./shareForge";
import { clickInBody, showCard, shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * A panel shared from the app, then shared again after both its copies changed
 * (docs/listing-share.md, "A new version"; the approved plan: a version
 * "starts from GitHub's copy as it is now", what was kept "stays out", a clash
 * is told in words, and its note is shown "on the item's page and on the
 * Update row of people who added it"). With both copies changed, one press
 * brings them together (the same plan: it "adds what changed on GitHub since
 * the last share to your own copy, and keeps your private changes", and one
 * card "can also share it as a version").
 */

const HOME = `${STUB_LOGIN}/tokyo-clock`;
const REPORT = "The clock repaints every ten seconds.";
const README = "Say how to add it";
const BATTERY = "Save battery";
const evidence = (name: string) => test.info().outputPath("evidence", name);

let launched: LaunchedApp | undefined;
let closers: (() => Promise<unknown>)[] = [];

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  for (const close of closers) await close();
  closers = [];
});

test("a new version keeps what GitHub gained, leaves out what was kept, and tells people what it brings", async () => {
  test.setTimeout(540_000);
  const userDataDir = scratchDir("infinitary-shared-copies-");
  const workspace = seedPersonalWorkspace(
    userDataDir,
    "tests/fixtures/personal-skills/tokyo-clock",
    "tokyo-clock",
  );
  seedGitHubSignIn(userDataDir);
  const forge = await startShareForge(scratchDir("infinitary-shared-copies-github-"));
  closers.push(forge.close);
  const { hub } = forge;
  const index = await standInIndex([]);
  closers.push(index.close);
  const homeDir = scratchDir("infinitary-shared-copies-home-");
  contributionGitHome(homeDir, forge.owners);
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [shareItemAgain],
    userDataDir,
    homeDir,
    env: { ...forge.env, ...SHORT_TICK, INFINITARY_LISTINGS_URL: index.url },
  });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 900 });
  const source = join(workspace, "tokyo-clock", "panel.tsx");
  const panel = readFileSync(source, "utf8");
  const KEPT = "// Greets the captain by name.";
  const paced = (text: string, pace: string) => {
    expect(text).toContain("30_000");
    return text.replace("30_000", pace);
  };

  const openCommunityMine = async () => {
    await runFromSearch(app, page, "settings.community");
    await openMine(page);
  };
  /** From the press in Mine to the listing the registry takes, whose version Mine then shows as level. */
  const shareNow = async (
    button: string,
    version: string,
    title: string,
    seen?: (card: ReturnType<typeof cardBody>) => Promise<void>,
    { starts = m.communityMineSharing(), publish = m.listingPublishButton() } = {},
  ) => {
    const sent = hub.pulls.length;
    const agreed = hub.comments.length;
    await pressKey(press(page, button), "Enter");
    await expect(line(page)).toHaveText(starts);
    await page.keyboard.press("Escape");
    // The crewmate starts and runs its commands before its card is on the stage.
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
    await seen?.(cardBody(page, title));
    await clickInBody(
      cardBody(page, title)
        .locator("[data-inf-call-share]")
        .locator(`input[name="${SHARE_AGREEMENT_FIELD}"]`),
    );
    await pressKey(page.getByRole("button", { name: publish, exact: true }), "Enter");
    await expect.poll(() => hub.pulls.length, { timeout: 60_000 }).toBe(sent + 1);
    // The registry takes a listing only once its author agreed.
    await expect.poll(() => hub.comments.length, { timeout: 60_000 }).toBe(agreed + 1);
    const taken = hub.accept(hub.pulls[sent]?.number ?? 0);
    const { commit } = taken.versions.at(-1) ?? {};
    const notes = hub.files(HOME, commit ?? "")["CHANGES.md"];
    if (notes !== undefined) index.put(taken, "CHANGES.md", Buffer.from(notes));
    index.serve([taken]);
    await openCommunityMine();
    await expect(line(page)).toHaveText(m.communityMineShared({ version }), { timeout: 150_000 });
    await expect(row(page).locator('[data-copy="in-step"]')).toBeAttached({ timeout: 30_000 });
    return taken;
  };

  await test.step("a first share leaves the item level with its listing", async () => {
    await openCommunityMine();
    const first = await shareNow(
      m.listingShareNamed({ name: "Tokyo" }),
      "1.0.0",
      cardTitles.ask("Tokyo"),
    );
    expect(first).toMatchObject({ id: "tokyo-clock", author: STUB_LOGIN });
  });

  await test.step("one change is kept, and the next one marks the item again", async () => {
    // e2e-fixture: input -- The person's own panel after a turn changed it, committed as the app commits a turn.
    writeFileSync(source, `${panel}\n${KEPT}\n`);
    commitTurn(workspace, "The clock greets the captain by name.");
    await openMine(page);
    await expect(line(page)).toHaveText(m.communityCopyYours({ version: "1.0.0" }), {
      timeout: 30_000,
    });
    await pressKey(press(page, m.communityCopyKeepNamed({ name: "Tokyo" })), "Enter");
    await expect(line(page)).toHaveText(m.communityMineShared({ version: "1.0.0" }));
    // e2e-fixture: input -- A second change of the person's own, committed as the app commits a turn.
    writeFileSync(source, `${paced(panel, "10_000")}\n${KEPT}\n`);
    commitTurn(workspace, REPORT);
    await openMine(page);
    await expect(line(page)).toHaveText(m.communityCopyYours({ version: "1.0.0" }), {
      timeout: 30_000,
    });
  });

  let reader: LaunchedApp | undefined;
  await test.step("someone else adds the first version", async () => {
    const theirHome = scratchDir("infinitary-new-version-reader-");
    contributionGitHome(theirHome, forge.owners);
    reader = await launchApp({
      withMockProvider: true,
      homeDir: theirHome,
      env: { ...SHORT_TICK, INFINITARY_LISTINGS_URL: index.url },
    });
    closers.push(reader.close);
    await resizeWindow(reader.app, reader.page, { width: 1280, height: 900 });
    await runFromSearch(reader.app, reader.page, "settings.community");
    const add = reader.page.getByRole("button", {
      name: m.communityAddNamed({ name: "Tokyo" }),
      exact: true,
    });
    await expect(add).toBeVisible({ timeout: 30_000 });
    await pressKey(add, "Enter");
    await showCard(reader.page, panelConsentTitle("Tokyo", STUB_LOGIN));
    await pressKey(reader.page.getByRole("button", { name: "Add it", exact: true }), "Enter");
  });

  await test.step("the shared copy changes too, in the same place and in a file of its own", async () => {
    hub.commit(HOME, "main", { "README.md": "# Tokyo\n\nAdd it from Community.\n" }, README);
    const theirs = paced(hub.files(HOME, "main")["panel.tsx"] ?? "", "60_000");
    hub.commit(HOME, "main", { "panel.tsx": theirs }, BATTERY);
    await openMine(page);
    await expect(line(page)).toHaveText(m.communityCopyBoth({ version: "1.0.0" }), {
      timeout: 30_000,
    });
    await regionShot(row(page), evidence("after-mine-both.png"));
  });

  await test.step("one card brings both together, says in words what it makes of each side, and shares it", async () => {
    const title = cardTitles.bring("Tokyo");
    const own = readFileSync(source, "utf8");
    const readme = join(workspace, "tokyo-clock", "README.md");
    const next = await shareNow(
      m.communityBringBothNamed({ name: "Tokyo" }),
      "1.1.0",
      title,
      async (card) => {
        const brought = card.locator("[data-inf-call-bring]");
        for (const words of [
          BRING_WORDS.panel,
          BRING_WORDS.reach,
          VERSION_WORDS.clash,
          m.listingStripGithubBy({ words: README, by: "ana-r" }),
          m.listingStripGithubBy({ words: BATTERY, by: "ana-r" }),
          m.listingBringNote(),
        ])
          await expect(brought).toContainText(words);
        await expect(brought).not.toContainText("60_000");
        await expect(
          shownCard(page, title).getByRole("button", {
            name: m.listingBringOnlyButton(),
            exact: true,
          }),
        ).toBeVisible();
        expect(readFileSync(source, "utf8")).toBe(own);
        expect(existsSync(readme)).toBe(false);
        const strip = card.locator("[data-inf-call-share]");
        for (const words of [
          m.listingStripVersionAfter({ version: "1.1.0", was: "1.0.0" }),
          VERSION_WORDS.note,
          VERSION_WORDS.changed,
          "The clock greets the captain by name.",
        ])
          await expect(strip).toContainText(words);
        await expect(strip).not.toContainText(KEPT);
        await expect(strip).not.toContainText("60_000");
        await expect(strip).not.toContainText(BATTERY);
        await expect(strip.locator("[data-inf-share-pictures]")).toHaveCount(0);
        // Tall enough to show each part of the card at once.
        await resizeWindow(app, page, { width: 1280, height: 1400 });
        await regionShot(shownCard(page, title), evidence("after-bring-and-share-card.png"));
        const leftOut = strip.getByText("The clock greets the captain by name.");
        const toLeftOut = () =>
          leftOut.evaluate((one) => one.scrollIntoView({ block: "center", behavior: "instant" }));
        await toLeftOut();
        await regionShot(shownCard(page, title), evidence("after-bring-and-share-card-end.png"));
        await heroShot(app, page, {
          region: brought,
          anchors: [shownCard(page, title).getByText(title, { exact: true }).first()],
          name: "bring-shared-changes",
          dir: evidence(""),
          ready: () =>
            brought.evaluate((one) => one.scrollIntoView({ block: "center", behavior: "instant" })),
        });
        await resizeWindow(app, page, { width: 1280, height: 900 });
      },
      { starts: m.communityMineBringing(), publish: m.listingBringShareButton() },
    );
    expect(next.id).toBe("tokyo-clock");
    expect(next.versions.map(({ version }) => version)).toEqual(["1.0.0", "1.1.0"]);
    const files = hub.files(HOME, next.versions.at(-1)?.commit ?? "");
    expect(files["panel.tsx"]).toContain("10_000");
    expect(files["panel.tsx"]).not.toContain(KEPT);
    expect(files["README.md"]).toContain("Add it from Community.");
    expect(files["CHANGES.md"]).toContain(VERSION_WORDS.note);
    // Their own keeps its line and what it was never to share, beside what GitHub gained.
    expect(readFileSync(source, "utf8")).toBe(own);
    expect(own).toContain(KEPT);
    expect(readFileSync(readme, "utf8")).toContain("Add it from Community.");
  });

  await test.step("whoever added it reads what the version brings, on its row and its page", async () => {
    if (!reader) throw new Error("nobody added the first version");
    const { app: theirs, page: at } = reader;
    await at.evaluate(() => window.infinitary.listings.get(true));
    await runFromSearch(theirs, at, "settings.community");
    await tab(at, "added").click();
    const added = at.locator('[data-setting="community-added-tokyo-clock"]');
    await expect(added).toContainText(VERSION_WORDS.note, { timeout: 30_000 });
    await regionShot(added, evidence("after-update-row.png"));
    await pressKey(added.getByRole("button", { name: "Tokyo", exact: true }), "Enter");
    const note = at.locator("[data-shared-version-note]");
    await expect(note).toHaveText(VERSION_WORDS.note, { timeout: 30_000 });
    await regionShot(at.locator("[data-shared-about]"), evidence("after-item-page.png"));
  });
});
