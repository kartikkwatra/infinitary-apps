import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { WebSignIns } from "./webSignIns";

/**
 * Accounts signed in through (docs/task-browser.md, "Accounts signed in
 * through"): the captain's ask that every sign-in made through another
 * account, not just Google, is kept and usable as its own.
 */

const cookie = (domain: string, value: string, hostOnly = true): HostCookie => ({
  name: "sid",
  value,
  domain,
  hostOnly,
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
});

const CLUB = "https://club.example/";
const CONSOLE = "https://console.account.example/";
const TAKEN = { session: "", generation: 1 };

/** A task whose captain signed in to the club through the account, and passed a redirect on the way. */
async function signedInThrough() {
  const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
  const h = harness({ signIns, now: () => 1_000 });
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: CLUB });
  const handle = { ...TAKEN, session: h.browsers.session };
  await h.browsers.requestHelp("t1", {
    site: "club.example",
    reason: "The club page needs your sign-in",
    after: "read it",
    signIn: true,
  });
  await h.browsers.takeControl("t1", handle);
  const page = h.pages.at(-1) as FakePage;
  const press = () =>
    h.browsers.captainInput("t1", {
      kind: "pointer",
      type: "down",
      x: 1,
      y: 1,
      button: "left",
      clickCount: 1,
      modifiers: 0,
    });
  await press();
  await page.load("https://login.account.example/authorize");
  await press();
  // A page only passed through stores a cookie too.
  h.kept.cookies.cookies = [cookie("account.example", "account", false)];
  await page.load("https://redirect.example/hop");
  h.kept.cookies.cookies.push(cookie("redirect.example", "hop"));
  h.kept.cookies.cookies.push(cookie("club.example", "club"));
  await page.load(CLUB);
  return { ...h, signIns, browser, page, handle };
}

const listed = (signIns: WebSignIns) =>
  signIns
    .list()
    .map(({ site, automatic }) => [site, automatic === true])
    .sort();

describe("a sign-in made through another account", () => {
  it("is asked about beside the site and kept as its own entry with its own rule", async () => {
    const { browsers, signIns, handle } = await signedInThrough();
    expect(browsers.fact("t1")).toMatchObject({ accounts: [{ site: "account.example" }] });
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: false }],
    });
    expect(listed(signIns)).toEqual([
      ["account.example", false],
      ["club.example", true],
    ]);
  });

  it("is not kept unless the question showed it", async () => {
    const { browsers, signIns, handle } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "redirect.example", automatic: true }],
    });
    expect(listed(signIns)).toEqual([["club.example", true]]);
  });

  it("opens its own pages in a kept browser only as its own rule lets it", async () => {
    const { browsers, browser, handle } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: true }],
    });
    await browser.navigate({ url: CONSOLE });
    expect(browsers.fact("t1")).toMatchObject({ kept: true, url: CONSOLE });
  });

  it("stays signed out under Ask me each time, though the site's sign-in passed through it", async () => {
    const { browsers, browser, handle } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: false }],
    });
    await browser.navigate({ url: "https://login.account.example/authorize" });
    expect(browsers.fact("t1")).not.toHaveProperty("kept");
  });

  it("stays signed in when the site signed in to through it is removed", async () => {
    const { browsers, signIns, handle, kept } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: true }],
    });
    await browsers.removeSavedSignIn("club.example");
    expect(listed(signIns)).toEqual([["account.example", true]]);
    expect(kept.cookies.cookies.map((one) => one.value)).toContain("account");
    expect(kept.cookies.cookies.map((one) => one.value)).not.toContain("club");
  });
});

describe("a page Infinitary refused after a kept sign-in", () => {
  /** A browser lent the club's sign-in, which its page then left for a site it may not use. */
  async function refused() {
    const h = await signedInThrough();
    await h.browsers.returnControl("t1", h.handle, { site: "club.example", automatic: true });
    await h.browser.navigate({ url: "https://elsewhere.example/" });
    return h;
  }

  it("does not mark the sign-in as failed", async () => {
    const { browsers, signIns } = await refused();
    expect(browsers.markSavedSignInFailed("t1", "club.example")).toBe("blocked");
    expect(signIns.get("club.example")?.failedAt).toBeUndefined();
  });

  it("lets the sign-in the captain then makes with Take control stay", async () => {
    const { browsers, handle } = await refused();
    await browsers.takeControl("t1", handle);
    expect(browsers.fact("t1")).toMatchObject({ control: "captain", kept: true });
  });
});
