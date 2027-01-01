type Sharer<T> = { resolve: (answer: T) => void; reject: (reason: unknown) => void };
type Shared<T> = { sharers: Set<Sharer<T>> };

/** An answer a check can share: `bytes` is a secret each sharer zeroes for itself. */
type Shareable = { kind: string; bytes?: Buffer };

/**
 * One store's operations, one at a time in the order they were asked
 * (docs/secrets.md, "Native custody"). A shared read never answers with a
 * reading that began before it was asked, or that began before a change asked
 * ahead of it: rechecking custody at every use rests on that.
 */
export class CustodyLine {
  private tail: Promise<unknown> = Promise.resolve();
  /** Reads still waiting for their turn, by slot; one that started takes no more sharers. */
  private readonly waiting = new Map<string, Shared<never>>();

  /** Work that may change the store; a read asked after it never joins one asked before it. */
  run<T>(work: () => Promise<T>): Promise<T> {
    this.waiting.clear();
    return this.next(work);
  }

  /**
   * A read of `slot`, joined to one still waiting for its turn. `leave` takes
   * this caller out: it rejects at once, and a read nobody waits for any more
   * is skipped when its turn comes.
   */
  read<T extends Shareable>(slot: string, work: () => Promise<T>, leave?: AbortSignal): Promise<T> {
    if (leave?.aborted) return Promise.reject(leave.reason);
    const joined = this.waiting.get(slot) as Shared<T> | undefined;
    const shared = joined ?? { sharers: new Set<Sharer<T>>() };
    const answer = new Promise<T>((resolve, reject) => {
      const sharer = { resolve, reject };
      shared.sharers.add(sharer);
      leave?.addEventListener(
        "abort",
        () => {
          if (shared.sharers.delete(sharer)) reject(leave.reason);
        },
        { once: true },
      );
    });
    if (!joined) {
      this.waiting.set(slot, shared as unknown as Shared<never>);
      void this.next(async () => {
        if (this.waiting.get(slot) === (shared as unknown)) this.waiting.delete(slot);
        if (!shared.sharers.size) return;
        await work().then(
          (read) => {
            for (const sharer of take(shared)) sharer.resolve(copyOf(read));
            read.bytes?.fill(0);
          },
          (error: unknown) => {
            for (const sharer of take(shared)) sharer.reject(error);
          },
        );
      });
    }
    return answer;
  }

  private next<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.tail.then(work);
    this.tail = turn.catch(() => {});
    return turn;
  }
}

function take<T>(shared: Shared<T>): Sharer<T>[] {
  const sharers = [...shared.sharers];
  shared.sharers.clear();
  return sharers;
}

function copyOf<T extends Shareable>(answer: T): T {
  return answer.bytes ? { ...answer, bytes: Buffer.from(answer.bytes) } : answer;
}
