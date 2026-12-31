import {
  type Browser,
  type BrowserContext,
  chromium,
  expect,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import { BROWSER_CHALLENGE_PATH } from "@shared/browsers";
import { CONNECTION_PATH } from "@shared/connection";
import * as m from "@shared/i18n/messages.generated";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { chromiumLaunchOptions } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { pairTab } from "./pairedBrowser";
import { shownCard } from "./stack";

/**
 * The opening screen of a paired browser (docs/browser-door.md, "The opening
 * screen"), from the captain's report that the web page is a black screen
 * while it loads on their phone, and the approved plan for it: a slow start
 * says and counts what arrives, a connection that fails says so and comes
 * back, and a part that does not arrive offers Try again.
 */

const CARD = "Choose the harbour for Friday";
const PHONE = { width: 393, height: 852 };

let launched: Awaited<ReturnType<typeof launchApp>>;
let browser: Browser;
let context: BrowserContext;
let address: string;

test.beforeAll(async () => {
  const userDataDir = scratchDir("infinitary-browser-opening-");
  const db = openDatabase(userDataDir);
  new CardStore(db).upsert({
    id: "harbour",
    title: CARD,
    author: "firstmate",
    meta: "firstmate",
    priority: 50,
    body: "<p>The east harbour has room on Friday; the west one is full until Sunday.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [{ id: "east", label: "Take the east harbour", default: true }],
  });
  db.close();
  const port = await claimedPort();
  address = `http://localhost:${port}/`;
  launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_BROWSER_DOOR_PORT: String(port) },
  });
  browser = await chromium.launch(chromiumLaunchOptions({}));
  context = await browser.newContext({ viewport: PHONE });
  const paired = await context.newPage();
  await pairTab(launched.app, launched.page, paired);
  await expect(shownCard(paired, CARD)).toBeVisible();
  await paired.close();
});

test.afterAll(async () => {
  await browser?.close();
  await launched?.close();
});

const screen = (tab: Page) => tab.locator("[data-opening-screen]");
const line = (tab: Page) => screen(tab).getByRole("status");
const again = (tab: Page) =>
  screen(tab).getByRole("button", { name: m.settingsDevicesTryAgain(), exact: true });

/** The name the page kept of the computer from the pairing. */
const keptName = (tab: Page) =>
  tab.evaluate(() => JSON.parse(localStorage.getItem("infinitary-opening") ?? "{}").name as string);

/** The count's words once the files at these paths arrived, by the bytes the page's facts give each. */
async function counted(tab: Page, ...arrived: string[]): Promise<string> {
  const files: { path: string; bytes: number }[] = await tab.evaluate(
    () => JSON.parse(document.getElementById("inf-browser-page")?.textContent ?? "{}").files,
  );
  const sum = (of: typeof files) => of.reduce((bytes, file) => bytes + file.bytes, 0);
  const share =
    sum(files.filter(({ path }) => arrived.some((name) => path.endsWith(name)))) / sum(files);
  return m.devicesBrowserOpeningLoading({ percent: String(Math.floor(share * 100)) });
}

test("a slow start names the computer, counts what arrives once, and gives way to the first card", async () => {
  const tab = await context.newPage();
  const held: Route[] = [];
  let through = false;
  const files: string[] = [];
  tab.on("request", (asked) => {
    const path = new URL(asked.url()).pathname;
    if (asked.method() === "GET" && /\.(js|css)$/.test(path)) files.push(path);
  });
  await tab.route(/\.(js|css)$/, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (through || pathname === "/web/opening.js") return route.continue();
    held.push(route);
  });
  await tab.goto(address, { waitUntil: "commit" });

  const computer = await keptName(tab);
  await expect(line(tab)).toHaveText(m.phoneReachReaching({ computer }));
  await expect(line(tab)).toHaveText(await counted(tab));
  // The bridge arrives before the window's own files, and is counted.
  const bridge = () => held.findIndex((route) => route.request().url().endsWith("/web/bridge.js"));
  await expect.poll(bridge).not.toBe(-1);
  const [first] = held.splice(bridge(), 1);
  await first?.continue();
  await expect(line(tab)).toHaveText(await counted(tab, "/web/bridge.js"));
  await expect(screen(tab)).toBeVisible();

  through = true;
  for (const route of held.splice(0)) await route.continue();
  await expect(shownCard(tab, CARD)).toBeVisible();
  await expect(screen(tab)).toHaveCount(0);
  await expect(shownCard(tab, CARD)).toBeInViewport();
  expect(files.length).toBeGreaterThan(2);
  expect(files.filter((path, at) => files.indexOf(path) !== at)).toEqual([]);
  await tab.close();
});

test("a computer that does not answer is out of reach, and the page comes back by itself", async () => {
  const tab = await context.newPage();
  let answers = false;
  let dials = 0;
  await tab.route(`**${BROWSER_CHALLENGE_PATH}**`, async (route) => {
    dials++;
    await (answers ? route.continue() : route.abort("connectionrefused"));
  });
  await tab.goto(address);
  await expect(line(tab)).toContainText(m.phoneReachOutOfReach(), { timeout: 20_000 });
  await expect(line(tab)).toContainText(m.devicesBrowserOpeningSilentHere());
  await expect(screen(tab)).toContainText(m.devicesBrowserOpeningGoesOn());

  // From the keyboard, while the computer is still away.
  const before = dials;
  await tab.keyboard.press("Tab");
  await expect(again(tab)).toBeFocused();
  await tab.keyboard.press("Enter");
  await expect.poll(() => dials).toBeGreaterThan(before);
  await expect(line(tab)).toContainText(m.phoneReachReaching({ computer: await keptName(tab) }));
  await expect(line(tab)).toContainText(m.phoneReachOutOfReach());

  answers = true;
  await expect(shownCard(tab, CARD)).toBeVisible({ timeout: 40_000 });
  await expect(screen(tab)).toHaveCount(0);
  await tab.close();
});

test("a connection that drops while the first cards are on their way keeps the screen until they are read", async () => {
  const tab = await context.newPage();
  let answers = true;
  let dropped = false;
  await tab.route(`**${BROWSER_CHALLENGE_PATH}**`, (route) =>
    answers ? route.continue() : route.abort("connectionrefused"),
  );
  await tab.routeWebSocket(
    (url) => url.pathname === CONNECTION_PATH,
    (socket) => {
      const home = socket.connectToServer();
      socket.onMessage((message) => {
        if (dropped || !String(message).includes('"inf:cards:list"')) return home.send(message);
        dropped = true;
        answers = false;
        void home.close();
        void socket.close();
      });
    },
  );
  await tab.goto(address);
  await expect.poll(() => dropped).toBe(true);
  // The window is drawn by then, with no card to show.
  await expect(tab.locator("#root > *").first()).toBeAttached();
  await expect(line(tab)).toContainText(m.phoneReachOutOfReach(), { timeout: 20_000 });

  answers = true;
  await expect(shownCard(tab, CARD)).toBeVisible({ timeout: 40_000 });
  await expect(screen(tab)).toHaveCount(0);
  await tab.close();
});

test("a browser that goes offline while it opens says so at once, and goes on once it is back", async () => {
  const tab = await context.newPage();
  await tab.route(`**${BROWSER_CHALLENGE_PATH}**`, (route) => route.abort("connectionrefused"));
  await tab.goto(address);
  await expect(line(tab)).toBeVisible();
  await context.setOffline(true);
  await expect(line(tab)).toContainText(m.devicesBrowserOpeningOffline());
  await tab.unroute(`**${BROWSER_CHALLENGE_PATH}**`);
  await context.setOffline(false);
  await expect(shownCard(tab, CARD)).toBeVisible();
  await expect(screen(tab)).toHaveCount(0);
  await tab.close();
});

for (const [part, file] of [
  ["script", /\/assets\/index-[^/]*\.js$/],
  ["style sheet", /\/assets\/index-[^/]*\.css$/],
] as const)
  test(`a ${part} that does not arrive says so, and Try again opens the window`, async () => {
    const tab = await context.newPage();
    let arrives = false;
    await tab.route(file, (route) => (arrives ? route.continue() : route.abort("connectionreset")));
    await tab.goto(address);
    // Without its styles the window is drawn all the same, and must not take the screen's place.
    if (part === "style sheet") await expect(shownCard(tab, CARD)).toBeAttached();
    await expect(line(tab)).toContainText(m.devicesBrowserOpeningPart());
    await expect(line(tab)).toContainText(m.devicesBrowserOpeningPartWhy());
    arrives = true;
    await again(tab).click();
    await expect(shownCard(tab, CARD)).toBeVisible();
    await expect(screen(tab)).toHaveCount(0);
    await tab.close();
  });
