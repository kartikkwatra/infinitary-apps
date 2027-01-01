import {
  appendFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { previewRefusal } from "../../scripts/registry/inside.mjs";
import { pngSize } from "../../scripts/registry/pictures.mjs";
import { STAND_IN_COUNT } from "../../src/core/integrations/providers/standIn";
import { PersonalStore } from "../../src/core/personal/personalStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  INTEGRATION_APPROVAL_WORDS,
  integrationApprovalTitle,
} from "../../src/shared/integrations";
import {
  SHARE_AGREEMENT_FIELD,
  SHARE_AGREEMENT_SENTENCE,
  type ShareItem,
} from "../../src/shared/listingShare";
import type { Listing } from "../../src/shared/listings";
import { PANEL_PREVIEW_THEMES, panelPreviewFile } from "../../src/shared/panelPreviewFiles";
import { shareWords } from "../../src/shared/vocabulary";
import { scratchDir } from "../helpers/scratchDirs";

import { REGISTRY } from "../helpers/shareGitHub";
import { cardBody, panelBody } from "./frames";
import { STUB_LOGIN, seedGitHubSignIn } from "./githubStub";
import { contributionHome } from "./homeFixtures";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { listing as listed, standInIndex } from "./listedItems";
import { rowMenu } from "./panelRowMenu";
import { panelStatusMark } from "./panelStatus";
import { seedPersonalWorkspace } from "./personalFixtures";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { joinByLink } from "./replacedPage";
import { cardTitles, SHARE_ASKED, shareItem } from "./scenarios/shareItem";
import { startShareForge } from "./shareForge";
import { clickInBody, showCard, shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * Sharing a panel or runbook from the app, the way a person meets it
 * (docs/listing-share.md; the approved registry plan, part share-from-app:
 * "sharing a panel and a runbook produces the repository, the listing pull
 * request and the live notice; a panel with a server.ts is refused with the
 * plain reason; and a tree holding a planted secret is stopped before the
 * share card"; and of the plan for a picture of every shared panel, "sharing
 * a panel with private data shows none of it in the pictures"). Share on a Settings row starts the task; its card shows every
 * file and the listing; nothing reaches GitHub before the click. GitHub is a
 * stand-in with real git repositories on disk; the models are scripted.
 * Settings, Community's Mine starts the same share, and takes one back
 * (the approved plan for its tabs).
 */

const CLOCK = "tests/fixtures/personal-skills/tokyo-clock";
/** The person's own tasks, stored note and integration's answer, each of which the open-work fixture panel draws in red. */
const OWN_TASKS = ["Private: call the clinic", "Private: the offer"] as const;
const OWN_NOTE = "Private: the door code";
const OWN_COUNT = "The stand-in holds 2 items.";
/** Made up, in the shape of a GitHub token. */
const PLANTED = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;
const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;

type Forge = Awaited<ReturnType<typeof startShareForge>>;
let launched: LaunchedApp | undefined;
let forge: Forge | undefined;

test.afterEach(async () => {
  await launched?.close();
  await forge?.close();
  launched = undefined;
  forge = undefined;
});

/** The person's own clock panel and reading runbook, with a sign-in unless the journey is about having none. */
async function open(
  options: {
    signedIn?: boolean;
    clock?: Record<string, string>;
    listings?: string;
    seed?: (userDataDir: string) => void;
    env?: Record<string, string>;
  } = {},
) {
  const userDataDir = scratchDir("infinitary-share-app-");
  const workspace = seedPersonalWorkspace(userDataDir, CLOCK, "tokyo-clock");
  // e2e-fixture: input -- Author the file of the person's own panel this journey is about.
  for (const [path, text] of Object.entries(options.clock ?? {}))
    appendFileSync(join(workspace, "tokyo-clock", path), text);
  const runbook = join(workspace, "runbooks", "reading-desk");
  mkdirSync(runbook, { recursive: true });
  // e2e-fixture: input -- Author the person's own runbook: its panel folder, manifest and guide.
  cpSync("tests/fixtures/panel-cards/reading-list", join(runbook, "reading"), { recursive: true });
  writeFileSync(
    join(runbook, "runbook.json"),
    JSON.stringify({
      id: "reading-desk",
      name: "Reading desk",
      description: "Keeps a reading list beside your work.",
      author: "You",
      version: "1.0.0",
      panels: ["reading"],
    }),
  );
  options.seed?.(userDataDir);
  if (options.signedIn !== false) seedGitHubSignIn(userDataDir);
  const started = await startShareForge(scratchDir("infinitary-share-github-"));
  forge = started;
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [shareItem],
    userDataDir,
    // The crewmate looks at its listing again after a minute, which the app's own minute tick may bring a minute late.
    env: {
      ...started.env,
      ...SHORT_TICK,
      ...(options.listings ? { INFINITARY_LISTINGS_URL: options.listings } : {}),
      ...options.env,
    },
    prepareHome: contributionHome(started.owners),
  });
  await resizeWindow(launched.app, launched.page, { width: 1280, height: 900 });
  return { page: launched.page, hub: started.hub, userDataDir };
}

async function openTab(page: Page, name: "Panels" | "Runbooks") {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name, exact: true }).click();
}

const shareButton = (page: Page, { kind, id }: ShareItem) =>
  page.locator(`[data-share="${kind}:${id}"]`);

/** The clock's row in Settings, Panels; S shares it, and Enter anywhere in the row is the row's own key. */
const panelRow = (page: Page) => page.locator('[data-panels-row="tokyo-clock"]');
const panelSaid = (page: Page) =>
  page.locator('[data-panels-share="tokyo-clock"] [data-share-said]');

/** Which of the open-work fixture's two swatches a picture of it holds, and how far in the made-up ones start. */
async function swatches(page: Page, png: Buffer) {
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
    pen.drawImage(image, 0, 0);
    const { data: pixels } = pen.getImageData(0, 0, canvas.width, canvas.height);
    const left = (red: number, green: number, blue: number) => {
      let first: number | null = null;
      for (let at = 0; at < pixels.length; at += 4)
        if (pixels[at] === red && pixels[at + 1] === green && pixels[at + 2] === blue)
          first = Math.min(first ?? canvas.width, (at / 4) % canvas.width);
      return first;
    };
    return { madeUpFrom: left(0, 255, 0), ownFrom: left(255, 0, 0) };
  }, png.toString("base64"));
}

/** The two pictures a panel's card shows in the open, drawn, each by the file of its theme. */
async function picturesOn(strip: Locator) {
  const drawn = strip.locator("[data-inf-share-pictures] img");
  return Promise.all(
    (await drawn.all()).map(async (one, at) => {
      await expect
        .poll(() => one.evaluate((img) => (img as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      const size = await one.evaluate((img) => {
        const { naturalWidth: width, naturalHeight: height } = img as HTMLImageElement;
        return { width, height };
      });
      return { path: panelPreviewFile(at === 0 ? "dark" : "light"), ...size };
    }),
  );
}

/** From the click on the card to the live notice, and what GitHub holds at the end. */
async function publish(
  page: Page,
  hub: Forge["hub"],
  name: string,
  id: string,
  hero?: string,
): Promise<Listing> {
  const title = cardTitles.ask(name);
  const card = shownCard(page, title);
  await expect(card).toBeVisible({ timeout: 60_000 });
  const strip = cardBody(page, title).locator("[data-inf-call-share]");
  await expect(strip).toContainText(`${STUB_LOGIN}/${id}`);
  const files = strip.locator("[data-inf-share-file]");
  const shown = Object.fromEntries(
    await files.evaluateAll((all) =>
      all.map((one) => [one.getAttribute("data-inf-share-file") ?? "", one.textContent ?? ""]),
    ),
  );
  const pictures = await picturesOn(strip);
  if (evidence) await regionShot(card, join(evidence, `share-card-${id}.png`));

  const button = page.getByRole("button", { name: shareWords({ change: "list" }), exact: true });
  if (evidence && hero && launched)
    await heroShot(launched.app, page, { region: card, anchors: [button], name: hero });
  expect(hub.asked).toBe(0);
  await clickInBody(strip.locator(`input[name="${SHARE_AGREEMENT_FIELD}"]`));
  await pressKey(button, "Enter");

  await expect.poll(() => hub.comments.length, { timeout: 60_000 }).toBe(1);
  expect(hub.comments[0]).toMatchObject({
    user: { login: STUB_LOGIN },
    body: SHARE_AGREEMENT_SENTENCE,
  });
  expect(hub.pulls).toHaveLength(1);
  const pull = hub.pulls[0];
  if (!pull) throw new Error("no pull request");
  const listing = hub.accept(pull.number);
  const { commit } = listing.versions.at(-1) as Listing["versions"][number];
  const {
    "preview-dark.png": dark,
    "preview-light.png": light,
    ...text
  } = hub.files(`${STUB_LOGIN}/${id}`, commit);
  expect(text).toEqual(shown);
  expect([dark, light].filter(Boolean)).toHaveLength(pictures.length);
  for (const { path, width, height } of pictures)
    expect(pngSize(hub.file(`${STUB_LOGIN}/${id}`, commit, path))).toEqual({ width, height });
  await expect(shownCard(page, cardTitles.live(name))).toBeVisible({ timeout: 90_000 });
  if (evidence)
    writeFileSync(
      join(evidence, `share-github-${id}.txt`),
      `${hub.landed.join("\n")}\n\n${pull.title}\n${pull.body}\n\n${JSON.stringify(listing, null, 2)}\n`,
    );
  return listing;
}

test("Share on a panel's row publishes it on the click and says when it is live", async () => {
  test.setTimeout(240_000);
  const { page, hub } = await open();
  await openTab(page, "Panels");
  const row = panelRow(page);
  await expect(row).toBeVisible({ timeout: 30_000 });
  // The app's own panels are not the person's to share.
  const activity = rowMenu(page.locator('[data-panels-row="activity"]'), m.panelTitleActivity());
  await activity.button.click();
  await expect(activity.item("projects")).toBeVisible();
  await expect(activity.item("share")).toHaveCount(0);
  await expect(activity.item("remove")).toHaveCount(0);
  await page.keyboard.press("Escape");
  if (evidence) await regionShot(row, join(evidence, "share-panel-row.png"));
  await pressKey(row, "s");
  await expect(panelSaid(page)).toHaveText(m.listingShareStarted());
  // Asked again, from the menu and by its keys, the share already going says so.
  const tokyo = rowMenu(row, "Tokyo");
  await tokyo.button.click();
  if (evidence) await regionShot(tokyo.menu, join(evidence, "share-panel-menu.png"));
  // An arrow before the menu has focus only enters it (tests/browser/panel-row-menu.test.tsx).
  await expect(tokyo.item("projects")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(tokyo.item("share")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panelSaid(page)).toHaveText(m.listingShareAlready());
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute("data-panels-state", "shown");
  if (evidence)
    await regionShot(
      page.locator('[data-panels-rail="right"]'),
      join(evidence, "share-panel-row-started.png"),
    );
  await page.keyboard.press("Escape");
  const listing = await publish(page, hub, "Tokyo", "tokyo-clock", "share-from-app");
  expect(listing).toMatchObject({ kind: "panel", author: STUB_LOGIN, license: "MIT" });
  const { commit = "" } = listing.versions.at(-1) ?? {};
  for (const theme of PANEL_PREVIEW_THEMES)
    expect(
      previewRefusal(hub.file(`${STUB_LOGIN}/tokyo-clock`, commit, panelPreviewFile(theme))),
    ).toBeNull();
  expect(hub.landed).toEqual([
    "POST /user/repos",
    `POST /repos/${REGISTRY}/forks`,
    `POST /repos/${REGISTRY}/pulls`,
    `POST /repos/${REGISTRY}/issues/100/comments`,
  ]);
});

test("a panel full of the person's own work is shared with pictures that show none of it", async () => {
  test.setTimeout(180_000);
  const standIn = scratchDir("infinitary-share-stand-in-");
  writeFileSync(
    join(standIn, "items.jsonl"),
    `${JSON.stringify({ id: "a", summary: "First" })}\n${JSON.stringify({ id: "b", summary: "Second" })}\n`,
  );
  const { page, hub, userDataDir } = await open({
    env: { INFINITARY_STAND_IN_INTEGRATION: standIn },
    seed: (dir) => {
      seedPersonalWorkspace(dir, "tests/fixtures/panel-cards/open-work", "open-work");
      const db = openDatabase(dir);
      try {
        const tasks = new TaskService({ db, strict: true });
        for (const [at, title] of OWN_TASKS.entries())
          seedTask(tasks, { id: `own-${at}`, title, status: "queued", startPolicy: "on-request" });
        new PersonalStore(db).set("open-work", "note", OWN_NOTE);
      } finally {
        db.close();
      }
    },
  });
  // The panel calls its integration as it opens, so the first call asks, and its card would stand before the share's.
  const place = await page.evaluate(
    async () =>
      (await window.infinitary.integrations.list()).integrations.find(({ id }) => id === "stand-in")
        ?.name ?? "",
  );
  const ask = integrationApprovalTitle(STAND_IN_COUNT.label, place);
  const waiting = panelStatusMark(page, "open-work");
  await expect(waiting).toBeVisible();
  await showCard(page, ask);
  await pressKey(
    shownCard(page, ask).getByRole("button", {
      name: INTEGRATION_APPROVAL_WORDS.always,
      exact: true,
    }),
    "Enter",
  );
  await expect(waiting).toHaveCount(0);
  await page.reload();
  // The panel as it runs holds the person's own tasks, note and count, so a picture of it would be red.
  const live = panelBody(page, "open-work").locator("body");
  for (const own of [...OWN_TASKS, OWN_NOTE, OWN_COUNT]) await expect(live).toContainText(own);
  await openTab(page, "Panels");
  await pressKey(page.locator('[data-panels-row="open-work"]'), "s");
  await page.keyboard.press("Escape");
  const title = cardTitles.ask("Open work");
  const card = shownCard(page, title);
  await expect(card).toBeVisible({ timeout: 90_000 });
  const strip = cardBody(page, title).locator("[data-inf-call-share]");
  await expect(strip.locator("[data-inf-share-pictures] img")).toHaveCount(
    PANEL_PREVIEW_THEMES.length,
  );
  await picturesOn(strip);
  if (evidence) await regionShot(card, join(evidence, "share-card-open-work.png"));

  // Every copy the app keeps of either picture, the ones that would go out among them.
  const kept = readdirSync(userDataDir, { recursive: true, encoding: "utf8" });
  // The panel's own 16 px inside its frame, at two pixels each: it stands in the picture as on the rail.
  for (const theme of PANEL_PREVIEW_THEMES) {
    const copies = kept.filter((path) => path.endsWith(`open-work/${panelPreviewFile(theme)}`));
    expect(copies.length).toBeGreaterThan(1);
    for (const copy of copies)
      expect(await swatches(page, readFileSync(join(userDataDir, copy)))).toEqual({
        madeUpFrom: 32,
        ownFrom: null,
      });
  }
  expect(hub.asked).toBe(0);
});

test("Share on a runbook's row publishes it on the click and says when it is live", async () => {
  test.setTimeout(240_000);
  const { page, hub } = await open();
  await openTab(page, "Runbooks");
  const share = shareButton(page, { kind: "runbook", id: "reading-desk" });
  await expect(share).toBeVisible({ timeout: 30_000 });
  // A built-in runbook is not the person's to share.
  await expect(shareButton(page, { kind: "runbook", id: "sequences" })).toHaveCount(0);
  const yours = page.locator('[data-runbooks-group="yours"]');
  if (evidence) await regionShot(yours, join(evidence, "share-runbook-row.png"));
  await pressKey(share, "Enter");
  await expect(yours.locator("[data-share-said]")).toHaveText(m.listingShareStarted());
  await page.keyboard.press("Escape");
  const listing = await publish(page, hub, "Reading desk", "reading-desk");
  expect(listing).toMatchObject({ kind: "runbook", author: STUB_LOGIN });
});

test("a window controlling another computer shares a panel kept there", async () => {
  test.setTimeout(240_000);
  const { page: home, hub } = await open();
  const invite = await home.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
  const view = await launchApp({ env: { INFINITARY_DEVICE_NAME: "MacBook Air" } });
  try {
    const { page } = view;
    await joinByLink(page, invite.link);
    await expect(page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
      { timeout: 30_000 },
    );
    await resizeWindow(view.app, page, { width: 1280, height: 900 });
    await openTab(page, "Panels");
    await expect(panelRow(page)).toBeVisible({ timeout: 30_000 });
    await pressKey(panelRow(page), "s");
    await expect(panelSaid(page)).toHaveText(m.listingShareStarted());
    if (evidence) await regionShot(panelRow(page), join(evidence, "share-from-a-view.png"));
    await page.keyboard.press("Escape");
    const listing = await publish(page, hub, "Tokyo", "tokyo-clock");
    expect(listing).toMatchObject({ kind: "panel", author: STUB_LOGIN });
  } finally {
    await view.close();
  }
});

test("Community's Mine shows how each item stands, shares one and takes a shared one back", async () => {
  test.setTimeout(300_000);
  const clock = listed({
    id: "tokyo-clock",
    kind: "panel",
    name: "Tokyo",
    author: STUB_LOGIN,
    repository: `https://github.com/${STUB_LOGIN}/tokyo-clock`,
    folder: undefined,
    versions: [{ version: "1.0.0", commit: "a".repeat(40), listedOn: "2026-12-24" }],
  });
  // Another person's listing under the id of the person's own runbook is not theirs.
  const elses = listed({
    id: "reading-desk",
    kind: "runbook",
    name: "Reading desk",
    author: "ana-r",
    versions: [{ version: "2.0.0", commit: "b".repeat(40), listedOn: "2026-12-24" }],
  });
  const index = await standInIndex([clock, elses]);
  try {
    const { page, hub } = await open({ listings: index.url });
    const { app } = launched as LaunchedApp;
    const tab = (id: string) => page.locator(`[data-community-tab="${id}"]`);
    const mine = (id: string) => page.locator(`[data-setting="community-mine-${id}"]`);
    const stands = (id: string) => mine(id).locator("[data-mine-stands]");
    const press = (id: string, name: string) => mine(id).getByRole("button", { name, exact: true });
    hub.commit(REGISTRY, "registry", {
      "listings/tokyo-clock.json": `${JSON.stringify(clock, null, 2)}\n`,
    });

    await test.step("Find marks the person's own item, and offers another person's", async () => {
      await runFromSearch(app, page, "settings.community");
      const own = page.locator('[data-shared-item="tokyo-clock"]');
      await expect(own).toContainText(m.communityMine());
      await expect(own.getByRole("button")).toHaveCount(1);
      await expect(page.locator('[data-shared-item="reading-desk"]')).not.toContainText(
        m.communityMine(),
      );
    });

    await test.step("Mine shows each item's state and what it can do", async () => {
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect(tab("mine")).toBeFocused();
      await expect(stands("panel-tokyo-clock")).toHaveText(
        m.communityMineShared({ version: "1.0.0" }),
      );
      await expect(
        press("panel-tokyo-clock", m.communityShareNewVersionNamed({ name: "Tokyo" })),
      ).toBeVisible();
      await expect(stands("runbook-reading-desk")).toHaveText(m.communityMineNotShared());
      if (evidence)
        await regionShot(
          page.locator('[data-community-panel="mine"]'),
          join(evidence, "community-mine.png"),
        );
    });

    await test.step("Share there starts the share, and says it is being shared", async () => {
      await pressKey(
        press("runbook-reading-desk", m.listingShareNamed({ name: "Reading desk" })),
        "Enter",
      );
      await expect(stands("runbook-reading-desk")).toHaveText(m.communityMineSharing());
      await expect(stands("runbook-reading-desk")).toBeFocused();
      await expect(mine("runbook-reading-desk").getByRole("button")).toHaveCount(0);
    });

    await test.step("Take back asks on a card, and nothing changes before its click", async () => {
      await pressKey(
        press("panel-tokyo-clock", m.communityTakeBackNamed({ name: "Tokyo" })),
        "Enter",
      );
      await expect(stands("panel-tokyo-clock")).toHaveText(m.communityMineTakingBack());
      await page.keyboard.press("Escape");
      const title = cardTitles.takeBack("Tokyo");
      // INF-21072: its crewmate starts and runs three commands before the window may draw the card,
      // the last its close-out (docs/card-threads.md, "When a card reaches the stage"), so that work
      // has its own wait here, and showCard's shorter one holds the window to drawing it.
      await expect
        .poll(
          () =>
            page.evaluate(
              async (title) =>
                (await window.infinitary.cards.list()).some(
                  (card) => card.title === title && !card.awaiting,
                ),
              title,
            ),
          { timeout: 60_000 },
        )
        .toBe(true);
      await showCard(page, title);
      expect(hub.asked).toBe(0);
      if (evidence)
        await regionShot(shownCard(page, title), join(evidence, "community-take-back-card.png"));
      const strip = cardBody(page, title).locator("[data-inf-call-share]");
      await clickInBody(strip.locator(`input[name="${SHARE_AGREEMENT_FIELD}"]`));
      await pressKey(
        page.getByRole("button", { name: shareWords({ change: "withdraw" }), exact: true }),
        "Enter",
      );
      await expect.poll(() => hub.pulls.length, { timeout: 60_000 }).toBe(1);
      const after = hub.accept(hub.pulls[0]?.number ?? 0);
      expect(after).toEqual({ ...clock, withdrawn: { reason: "author" } });
      index.serve([after, elses]);
    });

    await test.step("Mine says it is taken back once that is done, on the tab last used", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: m.panelSettingsCommunity(), exact: true }).click();
      await expect(tab("mine")).toHaveAttribute("aria-selected", "true");
      await expect(stands("panel-tokyo-clock")).toHaveText(m.communityMineTakenBack(), {
        timeout: 120_000,
      });
      await expect(
        press("panel-tokyo-clock", m.communityTakeBackNamed({ name: "Tokyo" })),
      ).toHaveCount(0);
      await tab("find").click();
      await expect(page.locator('[data-shared-item="tokyo-clock"]')).toHaveCount(0);
    });
  } finally {
    await index.close();
  }
});

test("asking the first mate in words starts the same share, up to its card", async () => {
  test.setTimeout(120_000);
  const { page, hub } = await open();
  const input = promptInput(page);
  await expect(input).toBeVisible();
  await input.fill(SHARE_ASKED);
  await input.press("Enter");
  const title = cardTitles.ask("Tokyo");
  await expect(shownCard(page, title)).toBeVisible({ timeout: 60_000 });
  await expect(cardBody(page, title).locator("[data-inf-call-share]")).toContainText(
    `${STUB_LOGIN}/tokyo-clock`,
  );
  if (evidence)
    await regionShot(shownCard(page, title), join(evidence, "share-asked-in-words.png"));
  expect(hub.asked).toBe(0);
});

for (const [what, clock, reason] of [
  ["code that runs in the background", { "server.ts": "export default () => {};\n" }, "server.ts"],
  ["a planted secret", { "notes.md": `key ${PLANTED}\n` }, "secret key"],
  // "we need to make sure picture is always required for all panel submissions": code that stops as it
  // opens leaves nothing to draw, so the copy the draft reads has neither picture.
  [
    "nothing to draw",
    { "panel.tsx": 'throw new Error("no clock on this computer");\n' },
    "no preview-dark.png and no preview-light.png",
  ],
] as const)
  test(`a panel with ${what} is stopped before any share card, with the reason`, async () => {
    test.setTimeout(120_000);
    const { page, hub } = await open({ clock });
    await openTab(page, "Panels");
    await pressKey(panelRow(page), "s");
    await page.keyboard.press("Escape");
    const title = cardTitles.blocked("Tokyo");
    await expect(shownCard(page, title)).toBeVisible({ timeout: 60_000 });
    await expect(cardBody(page, title).locator("body")).toContainText(reason);
    await expect(cardBody(page, title).locator("body")).not.toContainText(PLANTED);
    if (evidence)
      await regionShot(
        shownCard(page, title),
        join(evidence, `share-stopped-${reason.replace(/\W/g, "-")}.png`),
      );
    const titles = await page.evaluate(async () =>
      (await window.infinitary.cards.list()).map((card) => card.title),
    );
    expect(titles).not.toContain(cardTitles.ask("Tokyo"));
    expect(hub.asked).toBe(0);
  });

test("without a GitHub sign-in the card offers the sign-in, and nothing is sent", async () => {
  test.setTimeout(120_000);
  const { page, hub } = await open({ signedIn: false });
  await openTab(page, "Panels");
  await pressKey(panelRow(page), "s");
  await page.keyboard.press("Escape");
  const card = shownCard(page, cardTitles.signIn("Tokyo"));
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Sign in to GitHub", exact: true })).toBeVisible();
  if (evidence) await regionShot(card, join(evidence, "share-sign-in.png"));
  expect(hub.asked).toBe(0);
});
