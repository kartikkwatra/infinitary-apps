import type { FirstmateTurnView } from "@shared/firstmateTurn";
import type { Interruptible } from "./firstmateInterrupt";

/** A turn on none of the person's messages is usually over within this, so its control would only flash. */
export const INTERRUPT_OFFER_MS = 30_000;

export type InterruptOfferHost = {
  now(): number;
  interruptible(): Interruptible | undefined;
  /** The interrupted turn that has not ended yet. */
  stopping(): string | undefined;
  /** The turn holds a message of the person's. */
  onMessage(): boolean;
  quietMinutes(startedAt: number, now: number): number | undefined;
  tell(turn: FirstmateTurnView | null): void;
};

/**
 * What every window shows of the turn it can interrupt
 * (docs/composer.md, "Interrupting your first mate"), told when it reads
 * differently. Once offered, the control stays until its turn ends.
 */
export class InterruptOffer {
  private offered: string | undefined;
  private told: FirstmateTurnView | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly host: InterruptOfferHost) {}

  read(now = this.host.now()): FirstmateTurnView | null {
    const stopping = this.host.stopping();
    if (stopping !== undefined) return { id: stopping, offered: true, stopping: true };
    const turn = this.host.interruptible();
    if (!turn) return null;
    if (this.host.onMessage() || now - turn.startedAt >= INTERRUPT_OFFER_MS) this.offered = turn.id;
    const quietMinutes = this.host.quietMinutes(turn.startedAt, now);
    return {
      id: turn.id,
      offered: this.offered === turn.id,
      ...(quietMinutes === undefined ? {} : { quietMinutes }),
    };
  }

  look(now = this.host.now()): void {
    const turn = this.read(now);
    const { told } = this;
    if (
      turn?.id === told?.id &&
      turn?.offered === told?.offered &&
      turn?.quietMinutes === told?.quietMinutes &&
      turn?.stopping === told?.stopping
    )
      return;
    if (turn?.id !== told?.id || turn?.offered) this.clear();
    this.told = turn;
    if (turn && !turn.offered && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.look();
      }, INTERRUPT_OFFER_MS);
      this.timer.unref?.();
    }
    this.host.tell(turn);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
