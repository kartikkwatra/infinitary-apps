import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ArrivingHeldError } from "../../src/core/homeMove/arrivingHeld";
import type { Arriving, StartHold } from "../../src/core/homeMove/arrivingState";
import { openDatabase } from "../../src/core/storage/db";
import { RUN_WORDS } from "../../src/main/runCommand";
import { scratchDir } from "../helpers/scratchDirs";
import { endCommands, run, runEnv } from "./commandRun";
import { MACBOOK } from "./homeMoveFixtures";
import { launchApp } from "./launch";
import { windowShot } from "./pictures";
import { writeArriving } from "./setAsideFixtures";

// Outside issue #2774: Infinitary opened on the computer a move was being placed on, or taken back
// from, started a second first mate there and stopped the work service that had to finish, so what
// was written to it was lost. It starts none, and says what is going on and which file holds it up
// (docs/devices.md, "The app while a move is placed").
const MOVE = "6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c";

test.afterEach(() => endCommands());

test("the app opened while a move is placed or taken back starts no first mate and says why, in its window and its run", async () => {
  test.setTimeout(120_000);
  const home = scratchDir("inf-move-undo-");
  openDatabase(home).close();
  const placed = readFileSync(join(home, "firstmate.db"));
  // A program's own file deep in a project: the longest kind of path a window names.
  const held = join(
    home,
    "fleet",
    "notes & plans",
    "node_modules",
    ".pnpm",
    "better-sqlite3@13.0.3_patch_hash=986504d702bad449e1319c1d1badd7afaa3d7b0c7e2f4b519d0c6e8a7b5f3d21",
    "node_modules",
    "better-sqlite3",
    "build",
    "Release",
    "better_sqlite3.node",
  );
  const arriving: Arriving = { aside: true, homeNumber: 1, clones: [], guarded: true };
  const holds: [StartHold, Arriving][] = [
    [{ doing: "placing" }, arriving],
    [
      { doing: "undoing", held },
      { ...arriving, undoing: true, written: true, held },
    ],
  ];
  for (const [hold, state] of holds) {
    const file = writeArriving(home, MOVE, state);
    const mark = readFileSync(file, "utf8");
    const { refusal } = new ArrivingHeldError(hold);
    const app = await launchApp({ userDataDir: home, env: MACBOOK, shell: false });
    try {
      await expect(app.page.getByRole("heading", { name: refusal.title })).toBeVisible();
      await expect(app.page.getByRole("main")).toContainText(refusal.message);
      await expect(app.page.getByRole("main")).toContainText(refusal.next);
      expect(await app.page.evaluate(() => typeof window.infinitary)).toBe("undefined");
      await expect
        .poll(() =>
          app.page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
        )
        .toBe(0);
      await windowShot(app.page, test.info().outputPath(`${hold.doing}.png`));
    } finally {
      await app.close();
    }

    const ran = run(await runEnv(home));
    expect(await ran.exited, ran.error()).toBe(1);
    for (const line of RUN_WORDS.refusal(refusal)) expect(ran.error()).toContain(line);
    // The move is the work service's to settle: a start touches neither its mark nor what it placed.
    expect(readFileSync(file, "utf8")).toBe(mark);
    expect(readFileSync(join(home, "firstmate.db"))).toEqual(placed);
  }
});
