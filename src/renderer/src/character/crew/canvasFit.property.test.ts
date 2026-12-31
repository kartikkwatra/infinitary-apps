import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seededRandom } from "../../../../../tests/helpers/seededRandom";
import { METEORS, type MeteorVariant } from "../meteors";
import { CanvasFit, drawnBox } from "./canvasFit";
import { ComputerOrbits } from "./computers";
import { type Layer, paintFrame, sceneBox } from "./crewCanvas";
import type { CrewColors } from "./crewmate";
import { CrewMeteors } from "./meteors";
import { CREW_FIT } from "./sceneFrame";
import { CrewSupernova } from "./supernova";
import { CrewWarp } from "./warp";

// The captain (INF-5726): crew can go anywhere and nothing is cut off. Since
// INF-21934's approved plan the crew canvases are only as large as what they
// draw, so the rule is held by the fit: whatever the crew do and whatever the
// first mate plays, every line, light and glow the painter puts down lies
// inside the canvases of its frame. The real model and the real painter run
// over made-up crews; a stand-in context notes how far each shape reaches.

const COLORS: CrewColors = {
  accent: [127, 220, 255],
  hot: [255, 162, 87],
  quiet: [148, 156, 168],
  bg: [5, 7, 13],
  boost: 1.15,
};

/** Ink too faint to change an 8-bit pixel is none. */
const FAINT = 1 / 512;
const alphaOf = (style: unknown): number =>
  typeof style === "string"
    ? Number(/,([\d.e-]+)\)$/.exec(style)?.[1] ?? 1)
    : Math.max(0, ...(style as { stops: number[] }).stops);

type Reach = { x: number; up: number; down: number };

/** A layer that draws nothing and notes how far its ink reaches from (0, 0), the first mate's center. */
function notingLayer(reach: Reach): Layer {
  let moves: Array<{ x: number; y: number }> = [{ x: 0, y: 0 }];
  let path: Array<{ x: number; y: number; r: number }> = [];
  const at = (x: number, y: number, r = 0) => {
    // A turned canvas holds only a glint round its own origin; its arm bounds it at any angle.
    const { x: ox, y: oy } = moves.at(-1) as { x: number; y: number };
    if (ox === 0 && oy === 0) path.push({ x, y, r });
    else path.push({ x: ox, y: oy, r: Math.hypot(x, y) + r });
  };
  const ink = (style: unknown, half: number) => {
    if (alphaOf(style) * (ctx.globalAlpha as number) < FAINT) return;
    for (const p of path) {
      reach.x = Math.max(reach.x, Math.abs(p.x) + p.r + half);
      reach.up = Math.max(reach.up, -p.y + p.r + half);
      reach.down = Math.max(reach.down, p.y + p.r + half);
    }
  };
  const gradient = () => {
    const stops: number[] = [];
    return { stops, addColorStop: (_: number, color: string) => stops.push(alphaOf(color)) };
  };
  const ctx: Record<string, unknown> = {
    globalAlpha: 1,
    lineWidth: 1,
    save: () => moves.push({ ...(moves.at(-1) as { x: number; y: number }) }),
    restore: () => {
      if (moves.length > 1) moves = moves.slice(0, -1);
      ctx.globalAlpha = 1;
    },
    translate: (x: number, y: number) => {
      const top = moves.at(-1) as { x: number; y: number };
      top.x += x;
      top.y += y;
    },
    rotate: () => {},
    clearRect: () => {},
    setLineDash: () => {},
    closePath: () => {},
    beginPath: () => {
      path = [];
    },
    moveTo: at,
    lineTo: at,
    arc: (x: number, y: number, r: number) => at(x, y, r),
    ellipse: (x: number, y: number, rx: number, ry: number) => {
      path.push({ x: x - rx, y: y - ry, r: 0 }, { x: x + rx, y: y + ry, r: 0 });
    },
    fill: () => ink(ctx.fillStyle, 0),
    stroke: () => ink(ctx.strokeStyle, (ctx.lineWidth as number) / 2),
    fillRect: (x: number, y: number, w: number, h: number) => {
      path = [
        { x, y, r: 0 },
        { x: x + w, y: y + h, r: 0 },
      ];
      ink(ctx.fillStyle, 0);
    },
    drawImage: (_: unknown, x: number, y: number, w: number, h: number) => {
      path = [
        { x, y, r: 0 },
        { x: x + w, y: y + h, r: 0 },
      ];
      ink("rgba(0,0,0,1)", 0);
    },
    createLinearGradient: gradient,
    createRadialGradient: gradient,
  };
  return { canvas: {} as HTMLCanvasElement, ctx: ctx as unknown as CanvasRenderingContext2D };
}

/** The first mate's 16 points, as a storm brings them home, and their winding ranks. */
const HOME = Float64Array.from({ length: 32 }, (_, i) => 70 * Math.cos(i * 1.7));
const RANK = Array.from({ length: 16 }, (_, i) => i);
const EFFECTS = [
  "tunnel",
  "sphere",
  "corkscrew",
  "supernova",
  "shower",
  "storm",
  "fireball",
] as const;
type Effect = (typeof EFFECTS)[number];

/** The effect's frames at `now`, as the crew's loop reads them (./CrewOrbit.tsx). */
function player(effect: Effect | null, startAt: number) {
  const warp = new CrewWarp();
  const supernova = new CrewSupernova();
  const meteors = new CrewMeteors();
  if (effect === "tunnel" || effect === "sphere" || effect === "corkscrew")
    warp.playing(effect, startAt, 81, 0.5);
  else if (effect === "supernova") supernova.playing(startAt, 81, 0.5);
  else if (effect) meteors.playing(effect as MeteorVariant, startAt, 81, 0.5, HOME, RANK);
  return (now: number) => ({
    warp: warp.frame(now),
    supernova: supernova.frame(now),
    meteors: meteors.frame(now),
  });
}

/** A made-up crew on a stage: `next` paints its next frame and says how far the ink and the canvases reach. */
function stageOf(random: () => number, viewport: { width: number; height: number }) {
  let now = 1_000;
  let playing = player(null, 0);
  const model = new ComputerOrbits(now, random);
  const fit = new CanvasFit();
  return {
    model,
    now: () => now,
    /** The first mate starts `effect`, already `et` of the way through it. */
    play: (effect: Effect, et: number) => {
      playing = player(effect, now - et * METEORS.storm.durationMs);
    },
    next: (ms: number, inspected: string | null = null, rush = 0) => {
      now += ms;
      const { warp, supernova, meteors } = playing(now);
      const frame = model.update(now, false, rush, warp, supernova, meteors);
      const stage = sceneBox(frame.scene, viewport, CREW_FIT.extentPx);
      const box = fit.next(drawnBox(frame, stage, Boolean(warp || supernova || meteors)), now);
      const ink: Reach = { x: 0, up: 0, down: 0 };
      // On a sheet of no size its middle is (0, 0), so a shape's place is its reach.
      paintFrame(
        notingLayer(ink),
        notingLayer(ink),
        { width: 0, height: 0 },
        frame,
        COLORS,
        now,
        inspected,
        warp,
        supernova,
        meteors,
      );
      return { ink, box };
    },
  };
}

type Stage = ReturnType<typeof stageOf>;
const outside = ({ ink, box }: ReturnType<Stage["next"]>): boolean =>
  ink.x > box.width / 2 || Math.max(ink.up, ink.down) > box.height / 2;

/** Seats a crew as the shell feeds one: states, waits, pins, arrows, circling pairs, tasks with parts and groups. */
function seat(stage: Stage, random: () => number, size: number): string[] {
  const { model } = stage;
  const now = stage.now();
  const some = (most: number) => Math.floor(random() * (most + 1));
  const ids = Array.from({ length: size }, (_, i) => `c${i}`);
  const any = () => ids[some(size - 1)] as string;
  for (const id of ids) {
    const working = random() < 0.5;
    const wait = working && random() < 0.4 ? (random() < 0.5 ? "checks" : "job") : null;
    model.spawn(id, working ? "working" : "idle", now, random() < 0.9, undefined, wait);
  }
  if (size === 0) return ids;
  model.setCaptainWaits(ids.filter(() => random() < 0.1));
  model.setPinned(ids.slice(0, some(Math.min(13, size))));
  model.setProjectOf(new Map(ids.map((id, i) => [id, `p${i % 5}`])));
  const waiters = [...new Set(Array.from({ length: some(12) }, any))];
  model.setDependencies(
    waiters.flatMap((waiterId) => {
      const blockerId = any();
      if (blockerId === waiterId || waiters.includes(blockerId)) return [];
      const mode = random() < 0.5 ? ("satellite" as const) : ("tether" as const);
      return [{ waiterId, mode, blockerId, index: 0, count: 1, arrows: [blockerId] }];
    }),
  );
  model.setPrograms(
    Array.from({ length: some(3) }, (_, i) => ({
      id: `program-${i}`,
      state: "live" as const,
      parts: [...new Set(Array.from({ length: 1 + some(14) }, any))].map((id) => ({
        id,
        state: random() < 0.8 ? ("live" as const) : ("done" as const),
      })),
    })),
    now,
  );
  const grouped = random();
  if (grouped < 0.3) {
    const count = 1 + some(4);
    const devices = Array.from({ length: count }, (_, i) => ({ id: `d${i}`, name: `Studio ${i}` }));
    model.configure(
      devices.map((d) => ({
        ...d,
        deviceId: d.id,
        kind: "work",
        role: "work",
        inReach: true,
      })) as never,
      "Home",
    );
    for (const id of ids) if (random() < 0.7) model.setPlacement(id, `d${some(count - 1)}`);
  } else if (grouped < 0.5) {
    const count = 2 + some(5);
    model.setGrouping({
      grouping: "project",
      projects: Array.from({ length: count }, (_, i) => ({ id: `p${i}`, name: `Project ${i}` })),
      projectOf: (id: string) => `p${Number(id.slice(1)) % count}`,
      focus: null,
    } as never);
  }
  return ids;
}

/** One thing the shell can tell the crew mid-scene. */
function happen(stage: Stage, random: () => number, ids: readonly string[], step: number): void {
  const id = ids[Math.floor(random() * ids.length)];
  const { model } = stage;
  const now = stage.now();
  const roll = random();
  if (roll < 0.15) model.spawn(`new-${step}`, "working", now);
  else if (id === undefined) return;
  else if (roll < 0.3) model.leave(id, random() < 0.5 ? "home" : "away", now);
  else if (roll < 0.45) model.nudge(id, now);
  else if (roll < 0.6) model.flicker(id, 1.4, now);
  else if (roll < 0.75) model.signal(id, random() < 0.5 ? "report" : "steer", now);
  else if (roll < 0.85) model.setStatus(id, random() < 0.5 ? "working" : "idle");
}

const SEED = 5726;
const CASES = 40;
const FRAMES = 24;

describe("the crew canvases hold everything drawn on them", () => {
  // The web's glows are copies of a sprite canvas; a sprite with no context draws nothing and is placed the same.
  beforeEach(() => {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("in every frame of made-up crews, whatever they do and whatever the first mate plays", () => {
    const random = seededRandom(SEED);
    const cut: string[] = [];
    for (let k = 0; k < CASES; k++) {
      const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;
      const viewport = pick([
        { width: 1492, height: 922 },
        { width: 960, height: 640 },
        { width: 2560, height: 1400 },
      ]);
      const size = pick([0, 1, 5, 16, 24, 60, 97, 150, 238]);
      const stage = stageOf(random, viewport);
      const ids = seat(stage, random, size);
      const effect = random() < 0.6 ? pick(EFFECTS) : null;
      const rush = random() < 0.2 ? random() : 0;
      if (random() < 0.5) stage.next(3_000);
      if (effect) stage.play(effect, random() * 0.8);
      for (let f = 0; f < FRAMES; f++) {
        if (random() < 0.4) happen(stage, random, ids, f);
        const inspected = random() < 0.1 ? (ids[0] ?? null) : null;
        const drawn = stage.next(pick([8, 17, 50, 250]), inspected, rush);
        if (outside(drawn))
          cut.push(`case ${k}: ${size} crew, ${effect}, frame ${f}: ${JSON.stringify(drawn)}`);
      }
    }
    expect(cut.slice(0, 5)).toEqual([]);
  });

  // INF-22044: the canvases reached 352 px above the first mate in a 1492 x
  // 922 window, and the storm's light trails higher.
  it.each([
    { width: 1492, height: 922 },
    { width: 960, height: 640 },
  ])("through a whole meteor storm in a $width x $height window", (viewport) => {
    const stage = stageOf(seededRandom(SEED), viewport);
    seat(stage, seededRandom(SEED), 5);
    stage.next(3_000);
    stage.play("storm", 0);
    let highest = 0;
    let cut = 0;
    for (let f = 0; f < 390; f++) {
      const drawn = stage.next(1000 / 60);
      highest = Math.max(highest, drawn.ink.up);
      if (outside(drawn)) cut++;
    }
    expect(highest, "the storm's top").toBeGreaterThan(352);
    expect(cut, "frames cut off").toBe(0);
  });
});

// INF-21934's approved plan: the canvases grow at once and shrink after two
// calm seconds, and an effect takes at least 832 px of width and the stage's
// full height.
describe("the crew canvases' size over time", () => {
  const box = (width: number, height = 320) => ({ width, height });

  it("grows in the frame that needs it and shrinks to the most needed over two calm seconds", () => {
    const fit = new CanvasFit();
    expect(fit.next(box(320), 0).width).toBe(320);
    expect(fit.next(box(640), 16).width).toBe(640);
    expect(fit.next(box(320), 1_000).width).toBe(640);
    expect(fit.next(box(480), 1_500).width).toBe(640);
    expect(fit.next(box(320), 2_015).width).toBe(640);
    expect(fit.next(box(320), 2_016).width).toBe(480);
  });

  it("starts the two seconds again when the room is needed once more", () => {
    const fit = new CanvasFit();
    fit.next(box(640), 0);
    fit.next(box(320), 1_900);
    fit.next(box(640), 1_950);
    expect(fit.next(box(320), 3_900).width).toBe(640);
    expect(fit.next(box(320), 3_950).width).toBe(320);
  });

  it("gives an effect 832 px of width and the stage's full height", () => {
    const frame = new ComputerOrbits(0).update(16);
    expect(drawnBox(frame, box(2560, 1184), true)).toEqual({ width: 832, height: 1184 });
  });
});
