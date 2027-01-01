import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ARRIVING_FILE } from "../homeMove/arrivingState";
import { HOME_ARRIVING_DIR } from "../homeMove/record";
import { readTakeOverAnswer, TAKE_OVER_ANSWER, TakeOverHere, writeTakeOverAsk } from "./takeOver";
import { TAKE_OVER_WORDS } from "./words";

/**
 * Outside issue #2774: how far an undo went is kept in the move's folder
 * alone, so a takeover a restart cut short, whose undo a held file stops,
 * is answered and keeps that folder for the undo to go on with
 * (docs/devices.md, "The app while a move is placed").
 */
it.each([
  { undo: "waits for a held file", waits: true },
  { undo: "is done", waits: false },
])(
  "answers a takeover a restart cut short whose undo $undo, its folder kept: $waits",
  async (way) => {
    const workDir = scratchDir("infinitary-take-over-undoing-");
    const id = "0b9a8c7d-6e5f-4a3b-8c1d-3c2b1a098f7e";
    const move = join(workDir, HOME_ARRIVING_DIR, id);
    mkdirSync(join(move, "files"), { recursive: true });
    if (way.waits) writeFileSync(join(move, ARRIVING_FILE), "{}\n");
    writeTakeOverAsk(workDir, { version: 1, id, at: Date.now() });
    writeFileSync(
      join(workDir, TAKE_OVER_ANSWER),
      `${JSON.stringify({ version: 1, id, state: "running", text: TAKE_OVER_WORDS.running })}\n`,
    );
    const here = new TakeOverHere({
      workDir,
      own: async () => ({ deviceId: "one", name: "Mac mini" }),
      homeNumber: () => 1,
      inReach: () => false,
      firstMateHere: async () => false,
      filesOf: (asked) => join(workDir, HOME_ARRIVING_DIR, asked, "files"),
      arrive: async () => ({ addresses: [] }),
      recover: async () => null,
      started: () => {},
      log: () => {},
    });
    onTestFinished(() => here.dispose());
    here.start();
    await vi.waitFor(() =>
      expect(readTakeOverAnswer(workDir)).toMatchObject({
        id,
        state: "refused",
        text: TAKE_OVER_WORDS.cutShort,
      }),
    );
    expect(existsSync(move)).toBe(way.waits);
  },
);
