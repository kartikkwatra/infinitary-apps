import type { BrowserViewer } from "../browser/browserViews";
import type { WordsForUpdate } from "./updateWork";

/**
 * The windows that hold words the end of this program would lose, as each
 * last said (docs/alpha.md, "Words not yet sent"): a dictation still
 * recording or becoming words, and words written and not yet sent. One
 * record for the program, which every update that ends it reads, so an
 * update pressed here and one that follows another computer wait alike.
 */
export class UnsentWords implements WordsForUpdate {
  private readonly holding = new Set<unknown>();
  private readonly waiting = new Set<() => void>();
  private readonly heard = new WeakSet<BrowserViewer>();

  /** A window of this program said whether it holds words; one that closes holds none. */
  say(window: unknown, holds: boolean): void {
    if (holds) {
      this.holding.add(window);
      return;
    }
    if (!this.holding.delete(window) || this.left()) return;
    for (const sent of [...this.waiting]) sent();
  }

  /**
   * A window in a program of its own said it on its connection
   * (`inf:own-window:unsent-words`), whose end takes the word with it: a window
   * that ended never holds the update.
   */
  hear(window: BrowserViewer, holds: boolean): void {
    if (!this.heard.has(window)) {
      this.heard.add(window);
      window.onGone(() => this.say(window, false));
    }
    this.say(window, holds);
  }

  left(): boolean {
    return this.holding.size > 0;
  }

  onSent(sent: () => void): () => void {
    this.waiting.add(sent);
    return () => {
      this.waiting.delete(sent);
    };
  }
}
