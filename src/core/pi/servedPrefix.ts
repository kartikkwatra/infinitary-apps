import { PrefixDigest, type PrefixFingerprint } from "../claude/prefixDigest";
import { stripFailedThinking } from "./failedTurns";

/**
 * The conversation a Pi session's prompt was appended to, fingerprinted as
 * the decision record keeps it (docs/provenance-capture.md,
 * `served.prompt.prefix`): the sha256 of `JSON.stringify` of the live
 * messages Pi held before the prompt when it served it, after any failed-turn
 * thinking strip.
 *
 * Pi serves the prompt in the listeners of its own agent event, so nothing
 * is serialized there: the prompt keeps the messages it followed, by
 * identity, and the digest reads them ahead one message per turn of the
 * event loop while the model answers, so the owner's read
 * (`fingerprint`) hashes only what is left. Hashing the whole conversation
 * as each prompt was served held the main thread up to 233 ms a prompt on
 * long crew conversations.
 *
 * Pi appends to its messages and replaces them whole (a summary, a context
 * edit), which the digest sees by identity, and changes a message in place
 * only before its own `message_end` reaches listeners, so before any prompt
 * follows it. The one change made later is the failed-thinking strip, which
 * goes through here and lets go of the digest when it changed anything.
 */
export class ServedPrefix {
  private readonly digest = new PrefixDigest();

  /** The messages `live` holds before `prompt`, the one Pi has just served. */
  take(live: readonly object[], prompt: object): readonly object[] {
    const chain = live.at(-1) === prompt ? live.slice(0, -1) : live.slice();
    // A message JSON cannot write fails the owner's read the same way;
    // the read-ahead only takes work off that read.
    void this.digest.prime(chain).catch(() => {});
    return chain;
  }

  fingerprint(chain: readonly object[]): PrefixFingerprint {
    return this.digest.of(chain);
  }

  stripFailedThinking(messages: unknown): void {
    if (stripFailedThinking(messages)) this.digest.release();
  }

  release(): void {
    this.digest.release();
  }
}
