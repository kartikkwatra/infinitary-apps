import { describe, expect, it } from "vitest";
import { DrawBeat } from "./drawBeat";

/**
 * The captain: "keep 60fps". INF-21934's approved plan caps the center
 * animation there, with the first mate and the crew on one even beat, while
 * dragging and zooming keep the display's rate.
 */

const SIXTIETH = 1000 / 60;

/** The refreshes, by index, a loop draws in over `seconds` on a display of `hz`. */
function drawnOn(hz: number, seconds: number): number[] {
  const beat = new DrawBeat();
  const drawn: number[] = [];
  for (let i = 0; i < hz * seconds; i++) if (beat.draws(5_000 + (i * 1000) / hz)) drawn.push(i);
  return drawn;
}

describe("the figures' beat", () => {
  it("draws every refresh at 60 Hz and every second one at 120 Hz", () => {
    expect(drawnOn(60, 1)).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(drawnOn(120, 1)).toEqual(Array.from({ length: 60 }, (_, i) => 2 * i));
  });

  it.each([75, 90, 100, 144, 165, 240])("averages 60 a second at %i Hz", (hz) => {
    expect(Math.abs(drawnOn(hz, 10).length - 600)).toBeLessThanOrEqual(1);
  });

  it("draws every refresh a drag asks for, then falls back to 60", () => {
    const beat = new DrawBeat();
    const refresh = (i: number) => beat.draws((i * 1000) / 120);
    refresh(0);
    const dragged = Array.from({ length: 24 }, (_, i) => {
      beat.ask();
      return refresh(i + 1);
    });
    expect(dragged).toEqual(new Array(24).fill(true));
    const after = Array.from({ length: 24 }, (_, i) => refresh(i + 25));
    expect(after.filter(Boolean)).toHaveLength(12);
  });

  // The rule, for a display whose refreshes come at uneven moments: over any
  // stretch of time the figures draw at most once a sixtieth of a second and
  // once more, a refresh a sixtieth or more after the last drawn one always
  // draws, and both loops hear one answer in one refresh. Checked over every
  // run of eight refreshes with these gaps between them, ms, from a 240 Hz
  // display's to a dropped frame's: 823,543 runs.
  it("holds 60 a second, stalls for nothing and gives both loops one answer", () => {
    const gaps = [4.2, 7, 8.33, 11.1, 13.4, 16.67, 34];
    const length = 7;
    const broken: string[] = [];
    for (let run = 0; run < gaps.length ** length && broken.length < 3; run++) {
      const beat = new DrawBeat();
      let now = 5_000;
      const drawn: number[] = [];
      const times: number[] = [];
      for (let i = 0, left = run; i <= length; i++) {
        const draws = beat.draws(now);
        if (beat.draws(now) !== draws) broken.push(`two answers at ${now} of run ${run}`);
        if (!draws && now - (drawn.at(-1) ?? 0) >= SIXTIETH) broken.push(`stalled, run ${run}`);
        if (draws) drawn.push(now);
        times.push(now);
        now += gaps[left % gaps.length] as number;
        left = Math.floor(left / gaps.length);
      }
      for (let a = 0; a < drawn.length; a++)
        for (let b = a + 1; b < drawn.length; b++) {
          const span = (drawn[b] as number) - (drawn[a] as number);
          if (b - a > span / SIXTIETH + 1) broken.push(`too often, run ${run}: ${times}`);
        }
    }
    expect(broken).toEqual([]);
  });
});
