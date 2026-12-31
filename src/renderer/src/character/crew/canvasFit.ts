import type { CanvasBox } from "./crewCanvas";
import type { OrbitFrame } from "./orbit";

// How large the two crew canvases are: as large as what they draw, never the
// window. The window is see-through, so macOS blends every changed pixel of it
// with the desktop again each frame, clear canvas included; a canvas the size
// of the window costs that whether or not anything is drawn there. Nothing
// drawn may be cut off (the captain, INF-5726), so each reach below is the
// farthest the painter (./crewmate.ts, ./crewWebPaint.ts) puts ink from the
// point it draws at, and a drawing that reaches further there must grow it
// here (./canvasFit.property.test.ts).

/** Sizes step by this much, px, so a crewmate drifting outward does not resize the canvases on every frame. */
const STEP_PX = 32;
/** With nobody out, or everyone close in. */
const LEAST_PX = 320;
/** How long a canvas must need less room before it gives any back, ms. */
const CALM_MS = 2000;

/** In glyph sizes: a fixed star's long rays at their longest, past the beacon's halo and an unfolded solid. */
const GLYPH_REACH = 1.5;
/** A small crewmate's web flash and an arrow's head do not shrink with it, px; the rest is a nudge's shake. */
const GLYPH_LEAST_PX = 24;
const NUDGE_PX = 4;
const PACKET_PX = 9;
/** A program mark's glow as a result lands. */
const MARK_PX = 26;
const LINE_PX = 1;

/**
 * The least room of a warp, a supernova or a meteor fidget, which reach past
 * the crew. The storm reaches highest, past what the window's height gives in
 * all but tall windows: its sky ends 276 px out, and a point of the first
 * mate falling home there still trails up to 3.1 of its radii of light back
 * up the stream (drawMeteorSky, ../meteors.ts), 480 px above the first mate
 * at its largest size.
 */
const EFFECT_ROOM = { width: 832, height: 960 } as const;

const stepUp = (px: number): number => Math.ceil(px / STEP_PX) * STEP_PX;

/** The room one frame's drawing needs. `stage` is the stage's whole box, whose height an effect takes at least. */
export function drawnBox(frame: OrbitFrame, stage: CanvasBox, effect: boolean): CanvasBox {
  let halfWidth = LEAST_PX / 2;
  let halfHeight = LEAST_PX / 2;
  const reach = (at: { x: number; y: number }, by: number) => {
    halfWidth = Math.max(halfWidth, Math.abs(at.x) + by);
    halfHeight = Math.max(halfHeight, Math.abs(at.y) + by);
  };
  for (const c of frame.crew) {
    reach(c, Math.max(GLYPH_REACH * c.size, GLYPH_LEAST_PX) + NUDGE_PX);
    const line = c.size * 0.1 + LINE_PX;
    for (const at of c.trail) reach(at, line);
    for (const at of c.streak ?? []) reach(at, line);
  }
  for (const p of frame.packets) reach(p, PACKET_PX);
  for (const program of frame.programs) {
    reach(program, MARK_PX);
    for (const node of program.nodes) reach(node, LINE_PX);
    for (const ring of program.rings) for (const at of ring) reach(at, LINE_PX);
  }
  for (const mote of frame.galaxy?.dust ?? []) reach(mote, mote.size);
  const width = effect ? Math.max(2 * halfWidth, EFFECT_ROOM.width) : 2 * halfWidth;
  const height = effect
    ? Math.max(2 * halfHeight, EFFECT_ROOM.height, stage.height)
    : 2 * halfHeight;
  return { width: stepUp(width), height: stepUp(height) };
}

/** One side of the canvases: how long it is, since when it needed less, and the most it needed since. */
class Side {
  private length = 0;
  private calmFrom = 0;
  private most = 0;

  next(need: number, now: number): number {
    if (need >= this.length) {
      this.length = need;
      this.calmFrom = now;
      this.most = 0;
      return need;
    }
    this.most = Math.max(this.most, need);
    if (now - this.calmFrom >= CALM_MS) {
      // To the most of the calm spell, not to this frame's need, so crew on
      // a long orbit do not shrink the canvas and grow it again each lap.
      this.length = this.most;
      this.calmFrom = now;
      this.most = 0;
    }
    return this.length;
  }
}

/** The canvases' size over time: it grows in the frame that needs more, and shrinks after two calm seconds. */
export class CanvasFit {
  private width = new Side();
  private height = new Side();

  /** The size at real time `now`, px; never less than `need`. A `still` frame, the only one of its kind, takes exactly its need. */
  next(need: CanvasBox, now: number, still = false): CanvasBox {
    if (still) {
      this.width = new Side();
      this.height = new Side();
    }
    return { width: this.width.next(need.width, now), height: this.height.next(need.height, now) };
  }
}
