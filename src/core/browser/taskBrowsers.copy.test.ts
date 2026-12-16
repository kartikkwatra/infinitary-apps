import { describe, expect, it, onTestFinished } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness, openPopup } from "../../../tests/helpers/taskBrowserStandIn";
import { setWorkDisplay } from "../helper/workDisplay";
import { WebSignIns } from "./webSignIns";

/**
 * Copying from a task's browser (docs/task-browser.md, "Copy"), against the
 * stand-in host. The captain's words: "currently i can't copy some text from
 * within a task browser to my desktop". A site's own copy button may write
 * the clipboard from the captain's Take control until Return control, and
 * never while the crewmate drives (the page guard's own refusal is checked
 * in a real Chromium by tests/browser/page-guard-hold.test.ts); and what the
 * page copies comes back to the captain's window when that window is on
 * another computer. The host's real guard, grants and clipboard are driven
 * on both engines by the task's recorded harness.
 */

const URL = "https://docs.example/";

async function open() {
  const h = harness();
  await h.browsers.forTask("t1").navigate({ url: URL });
  const page = h.pages[0] as FakePage;
  const handle = { session: h.browsers.session, generation: 1 };
  return { ...h, page, handle };
}

describe('a site\'s copy button (docs/task-browser.md, "Copy")', () => {
  it("may write the clipboard from Take control until Return control", async () => {
    const { browsers, page, handle } = await open();
    expect(page.copies).toBe(false);
    expect(await browsers.takeControl("t1", handle)).toEqual({ ok: true });
    expect(page.copies).toBe(true);
    expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
    expect(page.copies).toBe(false);
  });

  // A page held only through its opener's take would refuse the captain's copy.
  it("may write on a page a site opens while the captain holds the browser, until Return control", async () => {
    const { browsers, page, handle } = await open();
    await browsers.takeControl("t1", handle);
    const opened = openPopup(page, `${URL}opened`) as FakePage;
    expect(opened.copies).toBe(true);
    await browsers.returnControl("t1", handle);
    expect(opened.copies).toBe(false);
  });

  it("may not write on a page a site opens while the crewmate drives", async () => {
    const { page } = await open();
    const opened = openPopup(page, `${URL}opened`) as FakePage;
    expect(opened.copies).toBe(false);
  });

  it("may write on the page a sign-in he took control for opens in the kept profile", async () => {
    const h = harness({
      signIns: new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000),
      now: () => 1_000,
    });
    await h.browsers.forTask("t1").navigate({ url: URL });
    const handle = { session: h.browsers.session, generation: 1 };
    await h.browsers.requestHelp("t1", {
      site: "docs.example",
      reason: "The page needs your sign-in",
      after: "read the page",
      signIn: true,
    });
    expect(await h.browsers.takeControl("t1", handle)).toEqual({ ok: true });
    const signInPage = h.pages.at(-1) as FakePage;
    expect(signInPage).not.toBe(h.pages[0]);
    expect(signInPage.copies).toBe(true);
  });
});

describe('a copy for a window on another computer (docs/task-browser.md, "Copy")', () => {
  it("asks the page for its copy and answers it when the captain's window is elsewhere", async () => {
    const { browsers, page, handle } = await open();
    browsers.captainAt("t1", false);
    await browsers.takeControl("t1", handle);
    page.inputAnswer = { copied: "the words he copied" };
    const copy = {
      kind: "key",
      type: "down",
      key: "c",
      code: "KeyC",
      keyCode: 67,
      modifiers: 4,
      command: "copy",
    } as const;
    expect(await browsers.captainInput("t1", copy)).toEqual({
      ok: true,
      copied: "the words he copied",
    });
    expect(page.carried).toEqual([true]);
  });

  it("leaves the copy on this computer's clipboard when his window is here", async () => {
    const { browsers, page, handle } = await open();
    browsers.captainAt("t1", true);
    await browsers.takeControl("t1", handle);
    await browsers.captainInput("t1", {
      kind: "pointer",
      type: "up",
      x: 10,
      y: 10,
      button: "left",
      clickCount: 1,
      modifiers: 0,
    });
    expect(page.carried).toEqual([false]);
  });

  // The goal: text copied in a task's browser on Linux reaches the desktop clipboard.
  it("asks a window here for its copy when the work draws on a display of its own", async () => {
    setWorkDisplay({ display: ":1", session: { DISPLAY: ":0" } });
    onTestFinished(() => setWorkDisplay(undefined));
    const { browsers, page, handle } = await open();
    browsers.captainAt("t1", true);
    await browsers.takeControl("t1", handle);
    page.inputAnswer = { copied: "PAGE-KEY" };
    expect(
      await browsers.captainInput("t1", {
        kind: "key",
        type: "down",
        key: "c",
        code: "KeyC",
        keyCode: 67,
        modifiers: 2,
        command: "copy",
      }),
    ).toEqual({ ok: true, copied: "PAGE-KEY" });
    expect(page.carried).toEqual([true]);
  });

  it("answers a right click the page left to the browser, so the view shows its own menu", async () => {
    const { browsers, page, handle } = await open();
    await browsers.takeControl("t1", handle);
    page.inputAnswer = { menu: true };
    expect(
      await browsers.captainInput("t1", {
        kind: "pointer",
        type: "up",
        x: 10,
        y: 10,
        button: "right",
        clickCount: 1,
        modifiers: 0,
      }),
    ).toEqual({ ok: true, menu: true });
  });
});
