import { randomUUID } from "node:crypto";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";

/**
 * The calls of one Google action that finished before Google stopped a
 * later call to ask the captain (docs/integrations.md, "Google"): the retry
 * the captain's click runs takes their answers from here instead of
 * sending them again, so an earlier read is not asked about again and an
 * earlier change never happens twice.
 */
export type KeptCall = {
  /** The service the call went to: gmail, calendar, drive, docs or sheets. */
  service: string;
  /** The service's name in words served to the crew, such as Google Drive. */
  label: string;
  tool: string;
  /** The call's arguments in their canonical form. */
  args: string;
  result: Record<string, unknown>;
  /** The call changed or sent something. */
  change: boolean;
  /** Google asked the captain before it ran this call, and they allowed it. */
  asked?: true;
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** Questions left unanswered at once, beyond which the oldest's calls go. */
const MOST = 200;

/**
 * Finished calls by the question they wait on, in this process's memory
 * only: what they answered is Google content, so it never reaches a disk,
 * goes once the retry takes it, with the sign-in, and at the latest after
 * the days Google content is kept (`GOOGLE_DATA_KEPT`).
 */
export class GoogleKeptCalls {
  private readonly held = new Map<string, { at: number; calls: KeptCall[] }>();

  constructor(private readonly now: () => number) {}

  /** Keep these calls for one question; the id goes in the question's state. */
  keep(calls: readonly KeptCall[]): string {
    this.prune();
    const id = randomUUID();
    this.held.set(id, { at: this.now(), calls: [...calls] });
    // A Map iterates in insertion order, so the first key is the oldest.
    while (this.held.size > MOST) this.held.delete(this.held.keys().next().value as string);
    return id;
  }

  /** The calls kept for a question, given once: the retry that takes them keeps its own. */
  take(id: string): KeptCall[] | undefined {
    this.prune();
    const entry = this.held.get(id);
    this.held.delete(id);
    return entry?.calls;
  }

  clear(): void {
    this.held.clear();
  }

  private prune(): void {
    const oldest = this.now() - GOOGLE_DATA_KEPT.days * DAY_MS;
    for (const [id, entry] of this.held) if (entry.at < oldest) this.held.delete(id);
  }
}
