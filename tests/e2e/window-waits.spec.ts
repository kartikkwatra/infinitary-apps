import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { slowLink } from "../helpers/slowLink";
import { joinAsView } from "./joinView";
import { launchApp } from "./launch";
import { cardLeave, showCard, shownCard, stageAtRest } from "./stack";
import { inReach } from "./twoComputers";

/**
 * A window that controls another computer's first mate records its own slow
 * waits (docs/freeze-recorder.md, "A window's own waits"). The person's ask,
 * after such a window stuck for more than a minute and kept nothing to say
 * why: "why it took so long to load? ... that needs some investigation by
 * itself".
 *
 * Two apps on this computer, each with its own data; the second controls the
 * first mate on the first through a link this journey slows.
 *
 * Promised result: a click behind a long card list, a held page and a held
 * main process each leave one line that says so, none holds a card's words,
 * a path or an address, and the first mate's own computer keeps no such
 * record. Data: one note with a long body and two short ones. Completion signal:
 * the line's `ended`. Platform prerequisites: none beyond a desktop. Shared
 * resources: none.
 */

const CHARTS = "The harbour charts";
const TIDES = "The tide tables are in";
const BUOYS = "The buoys are painted";
const HOME = "Harbour desk";
const VIEW = "Chart table";
const WORDS = "Sounded the next mile of the channel and noted the depth at each buoy.";
const FAST = 256 * 1024 * 1024;
/** The long card takes about five seconds at this rate. */
const SLOW = 60_000;
const LONG_BODY = `<p>${WORDS}</p>`.repeat(4_000);
const LONG_BYTES = Buffer.byteLength(LONG_BODY);
const HELD_MS = 3_500;

type Line = {
  wait: "answer" | "main" | "page";
  channel?: string;
  at: string;
  ms: number;
  bytes?: number;
  frame?: { kind: string; channel?: string; bytes: number };
  ended?: string;
};

function seed(dir: string): void {
  const db = openDatabase(dir);
  try {
    const store = new CardStore(db);
    for (const [index, { id, title, body }] of [
      { id: "charts", title: CHARTS, body: LONG_BODY },
      { id: "tides", title: TIDES, body: `<p>${WORDS}</p>` },
      { id: "buoys", title: BUOYS, body: `<p>${WORDS}</p>` },
    ].entries())
      store.upsert({
        id,
        author: "firstmate",
        meta: "firstmate",
        title,
        priority: 20,
        status: "ready",
        createdAt: Date.now() + index,
        body,
        actions: [],
      });
  } finally {
    db.close();
  }
}

/** Holds the page's own thread, as a long drawing would. */
const holdPage = (page: Page, held = HELD_MS) =>
  page.evaluate((ms) => {
    const end = performance.now() + ms;
    while (performance.now() < end);
  }, held);

test("a window controlling another computer's first mate records its long waits, and nothing private", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-window-waits-");
  seed(userDataDir);
  const home = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: HOME },
  });
  let link: Awaited<ReturnType<typeof slowLink>> | undefined;
  let view: Awaited<ReturnType<typeof joinAsView>> | undefined;
  try {
    let homeAt = "";
    view = await joinAsView(home, { INFINITARY_DEVICE_NAME: VIEW }, async (at) => {
      homeAt = at;
      link = await slowLink(at, FAST);
      return link.at;
    });
    const { app, page, userDataDir: viewDataDir } = view;
    const between = link as unknown as Awaited<ReturnType<typeof slowLink>>;
    const path = join(viewDataDir, "window-waits.jsonl");
    const lines = (): Line[] =>
      existsSync(path)
        ? readFileSync(path, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [];
    /** The lines of `wait` that began in or after `from`, once `count` of them have ended. */
    const endedSince = async (from: number, wait: Line["wait"], channel?: string) => {
      const mine = () =>
        lines().filter(
          (line) =>
            line.wait === wait &&
            Date.parse(line.at) >= from &&
            (channel === undefined || line.channel === channel),
        );
      const ended = () => (mine().at(-1)?.ended ? "ended" : lines());
      await expect.poll(ended, { timeout: 60_000 }).toBe("ended");
      return mine();
    };

    await test.step("a click behind a long card list leaves one line naming both, and the same click on a quick link none", async () => {
      const from = Date.now();
      await showCard(page, BUOYS);
      await stageAtRest(page);
      await cardLeave(page).click();
      await expect
        .poll(() =>
          home.page.evaluate(async () => {
            const cards = await window.infinitary.cards.list();
            return cards.some((card) => card.id === "buoys" && !card.minimized);
          }),
        )
        .toBe(false);
      await showCard(page, TIDES);
      await stageAtRest(page);
      const slowed = Date.now();
      between.slowTo(SLOW);
      // The first mate's own window moves the long card, so its words are sent to this one again.
      // Its window hears the list as the link is sent it, a moment after the move is answered.
      await home.page.evaluate(async () => {
        const listed = new Promise<void>((resolve) => {
          const stop = window.infinitary.cards.onCards((cards) => {
            if (!cards.find((card) => card.id === "charts")?.minimized) return;
            stop();
            resolve();
          });
        });
        await window.infinitary.cards.minimize("charts", true);
        await listed;
      });
      await cardLeave(page).click();
      await expect(shownCard(page, TIDES)).toHaveCount(0);
      const [line, ...more] = await endedSince(from, "answer", "inf:cards:close");
      between.slowTo(FAST);
      expect(more).toEqual([]);
      expect(Date.parse(line?.at ?? "")).toBeGreaterThanOrEqual(slowed);
      expect(line).toMatchObject({
        ended: "answered",
        frame: { kind: "push", channel: expect.stringMatching(/^inf:cards/) },
      });
      expect(line?.ms).toBeGreaterThan(2_000);
      const ahead = line?.frame;
      expect(ahead?.bytes).toBeGreaterThan(LONG_BYTES);
      expect(line?.bytes).toBeGreaterThan(SLOW);
    });

    let holds = 0;
    await test.step("a held page leaves one line, and one held for half a second none", async () => {
      await inReach(page);
      holds = Date.now() - 1_000;
      await holdPage(page, 500);
      const from = Date.now();
      await holdPage(page);
      const held = await endedSince(holds, "page");
      expect(Date.parse(held[0]?.at ?? "")).toBeGreaterThanOrEqual(from - 1_000);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ ended: "answered" });
      expect(held[0]?.ms).toBeGreaterThan(HELD_MS - 1_000);
    });

    await test.step("a held main process has its line before it runs again", async () => {
      const from = Date.now();
      const held = app.evaluate((_electron, ms) => {
        const end = performance.now() + ms;
        while (performance.now() < end);
        return Date.now();
      }, HELD_MS);
      const during = () =>
        lines().find((line) => line.wait === "main" && Date.parse(line.at) >= from - 1_000);
      await expect.poll(during, { intervals: [50] }).toBeTruthy();
      const early = during();
      expect(early).not.toHaveProperty("ended");
      await held;
      const ended = await endedSince(from - 1_000, "main");
      expect(ended).toHaveLength(1);
      expect(ended[0]).toMatchObject({ ended: "answered" });
      expect(ended[0]?.ms).toBeGreaterThan(HELD_MS - 1_000);
    });

    await test.step("no line holds a card's words, a path or an address", () => {
      const text = readFileSync(path, "utf8");
      for (const kept of [CHARTS, TIDES, BUOYS, WORDS, "charts", "tides", "buoys"])
        expect(text).not.toContain(kept);
      for (const kept of [userDataDir, viewDataDir, homeAt, between.at, HOME, VIEW])
        expect(text).not.toContain(kept);
    });

    await test.step("the first mate's own computer keeps no such record", async () => {
      await holdPage(home.page);
      expect(existsSync(join(userDataDir, "window-waits.jsonl"))).toBe(false);
    });

    // Read last, since a line blaming the wrong one would come only after the hold ended.
    await test.step("neither hold is blamed on the other", () => {
      const held = lines().filter((line) => line.wait !== "answer" && Date.parse(line.at) >= holds);
      expect(held.map((line) => line.wait)).toEqual(["page", "main"]);
    });
  } finally {
    await view?.close();
    await link?.close();
    await home.close();
  }
});
