import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { readSavedData } from "./savedData";
import { runFromSearch } from "./windowKeys";

/**
 * Settings → Community (INF-17153's approved plan; docs/release-notes.md
 * "The star ask"): GitHub, Discord and X, each opening its page in the
 * browser, and the star's two states. The addresses are typed here, the one
 * place that checks where each button takes the person.
 */
const STAR_READ = "GET /user/starred/infinitary-labs/infinitary-apps";
const PAGES = [
  ["community-github", "https://github.com/infinitary-labs/infinitary-apps"],
  ["community-discord", "https://discord.gg/Wsy2NpnZDu"],
  ["community-x", "https://x.com/getinfinitary"],
] as const;

/** The system browser, replaced by a recorder: nothing here opens a page. */
async function recordOpened(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
  return () => app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);
}

/** The captain's reply on INF-17177's merge card: every button reads Open, starred or not. */
async function expectOpenButtons(page: Page): Promise<void> {
  for (const [id] of PAGES) await expect(row(page, id).getByRole("button")).toHaveText("Open");
}

const rows = (page: Page) => page.locator("[data-community] [data-setting]");
const row = (page: Page, id: string) => page.locator(`[data-setting="${id}"]`);

const starReads = (github: GitHubStub) =>
  github.signedRequests().filter((entry) => entry.request === STAR_READ).length;

/** When the first visit to the project's page was kept in an app's record, or null before one. */
function visitedAt(userDataDir: string): number | null {
  return readSavedData(
    userDataDir,
    (db) => new SettingsStore(db).getReleaseTracking().starAsk?.openedAt ?? null,
  );
}

/** The app on this computer, signed in to a stand-in GitHub where the person starred `starred`. */
async function signedInApp(starred: readonly string[], env: Record<string, string> = {}) {
  const github = await startGitHubStub();
  try {
    github.setStarred(starred);
    const userDataDir = scratchDir("infinitary-community-");
    seedGitHubSignIn(userDataDir);
    const launched = await launchApp({
      withMockProvider: true,
      userDataDir,
      env: { ...github.env, ...env },
    });
    return { github, launched, userDataDir };
  } catch (error) {
    await github.close();
    throw error;
  }
}

test("Community opens from command search, and each row opens its page by keyboard", async () => {
  const { github, launched } = await signedInApp([]);
  try {
    const { app, page } = launched;
    const opened = await recordOpened(app);
    await runFromSearch(app, page, "settings.community");
    await expect(rows(page)).toHaveCount(3);
    const star = row(page, "community-github");
    await expect(star).toContainText(m.settingsCommunityGitHubAsk());
    // The command leaves the first button focused, so Enter and Tab reach every page.
    await expect(
      star.getByRole("button", { name: m.settingsCommunityGitHubOpen(), exact: true }),
    ).toBeFocused();
    await expectOpenButtons(page);
    for (const [index, [id]] of PAGES.entries()) {
      if (index > 0) await page.keyboard.press("Tab");
      await expect(row(page, id).getByRole("button")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await opened()).length).toBe(index + 1);
    }
    expect(await opened()).toEqual(PAGES.map(([, url]) => url));
    // Opening the page stars nothing: GitHub was only ever asked, and once.
    await expect.poll(() => starReads(github)).toBe(1);
    expect(
      github.signedRequests().filter((entry) => /^(PUT|POST) .*starred/.test(entry.request)),
    ).toEqual([]);
    await expect(star).toContainText(m.settingsCommunityGitHubAsk());
  } finally {
    await launched.close();
    await github.close();
  }
});

test("Community says the person starred the project, there and from a window controlling that computer", async () => {
  test.setTimeout(120_000);
  const {
    github,
    launched: pro,
    userDataDir,
  } = await signedInApp(["infinitary-labs/infinitary-apps"], {
    INFINITARY_DEVICE_NAME: "MacBook Pro",
    INFINITARY_JOINS_FROM_ANOTHER_MAC: "1",
  });
  let air: LaunchedApp | undefined;
  try {
    await runFromSearch(pro.app, pro.page, "settings.community");
    const starred = async (page: Page) => {
      const star = row(page, "community-github");
      await expect(star).toContainText(m.settingsCommunityGitHubStarred());
      await expectOpenButtons(page);
    };
    await starred(pro.page);

    const invite = await pro.page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
    air = await launchApp({ env: { INFINITARY_DEVICE_NAME: "MacBook Air" } });
    const { app, page } = air;
    // Joining starts the window over as the other Mac's, so the call is not awaited in it.
    await page.evaluate((link) => {
      void window.infinitary.devices.join(link);
    }, invite.link);
    await expect(page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
    );
    const opened = await recordOpened(app);
    await runFromSearch(app, page, "settings.community");
    await starred(page);
    for (const [id] of PAGES) await row(page, id).getByRole("button").click();
    await expect.poll(opened).toEqual(PAGES.map(([, url]) => url));
    // The visit is kept where the first mate lives, though only this window opened the page.
    await expect.poll(() => visitedAt(userDataDir)).toEqual(expect.any(Number));
  } finally {
    await air?.close();
    await pro.close();
    await github.close();
  }
});
