import { onTestFinished, vi } from "vitest";
import type { SecretCustody } from "../../src/core/secrets/custody";
import { CustodyLine } from "../../src/core/secrets/custodyLine";

/**
 * Puts a custody's reads behind the real line of keyring work, whose turn is
 * taken by one operation that gives no answer until `wake`. The time limits
 * the work asks for are held here rather than run: `limits` lists each in
 * milliseconds and `over` passes them all.
 */
export function stalledReads(custody: SecretCustody) {
  const line = new CustodyLine();
  let answer = () => {};
  const stalled = line.run(
    () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
  );
  const read = custody.read.bind(custody);
  let waiting = 0;
  let served = 0;
  custody.read = (slot, leave) => {
    waiting += 1;
    return line.read(
      slot,
      () => {
        served += 1;
        return read(slot);
      },
      leave,
    );
  };
  const limits: number[] = [];
  const passed = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    limits.push(ms);
    return passed.signal;
  });
  onTestFinished(() => timeout.mockRestore());
  return {
    limits,
    /** The reads asked for so far. */
    waiting: () => waiting,
    /** The reads that took their turn at the store. */
    served: () => served,
    over: () => passed.abort(),
    /** The operation in front answers, and every read behind it has had its turn. */
    wake: async () => {
      answer();
      await stalled;
      await line.run(async () => {});
    },
  };
}
