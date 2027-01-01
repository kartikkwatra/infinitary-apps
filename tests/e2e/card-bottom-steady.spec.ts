import { type ElectronApplication, expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { Card } from "../../src/shared/cards";
import { scratchDir } from "../helpers/scratchDirs";
import { bodyIn } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { MOCK_RISK } from "./mockCardFields";
import { showCard } from "./stack";

/**
 * The bug: a maximized card's bottom section changed height on every painted
 * frame. Its facts strip asked for a width worked out from its own width, so
 * beside the buttons it never settled. Each minute's words are another width,
 * so a run of minutes covers the fractions a screen can round.
 */
const TITLE = "Search filters stay after a reload";
const MINUTES = Array.from({ length: 30 }, (_, i) => i + 1);
const fact = (name: string, words: string) =>
  `<span class="inf-foot-state" data-fact="${name}" data-level="ok"><span class="inf-foot-k">${name}</span> <span class="inf-foot-v">${words}</span></span>`;
const card = (minutes: number): Card => ({
  id: "card-steady",
  taskId: "steady",
  author: "crewmate",
  priority: 30,
  title: TITLE,
  meta: "Search",
  actions: [],
  risk: { declared: MOCK_RISK },
  status: "ready",
  createdAt: 1_798_000_000_000,
  body: `<p>The filters stay as they were.</p><div class="inf-facts" data-facts><p class="inf-foot-line"><span class="inf-foot-states">${fact(
    "Checks",
    `passed · ${minutes}m ago`,
  )}${fact("Review", "passed")}${fact("Rigor", "careful")}</span></p></div>`,
});

/** The window shows this card alone: the core, whose record holds no pull request for it, would write its strip away. */
const hold = (app: ElectronApplication, shown: Card) =>
  app.evaluate(({ BrowserWindow }, shown) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!contents) throw new Error("The app has no window");
    const held = globalThis as {
      heldCard?: unknown;
      send?: (channel: string, ...args: unknown[]) => void;
    };
    if (!held.send) {
      const send = contents.send.bind(contents);
      held.send = send;
      contents.send = (channel: string, ...args: unknown[]) =>
        channel === "inf:cards" ? send(channel, [held.heldCard]) : send(channel, ...args);
    }
    held.heldCard = shown;
    held.send("inf:cards", [shown]);
  }, shown as never);

test("a maximized card's bottom keeps one height while its facts stand beside its buttons", async () => {
  test.setTimeout(300_000);
  const userDataDir = scratchDir("infinitary-card-bottom-");
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db }), { id: "steady", title: "Search", status: "completed" });
    new CardStore(db).upsert(card(1));
  } finally {
    db.close();
  }
  const { app, page, close } = await launchApp({
    userDataDir,
    withMockProvider: true,
    deviceScaleFactor: 2,
  });
  try {
    await showCard(page, TITLE);
    await resizeWindow(app, page, { width: 1482, height: 915 });
    await page.getByRole("button", { name: "Maximize card", exact: true }).click();
    const shown = page.locator('[data-card-layer] [data-stage-entry="shown"]');
    const strip = bodyIn(shown.locator("[data-card-facts]")).locator("[data-facts]");
    const moving: string[] = [];
    for (const size of [100, 110, 125] as const) {
      await page.evaluate(async (size) => {
        const { appearance } = await window.infinitary.settings.getPreferences();
        await window.infinitary.settings.setAppearance({ ...appearance, size });
      }, size);
      const across = new Set<number>();
      for (const minutes of MINUTES) {
        await hold(app, card(minutes));
        await expect(strip).toContainText(`${minutes}m ago`);
        const read = await shown.evaluate(async (stage) => {
          const box = (selector: string) => {
            const part = stage.querySelector(selector);
            if (!part) throw new Error(`The shown card has no ${selector}`);
            return part.getBoundingClientRect();
          };
          const heights = new Set<number>();
          let beside = true;
          // Twenty painted frames for the new width to arrive and settle, then ten that must all read the same: the bug moved every frame.
          for (let i = 0; i < 30; i++) {
            await new Promise((painted) => requestAnimationFrame(painted));
            if (i < 20) continue;
            heights.add(Math.round(box("[data-card-actions]").height * 10) / 10);
            beside &&= box("[data-card-facts]").right <= box("[data-card-buttons]").left + 1;
          }
          return { heights: [...heights], beside };
        });
        await expect(strip).toContainText(`${minutes}m ago`);
        expect(read.beside, "the facts stand beside the buttons").toBe(true);
        if (read.heights.length > 1)
          moving.push(`${size}%, ${minutes}m ago: ${read.heights.join(" and ")} px`);
        for (const height of read.heights) across.add(height);
      }
      // A steady line whose end has wrapped out of sight stands shorter than the same line shown whole.
      if (across.size > 1)
        moving.push(`${size}%, across the minutes: ${[...across].join(" and ")} px`);
    }
    expect(moving).toEqual([]);
  } finally {
    await close();
  }
});
