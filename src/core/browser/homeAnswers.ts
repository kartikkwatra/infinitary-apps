/**
 * Which of the home's answers is its newest word (docs/task-browser.md,
 * "Private sites"). The home answers this computer's questions and sends word
 * of each change, and the two cross: a short frame goes ahead of a long one
 * (docs/connection.md, "Pacing and liveness"), so an answer can arrive after
 * word of a change made later, or after the answer to a later question.
 *
 * Questions reach the home in the order they were asked, and so does word of
 * its changes reach this computer. An answer is therefore the newest word only
 * when its question was asked after every change heard so far and no later
 * question's answer is kept already.
 */
export class HomeAnswers {
  private changes = 0;
  private asked = 0;
  /** The question whose answer is the newest word; 0 once a change was heard after it was asked. */
  private kept = 0;
  private lastTask: string | undefined;

  /** The task the home was last asked for, whose browser may still be starting on that answer. */
  get askedFor(): string | undefined {
    return this.lastTask;
  }

  /** The home said it changed: an answer to a question asked before now may be older. */
  changed(): void {
    this.changes += 1;
    this.kept = 0;
  }

  /**
   * Asks the home for `task` until its newest word is kept: by `keep` here, or already by
   * a later question's. An answer a change crossed may be older or newer than
   * that change, so it goes to `crossed` and the home is asked again. Rejects
   * as `ask` does, with what was kept left as it is.
   */
  async newest<T>(
    task: string,
    ask: () => Promise<T>,
    keep: (answer: T) => void,
    crossed?: (answer: T) => void,
  ): Promise<void> {
    this.lastTask = task;
    for (;;) {
      const question = ++this.asked;
      const changes = this.changes;
      const answer = await ask();
      if (question < this.kept) return;
      if (changes === this.changes) {
        this.kept = question;
        keep(answer);
        return;
      }
      crossed?.(answer);
    }
  }
}
