import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import {
  CARD_FILE_WORDS,
  cardFileOriginWords,
  cardFileSavedWords,
} from "../../src/renderer/src/cards/cardFileWords";
import { scratchDir } from "../helpers/scratchDirs";
import { baseEnv } from "../helpers/standInGh";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import {
  MERGE_CARD_FILES_MARKER,
  MERGE_CARD_FILES_TITLE,
  METER_CHARTS,
  METER_GUIDE,
  mergeCardFiles,
} from "./scenarios/mergeCardFiles";
import { shownCard, stageAtRest } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * INF-7850, the captain's "Also files made from it, such as a render": a
 * merge card offers the change's own files as Save rows from its saved
 * story. A file in the change comes from the version on offer, and a file
 * made from a version says whether it was this one or an earlier one
 * (docs/forge.md, "Files on a merge card").
 *
 * Its data is a disposable local project and the scripted crewmate in
 * `scenarios/mergeCardFiles.ts`. Its completion signals are the card's file
 * rows and the saved files in this computer's Downloads, inside the scratch
 * home. It shares no sign-in, account or folder with another journey.
 */
test("a merge card offers the change's file and the files made from it, each marked with its version", async () => {
  test.setTimeout(3 * 60_000);
  const userDataDir = scratchDir("infinitary-merge-card-files-");
  const dir = join(userDataDir, "meterlab");
  // The seed's git reads none of this computer's settings: no system, global or inherited -c ones.
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" });
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "--allow-empty", "-m", "chore: seed the meter");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: dir,
    name: "meterlab",
    setupKind: "init",
    origin: null,
    runsOn: null,
    delivery: "local-only",
    autonomy: false,
    rigor: "quick",
    addedAt: 1,
  });
  db.close();
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [mergeCardFiles],
    userDataDir,
  });
  try {
    const { app, page, homeDir } = launched;
    await resizeWindow(app, page, { width: 1280, height: 720 });
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    expect(downloads.startsWith(homeDir), downloads).toBe(true);
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} meterlab ${MERGE_CARD_FILES_MARKER}`);
    await input.press("Enter");
    const card = shownCard(page, MERGE_CARD_FILES_TITLE);
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(cardBody(page, MERGE_CARD_FILES_TITLE).locator("body")).toBeVisible();

    // The story's words scroll at this window, so the three files fold to
    // one row that names them (#627) until Show all opens them.
    const strip = card.locator("[data-card-files]");
    await expect(strip).toHaveAttribute("data-card-files", /^(named|folded)$/);
    await pressKey(strip.getByRole("button", { name: CARD_FILE_WORDS.showAll }), "Enter");
    const rows = card.locator("[data-card-file]");
    await expect(rows).toHaveCount(3);
    const row = (name: string) => rows.filter({ hasText: name });
    const guide = row("meter-guide.md");
    const chart = row(METER_CHARTS.current.name);
    const earlier = row(METER_CHARTS.earlier.name);
    for (const [shown, origin] of [
      [guide, "change"],
      [chart, "made"],
      [earlier, "earlier"],
    ] as const) {
      const words = shown.locator("[data-card-file-origin]");
      await expect(words).toHaveAttribute("data-card-file-origin", origin);
      await expect(words).toContainText(cardFileOriginWords(origin));
    }
    const evidence =
      test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
    if (evidence) {
      await stageAtRest(page);
      await regionShot(card, join(evidence, "merge-card-files.png"));
      await heroShot(app, page, {
        region: card.locator("[data-card-files]"),
        name: "merge-card-files",
      });
    }
    // Nothing reaches Downloads until the captain presses Save.
    expect(existsSync(join(downloads, "meter-guide.md"))).toBe(false);

    await pressKey(guide.getByRole("button"), "Enter");
    await expect(guide).toContainText(cardFileSavedWords("meter-guide.md"));
    expect(readFileSync(join(downloads, "meter-guide.md"), "utf8")).toBe(METER_GUIDE.second);
    await pressKey(earlier.getByRole("button"), "Enter");
    await expect(earlier).toContainText(cardFileSavedWords(METER_CHARTS.earlier.name));
    expect(readFileSync(join(downloads, METER_CHARTS.earlier.name), "utf8")).toBe(
      METER_CHARTS.earlier.text,
    );
  } finally {
    await launched.close();
  }
});
