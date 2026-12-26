import { HomeOutOfReachError } from "@core/devices/homeLink";
import type { HostNotifications } from "@core/host";
import { CardNotifier } from "@core/notifications";
import { type Card, cardsSnapshotSchema } from "@shared/cards";
import type { CoreInvokeChannel } from "@shared/ipc";
import { readKeepingUnknown } from "@shared/openLists";
import { focusModeHolds } from "@shared/projectFocus";

/**
 * A window's card notifications for a first mate in another program
 * (docs/view.md, "Notifications"): the same notifier reads the card pushes
 * that first mate sends, and posts on the computer the window is on, while
 * no window here is in front. A window on another computer posts this
 * way, and so does the window opened beside a first mate a command
 * started, which never posts itself (docs/run.md, "The window opened
 * beside it"). The switch is the first mate's: it is read before each one,
 * and unknown is off.
 */
export class ViewNotices {
  private readonly notifier: CardNotifier;
  private stopped = false;
  /** The first mate's focus mode, as its last read or push said. */
  private focusMode: boolean | undefined;
  private queue: Promise<void> | undefined;
  private reads = 0;

  constructor(
    private readonly notifications: HostNotifications,
    private readonly ask: (channel: CoreInvokeChannel, args: unknown[]) => Promise<unknown>,
  ) {
    this.notifier = new CardNotifier({
      enabled: () => notifications.supported(),
      focused: () => notifications.focused(),
      show: (notification) => void this.post(notification),
      // Unknown here only after a read the connection lost, and then it holds.
      focusMode: () => this.focusMode !== false,
    });
  }

  /**
   * One `inf:cards` push. The focus setting is asked for only when a card that
   * asks nothing arrives and it is unknown, the one kind it can hold, so
   * joining a first mate reads none of its settings; pushes behind that ask
   * wait their turn.
   */
  observe(payload: unknown): void {
    const cards = readKeepingUnknown(cardsSnapshotSchema, payload);
    if (!cards.success) return;
    if (this.queue === undefined && !this.mustAsk(cards.data)) {
      this.notifier.observe(cards.data);
      return;
    }
    const read = this.reads;
    this.queue = (this.queue ?? Promise.resolve()).then(async () => {
      if (read === this.reads && this.mustAsk(cards.data)) await this.readFocusMode();
      // A push from before everything was read again is old news.
      if (read === this.reads) this.notifier.observe(cards.data);
    });
  }

  /** One `inf:settings:focus-mode` push. */
  observeFocusMode(payload: unknown): void {
    this.focusMode = payload === true;
  }

  private mustAsk(cards: Card[]): boolean {
    return this.focusMode === undefined && cards.some(focusModeHolds);
  }

  private async readFocusMode(): Promise<void> {
    const read = this.reads;
    let on = false;
    try {
      on = (await this.ask("inf:settings:focus-mode:get", [])) === true;
    } catch (error) {
      // Unanswered, so asked again. Any other refusal is a first mate from
      // before focus mode, which holds nothing.
      if (error instanceof HomeOutOfReachError) return;
    }
    // A push heard meanwhile is newer than this answer.
    if (read === this.reads) this.focusMode ??= on;
  }

  /** What the first mate shows now, so the next card it gains is news here. */
  async seed(): Promise<void> {
    try {
      const cards = readKeepingUnknown(cardsSnapshotSchema, await this.ask("inf:cards:list", []));
      if (cards.success) this.notifier.seed(cards.data);
    } catch {
      // The next push seeds it instead.
    }
  }

  /** The window reads everything again: what that read finds is old news, as restored cards are. */
  startOver(): void {
    this.reads += 1;
    this.queue = undefined;
    // A change made while out of reach was never pushed here.
    this.focusMode = undefined;
    this.notifier.forget();
    void this.seed();
  }

  stop(): void {
    this.stopped = true;
  }

  private async post(notification: { title: string; body: string; cardId: string }): Promise<void> {
    let on: unknown = false;
    try {
      on = await this.ask("inf:settings:notifications:get", []);
    } catch {
      return;
    }
    if (on !== true || this.stopped || this.notifications.focused()) return;
    this.notifications.show(notification);
  }
}
