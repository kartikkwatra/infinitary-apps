import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { REGISTRY } from "../helpers/shareGitHub";
import { cardBody } from "./frames";
import { STUB_LOGIN, STUB_USER_ID, seedGitHubSignIn } from "./githubStub";
import { contributionHome } from "./homeFixtures";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { listing, standInIndex } from "./listedItems";
import { openMine } from "./mineRows";
import { seedPersonalWorkspace } from "./personalFixtures";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { joinByLink } from "./replacedPage";
import {
  CHANGED_FILES,
  changeSharedItems,
  DATE_CHANGE,
  SECONDS_CHANGE,
} from "./scenarios/changeSharedItems";
import { cardTitles, shareItem } from "./scenarios/shareItem";
import { startShareForge } from "./shareForge";
import { crewCardReady, noteDone, showCard, shownCard, shownEntry } from "./stack";
import { focusOn, pressKey, pressWindowKey, runFromSearch } from "./windowKeys";

/**
 * Share new version on the card that shows a finished change
 * (docs/listing-share.md, "Offered when a change is finished"; the chosen
 * answer: "The card that shows your finished change also has Share new
 * version. It adds a button to a card you already get", and the ask: it
 * "starts the present share task; the card's Got it works as before, and no
 * card is added", "nothing is public before the share card's yes", "an item
 * that is not shared shows no offer", "from the keyboard, in every language,
 * and on every window"). GitHub is a stand-in with real git repositories on
 * disk; the models are scripted.
 */

const CLOCK = "tests/fixtures/personal-skills/tokyo-clock";

let launched: LaunchedApp | undefined;
let closers: (() => Promise<unknown>)[] = [];

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  for (const close of closers) await close();
  closers = [];
});

const offers = (page: Page) => shownEntry(page).locator("[data-card-new-version]");
const offer = (page: Page, item: string) =>
  shownEntry(page).locator(`[data-card-new-version="${item}"]`);
const share = (page: Page, item: string) => offer(page, item).getByRole("button");
const PANEL = "panel:tokyo-clock";
const RUNBOOK = "runbook:reading-desk";

const setLanguage = async (page: Page, language: "en" | "ar" | "ru") => {
  await page.evaluate(
    async (chosen) =>
      window.infinitary.settings.setAppearance({
        ...(await window.infinitary.settings.getAppearance()),
        language: chosen,
      }),
    language,
  );
  await expect(page.locator("html")).toHaveAttribute("lang", language);
};

test("the note of a finished change offers a new version of each shared item it changed", async () => {
  test.setTimeout(420_000);
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR ?? test.info().outputPath("evidence");
  const userDataDir = scratchDir("infinitary-offer-version-");
  const workspace = seedPersonalWorkspace(userDataDir, CLOCK, "tokyo-clock");
  // e2e-fixture: input -- A second clock of the person's own that they never shared.
  cpSync(CLOCK, join(workspace, "osaka-clock"), { recursive: true });
  writeFileSync(
    join(workspace, "osaka-clock", "manifest.json"),
    JSON.stringify({
      ...JSON.parse(readFileSync(join(CLOCK, "manifest.json"), "utf8")),
      title: "Osaka",
    }),
  );
  const runbook = join(workspace, "runbooks", "reading-desk");
  mkdirSync(runbook, { recursive: true });
  // e2e-fixture: input -- The person's own runbook: its panel folder and manifest.
  cpSync("tests/fixtures/panel-cards/reading-list", join(runbook, "reading"), { recursive: true });
  const runbookManifest = JSON.stringify({
    id: "reading-desk",
    name: "Reading desk",
    description: "Keeps a reading list beside your work.",
    author: "You",
    version: "1.0.0",
    panels: ["reading"],
  });
  writeFileSync(join(runbook, "runbook.json"), runbookManifest);
  seedGitHubSignIn(userDataDir);
  const forge = await startShareForge(scratchDir("infinitary-offer-version-github-"));
  closers.push(forge.close);
  const { hub } = forge;
  const own = (path: string) => readFileSync(join(workspace, path), "utf8");
  const picture = (theme: string) =>
    readFileSync(`tests/fixtures/panel-pictures/preview-${theme}.png`);
  /** What the item's own repository holds since its first share, and the listing of it. */
  const shared = (
    kind: "panel" | "runbook",
    id: string,
    name: string,
    files: Record<string, string | Buffer>,
  ) => {
    const home = `${STUB_LOGIN}/${id}`;
    const { id: repositoryId } = hub.make(home, { id: STUB_USER_ID, login: STUB_LOGIN });
    const commit = hub.commit(home, "main", files, `Share ${name} 1.0.0`);
    const listed = listing({
      id,
      kind,
      name,
      author: STUB_LOGIN,
      repository: `https://github.com/${home}`,
      repositoryId,
      folder: undefined,
      versions: [{ version: "1.0.0", commit, listedOn: "2026-12-24" }],
    });
    // The share command reads the last version from the registry's own branch, not the public list.
    hub.commit(REGISTRY, "registry", { [`listings/${id}.json`]: JSON.stringify(listed) });
    return listed;
  };
  const LICENSE = "MIT License\n\nCopyright (c) 2026 octo\n";
  const index = await standInIndex([
    shared("panel", "tokyo-clock", "Tokyo", {
      "panel.tsx": own("tokyo-clock/panel.tsx"),
      "manifest.json": JSON.stringify({
        ...JSON.parse(own("tokyo-clock/manifest.json")),
        name: STUB_LOGIN,
        version: "1.0.0",
      }),
      LICENSE,
      "preview-dark.png": picture("dark"),
      "preview-light.png": picture("light"),
    }),
    shared("runbook", "reading-desk", "Reading desk", {
      "runbook.json": runbookManifest,
      "reading/panel.tsx": own("runbooks/reading-desk/reading/panel.tsx"),
      "LICENSE.txt": LICENSE,
    }),
  ]);
  closers.push(index.close);
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [changeSharedItems, shareItem],
    userDataDir,
    env: { ...forge.env, ...SHORT_TICK, INFINITARY_LISTINGS_URL: index.url },
    prepareHome: contributionHome(forge.owners),
  });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 900 });
  const openShares = () =>
    page.evaluate(async () =>
      (await window.infinitary.listings.copies()).items.flatMap(({ id, open }) =>
        open ? [`${id}: ${open}`] : [],
      ),
    );

  await test.step("both shared items start level with GitHub", async () => {
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.infinitary.listings.copies()).items
              .filter(({ copy }) => copy?.stands === "in-step")
              .map(({ id }) => id)
              .sort(),
          ),
        { timeout: 60_000 },
      )
      .toEqual(["reading-desk", "tokyo-clock"]);
  });

  const noteOf = async ({ asked, note, settled, added }: typeof DATE_CHANGE) => {
    await promptInput(page).fill(asked);
    await promptInput(page).press("Enter");
    await crewCardReady(page, note);
    await showCard(page, note);
    // The first mate's closing line joins the note once the task settles, which draws its body again.
    await expect(cardBody(page, note).getByText(settled)).toBeVisible({ timeout: 30_000 });
    for (const path of Object.keys(CHANGED_FILES)) expect(own(path)).toContain(added);
  };

  await test.step("a change kept to oneself is offered no more, and Got it starts no share", async () => {
    await noteOf(DATE_CHANGE);
    await expect(offers(page)).toHaveCount(2, { timeout: 60_000 });
    await runFromSearch(app, page, "settings.community");
    await openMine(page);
    await pressKey(
      page.getByRole("button", {
        name: m.communityCopyKeepNamed({ name: "Reading desk" }),
        exact: true,
      }),
      "Enter",
    );
    await page.keyboard.press("Escape");
    await showCard(page, DATE_CHANGE.note);
    await expect(offer(page, RUNBOOK)).toHaveCount(0, { timeout: 30_000 });
    await expect(share(page, PANEL)).toBeEnabled();
    // The note's own key, which presses the card's first choice, beside an offer still open.
    await pressWindowKey(app, "1", ["meta"]);
    await expect(shownCard(page, DATE_CHANGE.note)).toHaveCount(0);
    expect(await openShares()).toEqual([]);
  });

  await test.step("the note that shows the change offers each shared item, and never the unshared one", async () => {
    await noteOf(SECONDS_CHANGE);
    await expect(offers(page)).toHaveCount(2, { timeout: 60_000 });
    for (const [item, name] of [
      [PANEL, "Tokyo"],
      [RUNBOOK, "Reading desk"],
    ] as const) {
      await expect(offer(page, item)).toContainText(
        m.cardNewVersionChanged({ name, version: "1.0.0" }),
      );
      await expect(share(page, item)).toHaveAccessibleName(
        m.communityShareNewVersionNamed({ name }),
      );
    }
    // The note keeps its one leaving button, and the offer added no card.
    await expect(noteDone(page)).toBeEnabled();
    expect(await page.evaluate(async () => (await window.infinitary.cards.list()).length)).toBe(1);
    await regionShot(shownCard(page, SECONDS_CHANGE.note), join(evidence, "after-note-offers.png"));
    await heroShot(app, page, {
      region: shownCard(page, SECONDS_CHANGE.note),
      anchors: [share(page, PANEL), noteDone(page)],
      name: "offer-new-version",
      dir: evidence,
    });
  });

  await test.step("in a narrow window, right to left and in long words, nothing is cut off", async () => {
    await resizeWindow(app, page, { width: 960, height: 760 });
    for (const language of ["ar", "ru"] as const) {
      await setLanguage(page, language);
      const card = shownEntry(page);
      await expect(offers(page)).toHaveCount(2);
      const cut = await offers(page).evaluateAll((rows) =>
        rows.flatMap((row) =>
          [row, ...row.querySelectorAll("*")]
            .filter((part) => part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0)
            .map((part) => part.textContent),
        ),
      );
      expect(cut).toEqual([]);
      await expect(offer(page, PANEL)).not.toContainText(
        m.cardNewVersionChanged({ name: "Tokyo", version: "1.0.0" }),
      );
      await regionShot(card, join(evidence, `after-note-offers-${language}.png`));
    }
    await setLanguage(page, "en");
    await resizeWindow(app, page, { width: 1280, height: 900 });
  });

  await test.step("two windows' presses start one share task for each item", async () => {
    const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
    const view = await launchApp({ env: { INFINITARY_DEVICE_NAME: "MacBook Air" } });
    closers.push(view.close);
    await joinByLink(view.page, invite.link);
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
      { timeout: 30_000 },
    );
    await resizeWindow(view.app, view.page, { width: 1280, height: 900 });
    await showCard(view.page, SECONDS_CHANGE.note);
    await expect(offers(view.page)).toHaveCount(2, { timeout: 30_000 });
    await regionShot(
      shownCard(view.page, SECONDS_CHANGE.note),
      join(evidence, "after-note-offers-other-window.png"),
    );
    // The search presses the first offer still open, the runbook's own button the other.
    await runFromSearch(view.app, view.page, "cards.share-version");
    // Both windows hold their own button before either key goes down: a press that lands takes the button away.
    const windows = [page, view.page];
    for (const at of windows) await focusOn(share(at, RUNBOOK));
    await Promise.all(windows.map((at) => at.keyboard.press("Enter")));
    for (const at of windows)
      for (const [item, name] of [
        [PANEL, "Tokyo"],
        [RUNBOOK, "Reading desk"],
      ] as const) {
        await expect(offer(at, item)).toHaveAttribute("data-new-version-state", "preparing", {
          timeout: 30_000,
        });
        await expect(offer(at, item)).toHaveText(m.cardNewVersionSharing({ name }));
        await expect(share(at, item)).toHaveCount(0);
      }
    expect((await openShares()).sort()).toEqual(["reading-desk: share", "tokyo-clock: share"]);
    await expect(noteDone(page)).toBeEnabled();
    await regionShot(
      shownCard(page, SECONDS_CHANGE.note),
      join(evidence, "after-note-sharing.png"),
    );
  });

  await test.step("the share's own card asks, and nothing is on GitHub before its yes", async () => {
    await crewCardReady(page, cardTitles.next("Tokyo", "1.1.0"));
    expect(hub.pulls).toHaveLength(0);
    expect(hub.landed).toEqual([]);
  });

  await test.step("Got it closes the note as it always did, and leaves the shares running", async () => {
    await showCard(page, SECONDS_CHANGE.note);
    await pressWindowKey(app, "1", ["meta"]);
    await expect(shownCard(page, SECONDS_CHANGE.note)).toHaveCount(0);
    expect((await openShares()).sort()).toEqual(["reading-desk: share", "tokyo-clock: share"]);
    expect(hub.pulls).toHaveLength(0);
  });
});
