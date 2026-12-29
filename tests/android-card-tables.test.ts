import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Browser, chromium, type Frame, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { commandChromiumOptions } from "./helpers/browserChromiumTemp";

/**
 * The Android app's table drawing (`card-tables.js`; docs/android.md, "Home"), run as the app starts it: in every frame
 * of the app's own card page, drawn by the card runtime the Android app ships, at the body width of a 360 dp phone. The intent is the captain's ask that a
 * card's table reads on a Galaxy S23 without words broken into pieces, drawn as the approved plan chose, and the
 * captain's later word that the redrawn text must not sit tight against the left and right edges.
 */
const SCRIPT = readFileSync("android/app/src/main/assets/card-tables.js", "utf8");
// The page's two files, the words before the runtime that reads them as it loads (`PhoneCardPage.kt`).
const PAGE_FILES = ["CardCatalog.generated.js", "CardHost.generated.js"].map((name) => ({
  name,
  body: readFileSync(`android/app/src/main/assets/cards/${name}`, "utf8"),
}));
const ORIGIN = "https://card.test";
const PAGE = `<!doctype html><style>body{margin:0}iframe{width:100%;border:0}</style><script>window.webkit={messageHandlers:{cardHost:{
  postMessage:async(message)=>message.type==="hash"?await window.hashScripts(message.scripts):null}}}</script>
  ${PAGE_FILES.map(({ name }) => `<script src="/${name}"></script>`).join("")}<body></body>`;

// The style a real card wrote for its comparison table, which broke words into pieces of one to three letters.
const AUTHOR_STYLE = `<style>.cmp{width:100%;border-collapse:collapse;table-layout:fixed}.cmp th,.cmp td{text-align:left;
  vertical-align:top;padding:8px 10px;overflow-wrap:anywhere}.cmp th:first-child{width:15%}.cmp tr>:nth-child(4){width:14%}</style>`;

// docs/android.md, "Approved exceptions" and "The emulator tiers".
const WORDY = `${AUTHOR_STYLE}<table class="cmp"><thead><tr><th>Feature</th><th>iPhone</th><th>Android</th><th>Where</th></tr></thead>
  <tbody><tr><td>Widget</td><td>The Home Screen widget, with waiting and working totals and up to four waiting cards.</td>
  <td>A home screen widget in Jetpack Glance that shows the same record with the same links.</td><td>Appearance settings</td></tr>
  </tbody></table>`;
const SHORT = `<table><tr><th>Shape</th><th>Memory</th><th>Screen</th><th>Meant to hold on a phone</th></tr>
  <tr><td>phone-low</td><td>4 GB</td><td>720 by 1600</td><td>Lean or better</td></tr>
  <tr><td>phone-high</td><td>8 GB</td><td>1440 by 3120</td><td>Full</td></tr></table>`;
const FITTING = `<table><tr><th>Shape</th><th>Memory</th></tr><tr><td>phone-mid</td><td>6 GB</td></tr></table>`;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch(commandChromiumOptions({}));
}, 30_000);
afterAll(async () => {
  await browser.close();
});

async function card(body: string): Promise<{ page: Page; frame: Frame }> {
  const page = await browser.newPage({ viewport: { width: 304, height: 900 } });
  await page.exposeFunction("hashScripts", (scripts: string[]) =>
    scripts.map((script) => `sha256-${createHash("sha256").update(script).digest("base64")}`),
  );
  await page.addInitScript(SCRIPT);
  await page.route(`${ORIGIN}/**`, (route) => {
    const file = PAGE_FILES.find(({ name }) => route.request().url() === `${ORIGIN}/${name}`);
    return file
      ? route.fulfill({ contentType: "text/javascript; charset=utf-8", body: file.body })
      : route.fulfill({ contentType: "text/html; charset=utf-8", body: PAGE });
  });
  await page.goto(`${ORIGIN}/`);
  const input = JSON.stringify({
    body,
    theme: "light",
    textScale: 17 / 14,
    language: "en",
    readOnly: false,
    fill: [],
    actions: [],
    width: "wide",
    keys: [],
    marks: [],
  });
  await page.evaluate(`window.phoneCard.mount(${input})`);
  await page.frameLocator("iframe").locator("table").first().waitFor();
  const frame = page.frames()[1] as Frame;
  // The runtime reports the body's height to native code, which this page stands in for.
  await page.locator("iframe").evaluate((element) => {
    element.style.height = "880px";
  });
  await frame.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  return { page, frame };
}

const brokenWords = (frame: Frame) =>
  frame.evaluate(() => {
    const broken: string[] = [];
    const range = document.createRange();
    const texts = document.createTreeWalker(
      document.querySelector("table") as Node,
      NodeFilter.SHOW_TEXT,
    );
    while (texts.nextNode()) {
      for (const word of (texts.currentNode.textContent ?? "").matchAll(/[\p{L}\p{N}]{2,}/gu)) {
        range.setStart(texts.currentNode, word.index);
        range.setEnd(texts.currentNode, word.index + word[0].length);
        const lines = new Set(
          [...range.getClientRects()]
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        );
        if (lines.size > 1) broken.push(word[0]);
      }
    }
    return broken;
  });

/** How far each cell's words stay from the table's left and right edges, in CSS pixels. */
const margins = (frame: Frame, selector: string) =>
  frame.locator(selector).evaluateAll((cells) =>
    cells.map((cell) => {
      const table = (cell.closest("table") as Element).getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(cell);
      const words = range.getBoundingClientRect();
      return { left: words.left - table.left, right: table.right - words.right };
    }),
  );

const boxes = (frame: Frame, selector: string) =>
  frame.locator(selector).evaluateAll((cells) =>
    cells.map((cell) => {
      const { x, y, width } = cell.getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width) };
    }),
  );

test("a wordy table becomes a block per row, each value under its column's name, with no word broken", async () => {
  const { page, frame } = await card(WORDY);

  expect(await brokenWords(frame)).toEqual([]);
  const [first, ...values] = await boxes(frame, "tbody td");
  expect(values.map((value) => value.x)).toEqual([first?.x, first?.x, first?.x]);
  expect(
    values.every((value, i) => value.y > (i ? (values[i - 1]?.y ?? 0) : (first?.y ?? 0))),
  ).toBe(true);
  await expect
    .poll(() =>
      frame
        .locator("tbody td")
        .evaluateAll((cells) =>
          cells.slice(1).map((cell) => getComputedStyle(cell, "::before").content),
        ),
    )
    .toEqual(['"iPhone"', '"Android"', '"Where"']);
  expect(await frame.locator("thead tr").isVisible()).toBe(false);
  for (const { left, right } of await margins(frame, "tbody td")) {
    expect(left).toBeGreaterThanOrEqual(10);
    expect(right).toBeGreaterThanOrEqual(10);
  }
  await page.close();
});

test("a short wide table scrolls sideways while its first column stays in place", async () => {
  const { page, frame } = await card(SHORT);
  const table = frame.locator("table");
  const before = await boxes(frame, "tr > :first-child");
  const [last] = await boxes(frame, "tr:first-child > :last-child");
  for (const { left } of await margins(frame, "tr > :first-child")) {
    expect(left).toBeGreaterThanOrEqual(10);
  }

  await table.evaluate((element) => element.scrollBy({ left: 1_000 }));

  expect(await brokenWords(frame)).toEqual([]);
  expect(await table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  expect(await boxes(frame, "tr > :first-child")).toEqual(before);
  expect((await boxes(frame, "tr:first-child > :last-child"))[0]?.x).toBeLessThan(last?.x ?? 0);
  await page.close();
});

test("a table that fits is drawn as the card wrote it", async () => {
  const { page, frame } = await card(FITTING);

  const marks = await frame
    .locator("table")
    .evaluate((table) =>
      [table, ...table.querySelectorAll("*")]
        .flatMap((part) => part.getAttributeNames())
        .filter((name) => name.startsWith("data-inf-phone-")),
    );
  expect(marks).toEqual([]);
  const [left, right] = await boxes(frame, "tr:first-child > *");
  expect(right?.y).toBe(left?.y);
  await page.close();
});

test("a playable preview's table is left to the preview", async () => {
  const { page, frame } = await card(`${WORDY}<script></script>`);

  expect(await brokenWords(frame)).not.toEqual([]);
  expect(await frame.locator("thead tr").isVisible()).toBe(true);
  await page.close();
});
