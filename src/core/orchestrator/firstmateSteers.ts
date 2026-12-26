import type { ModelSession } from "../session/session";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { DecisionCapture, ServedInput } from "./decisionCapture";
import type { FirstmateAgentOptions } from "./firstmateAgentOptions";
import type { FirstmateSeat } from "./firstmateSeat";
import type { AcceptedSteer } from "./firstmateTurn";
import type { TakeBacks } from "./takeBack";
import { captainTurn, captainTurnRef } from "./wakes";

/** What the steers borrow from the agent, which runs the turn they go into. */
export type FirstmateSteersHost = {
  options: FirstmateAgentOptions;
  seat: FirstmateSeat;
  decisions: DecisionCapture;
  takeBacks: TakeBacks;
  /** The messages credited once the session reads exactly this text. */
  expectRead(text: string, asks: string[]): void;
};

/**
 * The first mate's steers (docs/inbox.md): the captain's words sent into a
 * running turn, the copy of them parked on the lane until the session takes
 * them, and the app's own steers beside them. The agent owns the turn and
 * lends what these need (`FirstmateSteersHost`).
 */
export class FirstmateSteers {
  /** The captain's steers the session accepted since the last turn ended, oldest first. */
  accepted: AcceptedSteer[] = [];
  /** The text each accepted steer went to the session as, which it hands back unread. */
  private readonly steerTexts = new WeakMap<AcceptedSteer, string>();
  /** The app's own steers into a running turn (a fold's recovery, a take back): never a captain's words to redeliver. */
  private readonly recoverySteers = new Set<string>();
  /** Messages steered into the running turn that the session refused: a later turn reads them. */
  readonly unreadAsks = new Set<string>();

  constructor(private readonly host: FirstmateSteersHost) {}

  /**
   * The captain's words parked on the lane as theirs - the words only, with
   * the pictures their message keeps; the drain frames them under a fresh
   * context block. Answers the row's id.
   */
  park({ words, attachments, aboutCardId, askId, tagSuggestion, place }: AcceptedSteer): number {
    const saved = askId ? this.host.options.tasks.capture.getAsk(askId) : undefined;
    return this.host.options.inbox.enqueue(
      FIRSTMATE_RECIPIENT,
      captainTurn(
        words,
        false,
        attachments,
        askId,
        saved?.through,
        tagSuggestion,
        place,
        saved?.spoken,
      ),
      captainTurnRef(aboutCardId),
      "captain",
    );
  }

  /**
   * Record-first steering (the durable-inbox contract): the row is written
   * before the steer, acknowledged when the session accepts it, and left
   * pending - to be drained as an ordinary turn - when the steer fails.
   * Images ride the live steer only; the durable copy says so, so a
   * redelivered turn never silently loses attachments.
   */
  async steerRecorded(
    session: ModelSession,
    input: ServedInput,
    steer: AcceptedSteer,
    images: Array<{ mimeType: string; data: string }> | undefined,
  ): Promise<void> {
    const { askId } = steer;
    const id = this.park(steer);
    this.host.expectRead(input.framed.text, askId ? [askId] : []);
    if (askId) this.host.takeBacks.handing(askId, true);
    try {
      await session.steer(input.framed.text, images);
      this.host.options.inbox.ack([id]);
      this.host.decisions.noteSteer(input);
      this.accepted.push(steer);
      this.steerTexts.set(steer, input.framed.text);
    } catch {
      // The row stays pending; the next drain delivers it as a turn, and that
      // turn reads the message, so this one does not judge it.
      if (!askId) return;
      this.unreadAsks.add(askId);
      this.host.takeBacks.handing(askId);
    }
  }

  /**
   * A captain's words steered into this turn that the turn never read go
   * back on the durable inbox as a parked captain turn, which the drain at
   * the turn's end serves as a turn of their own. The window is the turn's
   * own tail: the run has made its last check of the queue, or has ended
   * while this turn is still closing, and a steer then would otherwise wait
   * unseen - its row already acknowledged - for whatever turn came next.
   * Runs with `running` already false and nothing awaited since, so no new
   * steer can land between the look and the park. Returns the steers the
   * turn did read.
   */
  redeliverUndeliveredSteers(session: ModelSession): AcceptedSteer[] {
    const accepted = this.accepted;
    this.accepted = [];
    // A fold's recovery steer is the app's own: an unread one leaves the
    // recovery set for the next input instead.
    const undelivered = session
      .takeUndeliveredSteers()
      .filter((text) => !this.recoverySteers.has(text));
    this.recoverySteers.clear();
    if (undelivered.length === 0) return accepted;
    // Each text handed back is the steer it was sent as, oldest first: a
    // session may refuse one steer and take a later one. A text matching
    // none falls back to the newest steer left, as a queue delivering
    // oldest first leaves its newest.
    const left = [...accepted];
    const unread = new Set<AcceptedSteer>();
    for (const text of undelivered) {
      const at = left.findIndex((steer) => this.steerTexts.get(steer) === text);
      const [steer] = left.splice(at >= 0 ? at : left.length - 1, 1);
      if (steer) unread.add(steer);
    }
    for (const steer of accepted) {
      if (!unread.has(steer)) continue;
      this.park(steer);
      if (steer.askId) this.unreadAsks.add(steer.askId);
    }
    return accepted.filter((steer) => !unread.has(steer));
  }

  /** The app's own steer. Not queued, a fold's recovery stays set and a take back's gate holds alone. */
  appSteer(input: ServedInput, first = false): void {
    const session = this.host.seat.session;
    if (!session) return;
    this.recoverySteers.add(input.framed.text);
    this.host.expectRead(input.framed.text, []);
    const text = input.framed.text;
    const steer = first && session.steerFirst ? session.steerFirst(text) : session.steer(text);
    steer.then(
      () => this.host.decisions.noteSteer(input),
      () => {},
    );
  }
}
