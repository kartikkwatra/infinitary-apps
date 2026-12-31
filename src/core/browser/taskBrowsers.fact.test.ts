import { join } from "node:path";
import { type BrowserRules, NO_BROWSER_RULES } from "@shared/browserRules";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type FakePage,
  folderServers,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import { keptPagesIn } from "./keptPages";
import { WebSignIns } from "./webSignIns";

/**
 * The fact the record and the view draw a task's browser from
 * (docs/task-browser.md, "The view"), where it is more than one page's own
 * words: two pages, a page on a refused address, a page that is the
 * captain's own and more sign-ins than a task holds. Against the stand-in
 * host (tests/helpers/taskBrowserStandIn.ts).
 */
describe("what the captain reads of a task's browser", () => {
  it("lists each of two pages by its own site and title, in the order they opened", async () => {
    const { browsers, pages } = harness();
    await browsers.forTask("t1").navigate({ url: "https://shop.example.com/checkout" });
    const shop = pages[0] as FakePage;
    shop.pageTitle = "Checkout";
    const bank = openPopup(shop, "https://bank.example.net/verify") as FakePage;
    bank.pageTitle = "Verify your card";
    expect(browsers.fact("t1")).toMatchObject({
      site: "bank.example.net",
      title: "Verify your card",
      pages: [
        { site: "shop.example.com", title: "Checkout" },
        { site: "bank.example.net", title: "Verify your card" },
      ],
      page: 2,
    });
  });

  // docs/task-browser.md, "A page on a refused address": the error page's title is the whole
  // address, whose query may carry a sign-in's code.
  it("names a page on a refused address by its host, whichever page is current", async () => {
    const { browsers, pages } = harness();
    await browsers.forTask("t1").navigate({ url: "https://shop.example.com/checkout" });
    const shop = pages[0] as FakePage;
    openPopup(shop, "https://bank.example.net/verify");
    shop.current = "http://192.168.1.20:8080/callback?code=made-up-code";
    shop.pageTitle = shop.current;
    expect(browsers.fact("t1")).toMatchObject({
      pages: [{ site: "192.168.1.20:8080", title: "192.168.1.20:8080" }, { title: "Sign up" }],
    });
    expect(JSON.stringify(browsers.fact("t1"))).not.toContain("made-up-code");
  });

  it("keeps a title of the page's own on an address the organization has blocked since", async () => {
    let rules: BrowserRules = NO_BROWSER_RULES;
    const { browsers, pages } = harness({ rules: () => rules });
    await browsers.forTask("t1").navigate({ url: "https://example.com/docs" });
    (pages[0] as FakePage).pageTitle = "\n  Reference manual ";
    rules = { ...NO_BROWSER_RULES, blocked: ["example.com"] };
    expect(browsers.fact("t1")).toMatchObject({ title: "Reference manual", policyBlocked: true });
  });

  // docs/task-browser.md, "Open over http": the captain allowed that website until Return control.
  it("reads a website over plain http as refused only once the captain's Open over http ends", async () => {
    const { browsers } = harness();
    await browsers.forTask("t1").navigate({ url: "https://example.com/" });
    const handle = { session: browsers.session, generation: 1 };
    await browsers.takeControl("t1", handle);
    await browsers.captainInput("t1", { kind: "http", url: "neverssl.com" });
    expect(browsers.fact("t1")).toMatchObject({ url: "http://neverssl.com/", control: "captain" });
    expect(browsers.fact("t1")).not.toHaveProperty("blocked");
    await browsers.returnControl("t1", handle);
    expect(browsers.fact("t1")).toMatchObject({ blocked: "insecure" });
  });

  // docs/task-browser.md, "Hiding the page" and "A page from the project": the tick hides a page
  // from the crewmate it goes back to, and a page of the captain's own goes back to none.
  it("offers Hide this page on the crewmate's browser, and never on a page of the captain's own", async () => {
    const { browsers } = harness({ serve: folderServers().serve });
    await browsers.forTask("t1").navigate({ url: "https://example.com/" });
    await browsers.takeControl("t1");
    expect(browsers.fact("t1")).toMatchObject({ control: "captain", canHide: true });
    await browsers.openPage("t2", { folder: "/work/project", path: "index.html" });
    expect(browsers.fact("t2")).toMatchObject({ control: "captain", own: true });
    expect(browsers.fact("t2")).not.toHaveProperty("canHide");
  });

  // docs/task-browser.md, "What a task keeps": a task holds at most SAVED_SIGN_INS_PER_TASK, eight.
  it("names the eight newest sites of a task let use nine, and its next browser starts with eight", async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    const folders = scratchDir("infinitary-kept-pages-");
    const kept = keptPagesIn((taskId) => join(folders, taskId));
    const { browsers } = harness({ signIns, keptPages: kept });
    const browser = browsers.forTask("t1");
    const sites = Array.from({ length: 9 }, (_, index) => `shop-${index + 1}.example`);
    await browser.navigate({ url: "https://news.example/" });
    for (const site of sites) {
      signIns.record(site, { automatic: false });
      await browser.navigate({ url: `https://${site}/` });
      const asked = await browsers.requestHelp("t1", {
        site,
        reason: "The order page needs your sign-in.",
        after: "read the order",
      });
      if (!asked.ok) throw new Error(asked.text);
      expect(await browsers.grantSavedSignIn("t1", asked.handle)).toEqual({ ok: true });
    }
    expect(browsers.fact("t1")).toMatchObject({
      saved: [
        "shop-2.example",
        "shop-3.example",
        "shop-4.example",
        "shop-5.example",
        "shop-6.example",
        "shop-7.example",
        "shop-8.example",
        "shop-9.example",
      ],
    });
    await browser.close();
    await browser.navigate({ url: "https://news.example/" });
    await browser.close();
    expect(Object.keys(kept.read("t1")?.saved ?? {})).toHaveLength(8);
  });
});
