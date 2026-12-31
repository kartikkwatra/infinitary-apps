/**
 * The figures' shared beat: the most often they draw. The captain set 60
 * frames a second ("keep 60fps"); a display that refreshes faster would
 * otherwise have them draw, and macOS blend the see-through window again, on
 * every refresh. The first mate and the crew run a loop each, and a refresh
 * either of them draws in costs macOS the whole blend, so both ask this one
 * beat and draw in the same refreshes. DOM-free and time-injected.
 */
export const DRAW_BEAT_MS = 1000 / 60;

/** Refreshes come up to this much early against the beat and still count as on it, ms. */
const EARLY_MS = 1;

export class DrawBeat {
  private next = Number.NEGATIVE_INFINITY;
  private asked = false;
  /** The last refresh asked about and its answer, so every loop in it hears the same. */
  private heard: { now: number; draws: boolean } | null = null;

  /** Whether the figures draw in the display refresh at `now`, an animation frame's own time. */
  draws(now: number): boolean {
    if (this.heard?.now === now) return this.heard.draws;
    const draws = this.asked || now >= this.next - EARLY_MS;
    if (draws) {
      // Stepping from the beat, not from the refresh it fell on, keeps an
      // average of 60 on displays whose rate is no multiple of it (75, 90,
      // 144 Hz). An asked-for frame, or one over a beat late, starts it anew.
      const onBeat = !this.asked && now - this.next < DRAW_BEAT_MS;
      this.next = (onBeat ? this.next : now) + DRAW_BEAT_MS;
      this.asked = false;
    }
    this.heard = { now, draws };
    return draws;
  }

  /**
   * Draw in the very next refresh, off the beat: for a figure that has no
   * current picture, and for the scene under a drag or a zoom, which asks on
   * every move and so follows the hand at the display's own rate.
   */
  ask(): void {
    this.asked = true;
  }
}

/** The one beat every figure's loop keeps (./motion.ts). */
export const drawBeat = new DrawBeat();
