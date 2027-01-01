import { ForgeError, isSignInForgeFailure, isTransientForgeFailure } from "../forge";
import { failedRead, whileAt } from "./failedRead";

/** What the app's log says of a project's batch work that failed, each failure once. */
export class BatchFailureLog {
  private readonly practiced = new WeakSet<Error>();

  /** A pass, or work beside it, failed. */
  turn(repoId: string, caught: unknown): void {
    // A sign-in, the network or a busy host: the next pass reads again.
    if (!isSignInForgeFailure(caught) && !isTransientForgeFailure(caught))
      this.write(repoId, caught instanceof ForgeError ? caught.message : failedRead(caught));
  }

  /** Every pass that joined a practice run gets its one failure, which the log says once. */
  practice(repoId: string, caught: unknown): void {
    if (caught instanceof Error) {
      if (this.practiced.has(caught)) return;
      this.practiced.add(caught);
    }
    // i18n-exempt: for the app's log, never shown to a person
    this.turn(repoId, whileAt(caught, "the practice run on the waiting changes"));
  }

  /** A read failed in a pass that starts over because the record changed meanwhile. */
  dropped(repoId: string, caught: unknown): void {
    this.write(
      repoId,
      // i18n-exempt: for the app's log, never shown to a person
      `a read failed while the line changed, so the pass starts again: ${failedRead(caught)}`,
    );
  }

  /** A held batch's early run with its declared fix failed. */
  run(repoId: string, caught: unknown): void {
    this.write(repoId, failedRead(caught));
  }

  private write(repoId: string, words: string): void {
    console.warn(`[batches] ${repoId}: ${words}`);
  }
}
