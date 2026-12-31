import { AsyncLocalStorage } from "node:async_hooks";

const using = new AsyncLocalStorage<CustodyWait>();

/**
 * How long one use has waited for custody to answer, a wait still going on
 * included. The use's own time limit leaves it out: that limit is the
 * person's time to answer, and a stalled keyring is not theirs to spend.
 */
export class CustodyWait {
  private waited = 0;
  private since: number | undefined;

  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  ms(): number {
    return this.waited + (this.since === undefined ? 0 : this.now() - this.since);
  }

  /** The use's own work: every custody reading inside it counts here. */
  run<T>(work: () => Promise<T>): Promise<T> {
    return using.run(this, work);
  }

  async counting<T>(read: () => Promise<T>): Promise<T> {
    // A reading inside another is already being counted.
    if (this.since !== undefined) return read();
    this.since = this.now();
    try {
      return await read();
    } finally {
      this.waited += this.now() - this.since;
      this.since = undefined;
    }
  }
}

/** One custody reading, counted for the use it belongs to; outside a use, the reading alone. */
export function countedCustody<T>(read: () => Promise<T>): Promise<T> {
  const use = using.getStore();
  return use ? use.counting(read) : read();
}
