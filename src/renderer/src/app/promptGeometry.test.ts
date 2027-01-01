import { describe, expect, it } from "vitest";
import {
  lastTurnRise,
  MATE_FRAME,
  PROMPT_FLOOR,
  PROMPT_HEIGHT,
  promptShellMax,
  STAGE_LIFT,
  stageYieldLane,
} from "./promptGeometry";

function edges(height: number, shell: number) {
  const rise = shell - PROMPT_HEIGHT;
  // The stage's centre (`STAGE_TOP`) drops by half of the 96 px of air the
  // floor no longer takes, and of how far a card reaches into its own.
  const drop = (96 - PROMPT_FLOOR + stageYieldLane(height)) / 2;
  return {
    frameBottom: height / 2 - STAGE_LIFT + drop - rise / 2 + MATE_FRAME / 2,
    shellTop: height - PROMPT_FLOOR - shell,
  };
}

describe("promptShellMax", () => {
  it("lets the shell grow exactly to the Firstmate's frame and no further", () => {
    for (const height of [640, 800, 1080]) {
      const max = promptShellMax(height);
      const at = edges(height, max);
      expect(at.shellTop).toBeCloseTo(at.frameBottom);
      const past = edges(height, max + 1);
      expect(past.shellTop).toBeLessThan(past.frameBottom);
    }
  });

  it("leaves room for eight lines at 800 and about seven at the 640 minimum", () => {
    const line = 16 * 1.55;
    // The multi-line shell's chrome: border, the text row's padding, the foot row.
    const chrome = 2 + 24 + 40;
    expect(Math.floor((promptShellMax(800) - chrome) / line)).toBeGreaterThanOrEqual(8);
    expect(Math.floor((promptShellMax(640) - chrome) / line)).toBe(7);
  });
});

// The captain's ask: no more than 12 px between the card arrows and
// the message box, with the last message and its reply 6 px under the arrows.
describe("lastTurnRise", () => {
  it("takes from the card all of the newest round and its gap but those 6 px", () => {
    expect(lastTurnRise([])).toBe(0);
    // One 44 px round and the 10 px under it.
    expect(lastTurnRise([44])).toBe(48);
  });
});
