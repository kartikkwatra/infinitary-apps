/**
 * What a command of the first mate's waits on, said by the part that holds it
 * and read once the command leaves its turn (`commandWaits.ts`), so the first
 * mate names the cause and not only the command. Keyed by the signal the
 * command was run with.
 */
const holds = new WeakMap<AbortSignal, () => string | undefined>();

/** The latest word on one command replaces the one before it. */
export function sayHold(signal: AbortSignal, words: () => string | undefined): void {
  holds.set(signal, words);
}

export function holdOf(signal: AbortSignal): string | undefined {
  return holds.get(signal)?.();
}
