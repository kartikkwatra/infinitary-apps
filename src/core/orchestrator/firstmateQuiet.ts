import { said, saidMark } from "@shared/i18n/said";
import { QUIET_CARD_MS, QUIET_FEED_MS } from "./crewWatch";
import type { HostCardStack } from "./hostCardStack";

type QuietCards = Pick<HostCardStack, "addFirstmateQuietCard" | "clearFirstmateQuietCard">;
type FeedNote = (event: { type: "firstmate_note"; text: string }) => void;

/** How long without a word before every window offers Interrupt beside a line saying so. */
export const QUIET_LINE_MS = 3 * 60_000;

/**
 * Watchdog signals over the orchestrator's own turn (P4 extension, captain
 * call with the empty-turn rewording): the windows' line, then the crewmate
 * thresholds, driven by the supervisor's shared tick through the hooks. Escalation only: nothing
 * here ends a turn, which only the captain's interrupt does.
 */
export class FirstmateQuiet {
  private lastEventAt = 0;
  private level: 0 | 1 | 2 = 0;

  constructor(
    private readonly cards: QuietCards,
    private readonly note: FeedNote,
  ) {}

  /** A turn began: the watch counts from now. */
  began(): void {
    this.lastEventAt = Date.now();
    this.level = 0;
  }

  /**
   * Whole minutes the turn or opening that started at `startedAt` has said
   * nothing, once the windows say so. An opening has no event of its own, and
   * the last one heard is the turn's before it.
   */
  quietMinutes(startedAt: number, now: number): number | undefined {
    const quietFor = now - Math.max(this.lastEventAt, startedAt);
    return quietFor >= QUIET_LINE_MS ? Math.floor(quietFor / 60_000) : undefined;
  }

  /** The 10-minute feed line and 20-minute card a crewmate gets, while `busy`; the card's Interrupt names `turnId`. */
  check(now: number, busy: boolean, turnId?: string): void {
    if (!busy) return;
    const quietFor = now - this.lastEventAt;
    const minutes = Math.round(quietFor / 60_000);
    if (quietFor >= QUIET_CARD_MS && this.level < 2) {
      this.level = 2;
      this.cards.addFirstmateQuietCard(
        `<p>${saidMark(said("cardFirstmateQuiet", { count: minutes }))}</p>`,
        turnId,
      );
    } else if (quietFor >= QUIET_FEED_MS && this.level < 1) {
      this.level = 1;
      this.note({
        type: "firstmate_note",
        text: `Your first mate has been quiet for ${minutes} minutes while working.`,
      });
    }
  }

  /** Any session event is proof of life; a stale quiet card retires. */
  activity(): void {
    this.lastEventAt = Date.now();
    if (this.level > 0) this.clear();
  }

  clear(): void {
    this.level = 0;
    this.cards.clearFirstmateQuietCard();
  }
}
