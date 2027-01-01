import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { folderServers, harness } from "../../../tests/helpers/taskBrowserStandIn";
import { keptPagesIn } from "./keptPages";
import { WebSignIns } from "./webSignIns";

/**
 * What stays of a task's stopped browser (docs/task-browser.md, "After a
 * restart" and "What a task keeps"): the project folder its page served and
 * the signed-in sites the task may use, in this run and after a restart.
 * Against the stand-in host (tests/helpers/taskBrowserStandIn.ts) and the
 * real kept-page file and sign-ins list.
 */

const PAGE = { folder: "/Users/someone/projects/meteor-run", path: "index.html" };

function keptPages() {
  const folders = scratchDir("infinitary-kept-pages-");
  return keptPagesIn((taskId) => join(folders, taskId));
}

describe("a stopped browser's page, kept with its task", () => {
  it("serves the project folder afresh after a restart, as the captain's own page again", async () => {
    const kept = keptPages();
    const { served, serve } = folderServers();
    const before = harness({ keptPages: kept, serve, session: "run-1" });
    await before.browsers.openPage("t1", PAGE);
    before.browsers.stopByCaptain("t1");
    const after = harness({ keptPages: kept, serve, session: "run-2" });
    expect(await after.browsers.reopen("t1")).toEqual({ ok: true });
    expect(served.map(({ folder, closed }) => ({ folder, closed }))).toEqual([
      { folder: PAGE.folder, closed: true },
      { folder: PAGE.folder, closed: false },
    ]);
    expect(after.pages[0]?.effects).toEqual(["load http://127.0.0.1:41001/index.html"]);
    expect(after.browsers.fact("t1")).toMatchObject({ control: "captain", own: true });
  });

  it("keeps only the page's own fact for a browser that served nothing and signed in nowhere", async () => {
    const kept = keptPages();
    const { serve } = folderServers();
    const { browsers } = harness({ keptPages: kept, serve, session: "run-1" });
    await browsers.openPage("t1", PAGE);
    browsers.stopByCaptain("t1");
    const browser = browsers.forTask("t1");
    await browser.navigate({ url: "http://localhost:5173/scores" });
    await browser.close();
    expect(kept.read("t1")).toEqual({
      fact: {
        state: "stopped",
        site: "localhost:5173",
        url: "http://localhost:5173/scores",
        stopped: "crewmate",
        at: expect.any(Number),
        session: "run-1",
        generation: 2,
      },
    });
  });

  it("reads as stopped by the task's close alone once a page from before the quit closes with it, told once", async () => {
    const kept = keptPages();
    const before = harness({ keptPages: kept, session: "run-1" });
    await before.browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    before.browsers.closeAll();
    const { browsers, changes } = harness({ keptPages: kept, session: "run-2" });
    expect(browsers.fact("t1")).toMatchObject({ stopped: "gone", quit: true });
    browsers.closeTask("t1");
    expect(browsers.fact("t1")).toMatchObject({ stopped: "task-closed" });
    expect(browsers.fact("t1")).not.toHaveProperty("quit");
    browsers.closeTask("t1");
    expect(changes).toEqual(["t1"]);
  });
});

describe("the signed-in sites a task's next browser may use", () => {
  /** Two sites this computer keeps, whose rule lets tasks use the shop's alone without asking. */
  function kept() {
    const root = scratchDir("infinitary-web-sign-ins-");
    const signIns = new WebSignIns(root, () => 1_000);
    signIns.record("shop.example.com", { automatic: true });
    signIns.record("mail.example.net", { automatic: false });
    return { root, signIns };
  }

  it("are the ones the task was let use, no other site this computer keeps, after a restart too", async () => {
    const { signIns } = kept();
    const pages = keptPages();
    const before = harness({ signIns, keptPages: pages, session: "run-1" });
    const browser = before.browsers.forTask("t1");
    await browser.navigate({ url: "https://shop.example.com/orders" });
    expect(before.browsers.fact("t1")).toMatchObject({ saved: ["shop.example.com"] });
    await browser.close();
    const after = harness({ signIns, keptPages: pages, session: "run-2" });
    await after.browsers.forTask("t1").navigate({ url: "https://news.example.org/" });
    expect(after.browsers.fact("t1")).toMatchObject({ saved: ["shop.example.com"] });
  });

  it("are none while this computer's list cannot be read, and the browser still opens", async () => {
    const { root, signIns } = kept();
    const { browsers } = harness({ signIns });
    const browser = browsers.forTask("t1");
    await browser.navigate({ url: "https://shop.example.com/orders" });
    await browser.close();
    // A list that is there and cannot be read, as one on a disk that failed.
    rmSync(root, { recursive: true });
    writeFileSync(root, "");
    expect((await browser.navigate({ url: "https://news.example.org/" })).refused).toBeUndefined();
    expect(browsers.fact("t1")).toMatchObject({ state: "open", site: "news.example.org" });
    expect(browsers.fact("t1")).not.toHaveProperty("saved");
  });
});
