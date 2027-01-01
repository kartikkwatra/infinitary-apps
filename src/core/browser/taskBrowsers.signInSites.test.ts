import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { type KeptPages, keptPagesIn } from "./keptPages";
import { TASK_BROWSER_IDLE_MS } from "./taskBrowsers";
import { WebSignIns } from "./webSignIns";

/**
 * A sign-in the captain made once, found by later tasks and kept by the same
 * task across its browser's stops (docs/task-browser.md, "Signed-in sites"):
 * the four gaps a task on a developer site met, where it asked the captain to
 * sign in three times in one night - the kept list looked up only by the
 * page's exact name, a sibling page counted as another site, a task's
 * allowance ended with each browser, and the stand-in host's sign-in page sits
 * on a sibling of the page that asked for it.
 */

/** A developer site whose sign-in lives on a sibling sign-in page, both under one company's name. */
const DEVELOPER = "https://developer.apple.example/account";
const SIGN_IN_PAGE = "https://idmsa.apple.example/signin";
const SIBLING = "https://appstoreconnect.apple.example/apps";

/** The session cookie the sign-in page leaves, shared with every name under the company's. */
const SESSION: HostCookie = {
  name: "myacinfo",
  value: "session-1",
  domain: ".apple.example",
  hostOnly: false,
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
};

const request = {
  site: "developer.apple.example",
  reason: "The account page needs your sign-in",
  after: "read the account page",
  signIn: true as const,
};

/** A project folder the captain opens a page from, served on a loopback address of its own. */
function serve(folder: string) {
  return Promise.resolve({ folder, origin: "http://127.0.0.1:41000", close: () => undefined });
}

function onThisComputer(
  options: { signIns?: WebSignIns; keptPages?: KeptPages; session?: string } = {},
) {
  const root = scratchDir("infinitary-web-sign-ins-");
  const signIns = options.signIns ?? new WebSignIns(root, () => 1_000);
  return {
    ...harness({
      signIns,
      now: () => 1_000,
      serve,
      ...(options.keptPages ? { keptPages: options.keptPages } : {}),
      ...(options.session ? { session: options.session } : {}),
    }),
    signIns,
    root,
  };
}

/**
 * The captain takes t1's browser, signs in on the sign-in page, which sends
 * him back to the developer page signed in, and hands it back with the
 * site the Return control question named.
 */
async function signInOnce(h: ReturnType<typeof onThisComputer>, automatic: boolean) {
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: DEVELOPER });
  const handle = { session: h.browsers.session, generation: 1 };
  await h.browsers.requestHelp("t1", request);
  await h.browsers.takeControl("t1", handle);
  const page = h.pages.at(-1) as FakePage;
  await page.load(SIGN_IN_PAGE);
  h.kept.cookies.cookies = [{ ...SESSION }];
  await page.load(DEVELOPER);
  const shown = await vi.waitFor(() => {
    const fact = h.browsers.fact("t1");
    expect(fact).toMatchObject({ keepAs: "apple.example" });
    return fact?.state === "open" ? (fact.keepAs ?? fact.site) : "";
  });
  expect(await h.browsers.returnControl("t1", handle, { site: shown, automatic })).toEqual({
    ok: true,
  });
}

/** A later task whose browser lands on `url` and asks the captain for help there. */
async function askingAt(h: ReturnType<typeof onThisComputer>, taskId: string, url: string) {
  const browser = h.browsers.forTask(taskId);
  await browser.navigate({ url });
  const handle = { session: h.browsers.session, generation: 1 };
  const { signIn: _signIn, ...plain } = request;
  await h.browsers.requestHelp(taskId, { ...plain, site: new URL(url).host });
  return { browser, handle };
}

describe("a kept sign-in covers the whole site its cookies cover", () => {
  it("keeps the sign-in for the company's name, with the page signed in at and the sign-in page passed through", async () => {
    const h = onThisComputer();
    await signInOnce(h, false);
    expect(h.signIns.records()).toEqual([
      {
        site: "apple.example",
        savedAt: 1_000,
        id: expect.any(String),
        via: expect.arrayContaining(["idmsa.apple.example", "developer.apple.example"]),
      },
    ]);
  });

  it("keeps it under the page's own name when the question named only that", async () => {
    const h = onThisComputer();
    const browser = h.browsers.forTask("t1");
    await browser.navigate({ url: DEVELOPER });
    const handle = { session: h.browsers.session, generation: 1 };
    await h.browsers.requestHelp("t1", request);
    await h.browsers.takeControl("t1", handle);
    // The session cookie arrives with no page load after it, so the question still names the page.
    h.kept.cookies.cookies = [{ ...SESSION }];
    expect(h.browsers.fact("t1")).not.toHaveProperty("keepAs");
    await h.browsers.returnControl("t1", handle, {
      site: "developer.apple.example",
      automatic: false,
    });
    expect(h.signIns.records().map((record) => record.site)).toEqual(["developer.apple.example"]);
  });

  it("keeps nothing when the page reached a wider name than the question named", async () => {
    const h = onThisComputer();
    const browser = h.browsers.forTask("t1");
    await browser.navigate({ url: DEVELOPER });
    const handle = { session: h.browsers.session, generation: 1 };
    await h.browsers.requestHelp("t1", request);
    await h.browsers.takeControl("t1", handle);
    h.kept.cookies.cookies = [{ ...SESSION }];
    await (h.pages.at(-1) as FakePage).load("https://apple.example/");
    await h.browsers.returnControl("t1", handle, {
      site: "developer.apple.example",
      automatic: true,
    });
    expect(h.signIns.records()).toEqual([]);
  });

  it("keeps nothing when the page moved to another port of the host the question named", async () => {
    const h = onThisComputer();
    const browser = h.browsers.forTask("t1");
    await browser.navigate({ url: "http://localhost:3000/account" });
    const handle = { session: h.browsers.session, generation: 1 };
    await h.browsers.requestHelp("t1", { ...request, site: "localhost:3000" });
    await h.browsers.takeControl("t1", handle);
    h.kept.cookies.cookies = [{ ...SESSION, domain: "localhost", hostOnly: true, secure: false }];
    await (h.pages.at(-1) as FakePage).load("http://localhost:4000/account");
    expect(h.browsers.fact("t1")).not.toHaveProperty("keepAs");
    await h.browsers.returnControl("t1", handle, { site: "localhost:3000", automatic: true });
    expect(h.signIns.records()).toEqual([]);
  });

  it("keeps nothing when the page moved from the default port to another port of the named host", async () => {
    const h = onThisComputer();
    const browser = h.browsers.forTask("t1");
    await browser.navigate({ url: "https://aurora.example/account" });
    const handle = { session: h.browsers.session, generation: 1 };
    await h.browsers.requestHelp("t1", { ...request, site: "aurora.example" });
    await h.browsers.takeControl("t1", handle);
    h.kept.cookies.cookies = [{ ...SESSION, domain: "aurora.example", hostOnly: true }];
    await (h.pages.at(-1) as FakePage).load("https://aurora.example:8443/account");
    await h.browsers.returnControl("t1", handle, { site: "aurora.example", automatic: true });
    expect(h.signIns.records()).toEqual([]);
  });

  it("offers it to a later task that stops on the sign-in page, and on a sibling page", async () => {
    const h = onThisComputer();
    await signInOnce(h, false);
    await askingAt(h, "t2", SIGN_IN_PAGE);
    expect(h.browsers.fact("t2")).toMatchObject({ offer: { site: "apple.example" } });
    const { handle } = await askingAt(h, "t3", SIBLING);
    expect(h.browsers.fact("t3")).toMatchObject({ offer: { site: "apple.example" } });
    expect(await h.browsers.grantSavedSignIn("t3", handle)).toEqual({ ok: true });
    const page = h.pages.at(-1) as FakePage;
    expect(page.opened.kept).toBe(true);
    expect(page.cookies.cookies.map((cookie) => cookie.name)).toEqual(["myacinfo"]);
  });

  it("finds an entry kept before by the page's exact name from the sign-in page it passed through", async () => {
    const h = onThisComputer();
    h.signIns.record("developer.apple.example", { automatic: false, via: ["idmsa.apple.example"] });
    await askingAt(h, "t2", SIGN_IN_PAGE);
    expect(h.browsers.fact("t2")).toMatchObject({ offer: { site: "developer.apple.example" } });
  });

  it("signs a later task in on a sibling page with no card when the rule allows it", async () => {
    const h = onThisComputer();
    await signInOnce(h, true);
    const browser = h.browsers.forTask("t2");
    const answer = await browser.navigate({ url: SIBLING });
    expect((h.pages.at(-1) as FakePage).opened.kept).toBe(true);
    expect(answer.text).toContain("The captain lets tasks use the sign-in kept for apple.example");
  });

  it("signs the kept profile out of a sibling page a task opened, its page storage included, on Remove", async () => {
    const h = onThisComputer();
    await signInOnce(h, true);
    await h.browsers.forTask("t2").navigate({ url: SIBLING });
    h.kept.store.put("https://appstoreconnect.apple.example", { session: "s-2" });
    expect(await h.browsers.removeSavedSignIn("apple.example")).toEqual({ ok: true });
    expect(h.kept.store.of("https://appstoreconnect.apple.example")).toEqual({});
    expect(h.kept.cookies.cookies).toEqual([]);
  });

  // INF-22237: an entry held the names opened with it, whatever their port, before one list held them all.
  it("signs it out of a page a task opened at another port of the site, on Remove", async () => {
    const h = onThisComputer();
    h.signIns.record("club.example:8443", { automatic: true });
    await h.browsers.forTask("t1").navigate({ url: "https://club.example:9443/" });
    expect((h.pages.at(-1) as FakePage).opened.kept).toBe(true);
    h.kept.store.put("https://club.example:9443", { token: "sam" });
    expect(await h.browsers.removeSavedSignIn("club.example:8443")).toEqual({ ok: true });
    expect([...h.kept.store.origins.keys()]).toEqual([]);
  });

  it("signs it out of the names an entry saved before kept for itself, on Remove", async () => {
    const h = onThisComputer();
    h.signIns.record("apple.example", { automatic: true });
    const file = join(h.root, readdirSync(h.root)[0] as string);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({ ...saved, opened: ["appstoreconnect.apple.example", "news.apple.example"] }),
    );
    // Signing in again writes the entry anew, with the names it had.
    h.signIns.record("apple.example", { automatic: true });
    h.kept.store.put("https://appstoreconnect.apple.example", { session: "s-2" });
    h.kept.store.put("https://news.apple.example", { session: "s-3" });
    expect(await h.browsers.removeSavedSignIn("apple.example")).toEqual({ ok: true });
    expect([...h.kept.store.origins.keys()]).toEqual([]);
  });

  it("signs it out of a page the site's own service worker answered, which no request tells of, on Remove", async () => {
    const h = onThisComputer();
    h.signIns.record("apple.example", { automatic: true });
    await h.browsers.forTask("t1").navigate({ url: "https://apple.example/" });
    (h.pages.at(-1) as FakePage).opened.onNavigated(SIBLING);
    h.kept.store.put("https://appstoreconnect.apple.example", { session: "s-2" });
    expect(await h.browsers.removeSavedSignIn("apple.example")).toEqual({ ok: true });
    expect([...h.kept.store.origins.keys()]).toEqual([]);
  });
});

describe("a task keeps the sign-ins it may use until the captain stops its browser or it closes", () => {
  async function allowedOnT2(h: ReturnType<typeof onThisComputer>) {
    await signInOnce(h, false);
    const { browser, handle } = await askingAt(h, "t2", DEVELOPER);
    expect(await h.browsers.grantSavedSignIn("t2", handle)).toEqual({ ok: true });
    return browser;
  }

  it("opens the site signed in again after its crewmate's stop, and after the idle stop", async () => {
    const h = onThisComputer();
    const browser = await allowedOnT2(h);
    await browser.close({});
    await browser.navigate({ url: SIBLING });
    expect(h.browsers.fact("t2")).toMatchObject({ kept: true, saved: ["apple.example"] });
    h.fire(TASK_BROWSER_IDLE_MS);
    expect(h.browsers.fact("t2")).toMatchObject({ state: "stopped", stopped: "idle" });
    const again = await browser.navigate({ url: DEVELOPER });
    expect(h.browsers.fact("t2")).toMatchObject({ kept: true, saved: ["apple.example"] });
    expect(again.text).toContain("the captain's sign-ins this task may use stay");
  });

  it("opens the site signed in again after the app restarts", async () => {
    const folders = scratchDir("infinitary-task-folders-");
    const keptPages = keptPagesIn((taskId) => join(folders, taskId));
    const before = onThisComputer({ keptPages, session: "run-1" });
    await allowedOnT2(before);
    before.browsers.closeAll();
    const after = onThisComputer({ signIns: before.signIns, keptPages, session: "run-2" });
    await after.browsers.forTask("t2").navigate({ url: DEVELOPER });
    expect(after.browsers.fact("t2")).toMatchObject({ kept: true, saved: ["apple.example"] });
  });

  it("keeps it when the captain closes a page they opened from the project with Return control", async () => {
    const h = onThisComputer();
    const browser = await allowedOnT2(h);
    await browser.close({});
    const opened = await h.browsers.openPage("t2", { folder: "/project", path: "index.html" });
    if (!opened.ok) throw new Error(opened.text);
    expect(h.browsers.fact("t2")).not.toHaveProperty("saved");
    expect(await h.browsers.returnControl("t2", opened.handle)).toEqual({ ok: true });
    await browser.navigate({ url: DEVELOPER });
    expect(h.browsers.fact("t2")).toMatchObject({ kept: true, saved: ["apple.example"] });
  });

  it("keeps it across a quit while the captain's page from the project is open", async () => {
    const folders = scratchDir("infinitary-task-folders-");
    const keptPages = keptPagesIn((taskId) => join(folders, taskId));
    const before = onThisComputer({ keptPages, session: "run-1" });
    const browser = await allowedOnT2(before);
    await browser.close({});
    const opened = await before.browsers.openPage("t2", { folder: "/project", path: "index.html" });
    expect(opened.ok).toBe(true);
    before.browsers.closeAll();
    const after = onThisComputer({ signIns: before.signIns, keptPages, session: "run-2" });
    await after.browsers.forTask("t2").navigate({ url: DEVELOPER });
    expect(after.browsers.fact("t2")).toMatchObject({ kept: true, saved: ["apple.example"] });
  });

  it("forgets it on the captain's Stop browser, on the task's close, and once the captain removed the site", async () => {
    const h = onThisComputer();
    const browser = await allowedOnT2(h);
    h.browsers.stopByCaptain("t2");
    await browser.navigate({ url: DEVELOPER });
    expect(h.browsers.fact("t2")).not.toHaveProperty("saved");
    expect((h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();

    const removed = onThisComputer();
    const other = await allowedOnT2(removed);
    await other.close({});
    expect(await removed.browsers.removeSavedSignIn("apple.example")).toEqual({ ok: true });
    await other.navigate({ url: DEVELOPER });
    expect(removed.browsers.fact("t2")).not.toHaveProperty("saved");

    const closed = onThisComputer();
    const third = await allowedOnT2(closed);
    await third.close({});
    closed.browsers.closeTask("t2");
    await third.navigate({ url: DEVELOPER });
    expect(closed.browsers.fact("t2")).not.toHaveProperty("saved");
  });
});

// INF-21959: Remove said a site was signed out while what it had stored inside
// another site's page stayed, so a frame of it there was still signed in.
describe("what a removed site kept inside other sites' pages", () => {
  const CLUB = "https://club.example";
  const WIDGET = "https://widget.club.example";
  const SHOP = "https://shop.example";
  const NEWS = "https://news.example";

  /** t1's kept browser shows the shop's page with the club's widget in it, then the news page. */
  async function shownInKept(h: ReturnType<typeof onThisComputer>) {
    h.signIns.record("club.example", { automatic: true });
    h.signIns.record("shop.example", { automatic: true });
    h.signIns.record("news.example", { automatic: true });
    const browser = h.browsers.forTask("t1");
    for (const url of [SHOP, NEWS]) {
      // The open of a site the task was not given yet leaves the kept profile, and the next enters it by the rule.
      await browser.navigate({ url });
      await browser.navigate({ url });
      const page = h.pages.at(-1) as FakePage;
      expect(page.opened.kept).toBe(true);
      expect(page.opened.allow({ url: `${WIDGET}/me`, topLevel: false, frame: true })).toBe(true);
    }
    // The shop's own entry goes, so only what the profile showed still names its page.
    await h.browsers.removeSavedSignIn("shop.example");
    h.kept.embedded = [
      [CLUB, SHOP],
      [WIDGET, SHOP],
      [WIDGET, NEWS],
      [NEWS, SHOP],
      [SHOP, NEWS],
    ];
    h.kept.store.put(WIDGET, { token: "sam" });
    h.kept.store.put(NEWS, { token: "sam" });
  }

  const LEFT = [
    [NEWS, SHOP],
    [SHOP, NEWS],
  ];

  const shown = async (h: ReturnType<typeof onThisComputer>) =>
    [...(await h.signIns.shownSites()).sites].sort();

  it("goes with Remove for every page the profile showed, from names it showed only in a frame too", async () => {
    const h = onThisComputer();
    await shownInKept(h);
    expect(await h.browsers.removeSavedSignIn("club.example")).toEqual({ ok: true });
    expect(h.kept.embedded).toEqual(LEFT);
    expect([...h.kept.store.origins.keys()]).toEqual([NEWS]);
  });

  it("goes after a restart as well", async () => {
    const before = onThisComputer();
    await shownInKept(before);
    before.browsers.closeAll();
    const after = onThisComputer({ signIns: new WebSignIns(before.root), session: "run-2" });
    after.kept.embedded = before.kept.embedded;
    expect(await after.browsers.removeSavedSignIn("club.example")).toEqual({ ok: true });
    expect(after.kept.embedded).toEqual(LEFT);
  });

  it("stays where another entry names it", async () => {
    const h = onThisComputer();
    await shownInKept(h);
    h.signIns.record("news.example", { automatic: true, via: ["widget.club.example"] });
    expect(await h.browsers.removeSavedSignIn("club.example")).toEqual({ ok: true });
    expect(h.kept.embedded).toEqual([[WIDGET, SHOP], [WIDGET, NEWS], ...LEFT]);
    expect([...h.kept.store.origins.keys()]).toEqual([WIDGET, NEWS]);
  });

  // INF-22237: the story said a name another sign-in covers stays, and only one it held by name did.
  it("stays under another entry's own name, and goes under the rest of the removed site's", async () => {
    const h = onThisComputer();
    await shownInKept(h);
    const API = "https://api.members.club.example";
    const page = h.pages.at(-1) as FakePage;
    expect(page.opened.allow({ url: `${API}/me`, topLevel: false, frame: true })).toBe(true);
    h.kept.embedded.push([API, SHOP]);
    h.kept.store.put(API, { token: "sam" });
    h.signIns.record("members.club.example", { automatic: true });
    expect(await h.browsers.removeSavedSignIn("club.example")).toEqual({ ok: true });
    expect(h.kept.embedded).toEqual([...LEFT, [API, SHOP]]);
    expect([...h.kept.store.origins.keys()]).toEqual([NEWS, API]);
    // The one below goes whole, though the entry above it covers its names as well.
    h.signIns.record("news.example", { automatic: true, via: ["club.example"] });
    expect(await h.browsers.removeSavedSignIn("members.club.example")).toEqual({ ok: true });
    expect(h.kept.embedded).toEqual(LEFT);
    expect([...h.kept.store.origins.keys()]).toEqual([NEWS]);
  });

  it("leaves another listed site signed in where the removed one's sign-in passed through a page of it", async () => {
    const h = onThisComputer();
    h.signIns.record("club.example", { automatic: true });
    h.signIns.record("shop.example", { automatic: true, via: ["login.club.example"] });
    const session = { ...SESSION, domain: ".club.example" };
    h.kept.cookies.cookies = [session, { ...SESSION, domain: ".shop.example" }];
    h.kept.store.put("https://login.club.example", { token: "sam" });
    h.kept.store.put(SHOP, { token: "sam" });
    expect(await h.browsers.removeSavedSignIn("shop.example")).toEqual({ ok: true });
    expect(h.kept.cookies.cookies).toEqual([session]);
    expect([...h.kept.store.origins.keys()]).toEqual(["https://login.club.example"]);
  });

  // INF-22237: the file of these names could not be read, and Remove then signed out of nothing.
  it("goes as far as the names still known when their file cannot be read, and Remove says so", async () => {
    const before = onThisComputer();
    await shownInKept(before);
    before.browsers.closeAll();
    const h = onThisComputer({ signIns: new WebSignIns(before.root), session: "run-2" });
    await h.browsers.forTask("t1").navigate({ url: NEWS });
    h.kept.cookies.cookies = [{ ...SESSION, domain: "club.example", hostOnly: true }];
    h.kept.store.put(CLUB, { token: "sam" });
    h.kept.embedded = [
      [CLUB, SHOP],
      [CLUB, NEWS],
    ];
    const file = join(
      before.root,
      readdirSync(before.root).find((name) => name.endsWith(".txt")) as string,
    );
    chmodSync(file, 0o000);
    try {
      expect(await h.browsers.removeSavedSignIn("club.example")).toEqual({
        ok: false,
        text: "This computer removed club.example from the list, but could not clear everything it kept there. Remove all clears the rest, with every other sign-in.",
      });
    } finally {
      chmodSync(file, 0o600);
    }
    expect(h.kept.cookies.cookies).toEqual([]);
    expect([...h.kept.store.origins.keys()]).toEqual([]);
    // Only the unread file names the shop's page.
    expect(h.kept.embedded).toEqual([[CLUB, SHOP]]);
  });

  it("is looked for only where the kept profile showed a page, and from nowhere once Remove all emptied it", async () => {
    const h = onThisComputer();
    const own = h.browsers.forTask("t1");
    await own.navigate({ url: SHOP });
    expect((h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
    expect(await shown(h)).toEqual([]);
    const kept = onThisComputer();
    await shownInKept(kept);
    expect(await shown(kept)).toEqual([
      ["news.example", "page"],
      ["shop.example", "page"],
      ["widget.club.example", "frame"],
    ]);
    expect(await kept.browsers.removeAllSavedSignIns()).toEqual({ ok: true });
    expect(await shown(kept)).toEqual([]);
  });
});
