import { allowanceResetOf, hostWaitAfter } from "../forge";
import type { ListenedEvent } from "./scheduler";

/**
 * A connection its host told to wait (docs/automation.md, "When the host
 * says to wait"): no look through it before `until`; `wait` is how long
 * the last refusal made it wait, which the next one after it doubles.
 */
export type LookHold = { readonly until: number; readonly wait: number };

type Connection = Pick<ListenedEvent, "integration" | "connection">;

/** One connection an integration's id stands for: a host's limit holds the sign-in, whatever the event. */
function holdKey(found: Connection): string {
  return `${found.integration}\u0000${found.connection}`;
}

/** Each connection its host told to wait, until a look sent after the wait answers. */
export class LookHolds {
  private readonly holds = new Map<string, LookHold>();

  constructor(private readonly now: () => number) {}

  /** The connection's hold, which a look sent now carries as the one it started under. */
  of(found: Connection): LookHold | undefined {
    return this.holds.get(holdKey(found));
  }

  /**
   * The host refused a look for its rate limit (`ForgeAllowanceSpent`):
   * every rule looking through that connection waits until the time it
   * named, or until a wait from now that starts at a minute and doubles
   * each time a look sent after a wait is refused again (`hostWaitAfter`),
   * even when another look sent with it answered first and ended the hold.
   * A look sent before the kept hold began, such as another rule's in the
   * same tick, tells nothing new, so it doubles nothing.
   */
  refused(found: Connection, started: LookHold | undefined, error: unknown): void {
    const resetAt = allowanceResetOf(error);
    if (resetAt === undefined) return;
    const key = holdKey(found);
    const kept = this.holds.get(key);
    const wait = kept !== undefined && kept !== started ? kept.wait : hostWaitAfter(started?.wait);
    this.holds.set(key, { wait, until: Math.max(kept?.until ?? 0, resetAt, this.now() + wait) });
  }

  /**
   * The host answered a look sent under `started`: the connection's hold
   * ends. A hold another look set while this one was out stands.
   */
  answered(found: Connection, started: LookHold | undefined): void {
    if (this.holds.get(holdKey(found)) === started) this.holds.delete(holdKey(found));
  }
}
