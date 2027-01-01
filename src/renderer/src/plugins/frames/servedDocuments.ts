/**
 * The documents the main process serves for one frame mount, each ended once
 * its page has been on the window and left it: for a page being replaced,
 * later than the change that replaces it.
 */
export class ServedDocuments {
  private readonly placed = new Map<string, boolean>();

  constructor(private readonly end: (mountId: string) => void) {}

  /** Served, its page not yet in the window. */
  add(mountId: string): void {
    this.placed.set(mountId, false);
  }

  /**
   * The pages of one commit. React runs a commit's effect late, so a document
   * served meanwhile is missing from it and must not be ended for that.
   */
  committed(mountIds: readonly string[]): void {
    for (const [mountId, placed] of [...this.placed]) {
      if (mountIds.includes(mountId)) this.placed.set(mountId, true);
      else if (placed) this.drop(mountId);
    }
  }

  endAll(): void {
    for (const mountId of [...this.placed.keys()]) this.drop(mountId);
  }

  private drop(mountId: string): void {
    this.placed.delete(mountId);
    this.end(mountId);
  }
}
