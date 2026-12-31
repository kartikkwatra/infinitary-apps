/**
 * The thread lines this window has drawn, by message id: a line's entrance
 * plays once, however often its thread is drawn again.
 */
const drawn = new Set<number>();

/** `id` is drawn, or stands in for a line that was. */
export function noteMessageDrawn(id: number): void {
  drawn.add(id);
}

export function messageDrawn(id: number): boolean {
  return drawn.has(id);
}
