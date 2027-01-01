import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import {
  type FakePage,
  flush,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import { REF_PATTERN } from "./outline";
import { type PagePicture, wantsOf } from "./pagePictures";

/**
 * Several views on one task's browser (docs/task-browser.md, "The view" and
 * "Pictures for a small view"): one page serves every watch, each view gets
 * the pictures it asked for, and the room a maximized view gives the page is
 * that view's alone. Against the stand-in host
 * (tests/helpers/taskBrowserStandIn.ts), whose page records each stream and
 * resize it is asked for.
 */

const ROOM = { width: 1600, height: 900 };
const CHECK_SIZE = { width: 1280, height: 800 };

async function watched() {
  const h = harness();
  const browser = h.browsers.forTask("t1");
  const opened = await browser.navigate({ url: "http://localhost:5173/" });
  return { ...h, browser, opened, page: h.pages[0] as FakePage };
}

/** A view that writes down each picture it gets, and whether it came paced. */
function view() {
  const seen: string[] = [];
  const sink = (picture: PagePicture, paced?: true) => {
    seen.push(paced ? `paced ${picture.data}` : picture.data);
  };
  return { seen, sink };
}

describe("one page serves every view that watches it", () => {
  it("streams the page once, as it comes to a window and paced to a phone", async () => {
    const { browsers, page } = await watched();
    const mac = view();
    const phone = view();
    browsers.watch("t1", mac.sink);
    browsers.watch("t1", phone.sink, wantsOf({ everyMs: 150 }));
    expect(page.effects.filter((effect) => effect === "watch")).toHaveLength(1);
    page.paint("first");
    await flush();
    expect(mac.seen).toEqual(["first"]);
    expect(phone.seen).toEqual(["paced first"]);
  });

  it("sends a phone the page as it is when it starts watching a page that rests", async () => {
    const { browsers, page } = await watched();
    browsers.watch("t1", view().sink);
    page.paint("resting");
    const phone = view();
    browsers.watch("t1", phone.sink, wantsOf({ everyMs: 150 }));
    await flush();
    expect(phone.seen).toEqual(["paced resting"]);
  });

  it("takes the new options of a view that asks again, in place of its last", async () => {
    const { browsers, page } = await watched();
    const phone = view();
    browsers.watch("t1", phone.sink);
    browsers.watch("t1", phone.sink, wantsOf({ everyMs: 150 }));
    page.paint("first");
    await flush();
    expect(phone.seen).toEqual(["paced first"]);
  });

  it("goes on for the views still watching as one goes, and starts again for one that comes back", async () => {
    const { browsers, page } = await watched();
    const one = view();
    const other = view();
    const goes = browsers.watch("t1", one.sink);
    const otherGoes = browsers.watch("t1", other.sink);
    goes();
    page.paint("still watched");
    expect(one.seen).toEqual([]);
    expect(other.seen).toEqual(["still watched"]);
    otherGoes();
    expect(page.effects.at(-1)).toBe("unwatch");
    browsers.watch("t1", one.sink);
    // A watch that ended once stays ended: hearing so again leaves the view's next one alone.
    goes();
    page.paint("back");
    expect(one.seen).toEqual(["back"]);
  });

  // docs/task-browser.md, "When nothing answers": the host checks when the first view starts watching.
  it("checks whether anything answers at the page for the first view alone", async () => {
    const probed: string[] = [];
    const { browsers } = harness({
      probe: async (host, port) => {
        probed.push(`${host}:${port}`);
        return "answered";
      },
    });
    await browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    probed.length = 0;
    const goes = browsers.watch("t1", view().sink);
    const otherGoes = browsers.watch("t1", view().sink);
    await flush();
    expect(probed).toEqual(["localhost:5173"]);
    goes();
    otherGoes();
    browsers.watch("t1", view().sink);
    await flush();
    expect(probed).toEqual(["localhost:5173", "localhost:5173"]);
  });
});

describe("the room a maximized view gives the page is that view's own", () => {
  it("stands until that view restores or goes, whatever another view asks or does", async () => {
    const { browsers, page } = await watched();
    const maximized = view();
    const other = view();
    const goes = browsers.watch("t1", maximized.sink);
    const otherGoes = browsers.watch("t1", other.sink);
    browsers.sizeView("t1", maximized.sink, ROOM);
    await flush();
    expect(page.size).toEqual(ROOM);
    browsers.sizeView("t1", other.sink, null);
    await flush();
    expect(page.size).toEqual(ROOM);
    otherGoes();
    await flush();
    expect(page.size).toEqual(ROOM);
    // One that no longer watches may ask nothing.
    browsers.sizeView("t1", other.sink, { width: 900, height: 700 });
    await flush();
    expect(page.size).toEqual(ROOM);
    goes();
    await flush();
    expect(page.size).toEqual(CHECK_SIZE);
  });

  it("lays out both of two pages, and asks for one size once", async () => {
    const { browsers, page } = await watched();
    const check = openPopup(page, "https://bank.example.net/verify") as FakePage;
    const { sink } = view();
    browsers.watch("t1", sink);
    browsers.sizeView("t1", sink, ROOM);
    await flush();
    browsers.sizeView("t1", sink, ROOM);
    await flush();
    for (const { effects } of [page, check])
      expect(effects.filter((effect) => effect.startsWith("resize"))).toEqual(["resize 1600x900"]);
  });

  it("leaves a stopped browser's page alone when its resize waited behind a click", async () => {
    const { browsers, browser, opened, page, pages } = await watched();
    const { sink } = view();
    browsers.watch("t1", sink);
    const found = deferred<void>();
    page.pendingBox = found.promise;
    const send = opened.text.match(new RegExp(`button "Send" \\[(${REF_PATTERN})\\]`))?.[1];
    const clicking = browser.act({ action: "click", ref: send as string });
    await flush();
    browsers.sizeView("t1", sink, ROOM);
    browsers.stopByCaptain("t1");
    found.resolve();
    await clicking;
    expect(await browsers.reopen("t1")).toEqual({ ok: true });
    await flush();
    expect(page.effects.some((effect) => effect.startsWith("resize"))).toBe(false);
    expect((pages[1] as FakePage).size).toEqual(ROOM);
  });
});
