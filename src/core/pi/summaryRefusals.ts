/**
 * What a conversation keeps of its provider refusing to summarize it
 * (outside issues #2815 and #3701). Two causes look alike in the refusal
 * itself: the provider will not take this conversation's summary, which
 * another try only repeats, or it takes nothing from this account or model,
 * where the conversation is sound. The next ordinary request tells them
 * apart, never the ones before it: a conversation reaches its summary by
 * being answered, so an account refused since then shows it here first.
 *
 * - `clear`: a summary may be tried.
 * - `refused`: a summary was refused, and no ordinary request ended since.
 * - `held`: the ordinary request after it failed too, so the conversation
 *   stays; once one is answered, a summary may be tried again.
 * - `ends`: the ordinary request after it was answered, so the summary alone
 *   is refused and the next prompt opens a new conversation.
 *
 * No summary is sent outside `clear` (`holds`), so a refused one is never
 * repeated before every prompt.
 */
export type SummaryRefusalState = "clear" | "refused" | "held" | "ends";

export class SummaryRefusals {
  private current: SummaryRefusalState = "clear";

  /** Told each time summaries start or stop being held back. */
  constructor(private readonly onHold: (holds: boolean) => void = () => {}) {}

  get state(): SummaryRefusalState {
    return this.current;
  }

  get holds(): boolean {
    return this.current !== "clear";
  }

  /** The provider refused a summary. */
  refused(): void {
    if (this.current !== "ends") this.move("refused");
  }

  /** The model took an ordinary request: it answered, or said only that it was too large. */
  answered(): void {
    if (this.current === "refused") this.move("ends");
    else if (this.current === "held") this.move("clear");
  }

  /** An ordinary request failed, refused or lost. */
  failed(): void {
    if (this.current === "refused") this.move("held");
  }

  private move(to: SummaryRefusalState): void {
    const held = this.holds;
    this.current = to;
    if (this.holds !== held) this.onHold(this.holds);
  }
}
