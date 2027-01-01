import type { HostMessage } from "@shared/plugins/bridge";
import { COALESCE_MS } from "../reads/executor";

/**
 * How long a page born in place of another has to take in what it asked for,
 * and to draw it. Past it the page is believed as it stands, so a read that
 * never answers cannot keep an old page's words or drawing up.
 */
export const PAGE_SETTLE_MOST_MS = 10_000;

/** Past the window the executor gathers pushes in, with time for a page to draw what it was handed. */
const PAUSE_MS = COALESCE_MS + 10;

/** One page of a frame, from the mount of its document to its end. */
export type FramePage = {
  /** Where it comes among the window's pages, a later one higher. */
  readonly born: number;
  /** Its iframe, whose focus alone makes a gesture of the page the captain's; null once it left. */
  readonly frame: () => HTMLIFrameElement | null;
  /**
   * Resolves true once the page has drawn what it was first handed: everything
   * it asked for is answered and it has answered two pings since with nothing
   * new asked, the first answer saying it took the last value and the second
   * that its code ran on it. Also true at `PAGE_SETTLE_MOST_MS`; false when
   * the page ended first.
   */
  settled: () => Promise<boolean>;
};

let births = 0;

/**
 * What a page still waits for, read off its bridge from both sides: each
 * request until its response, and each read it follows until its first value
 * or error.
 */
export class PageSettling implements FramePage {
  readonly born = ++births;
  private readonly requests = new Map<number, number | undefined>();
  private readonly reads = new Set<number>();
  private asked = 0;
  private ended = false;
  private settling: Promise<boolean> | undefined;

  /** `heard` pings the page and resolves with whether it answered. */
  constructor(
    private readonly heard: () => Promise<boolean>,
    readonly frame: () => HTMLIFrameElement | null = () => null,
  ) {}

  /** A message from the page, before its host acts on it. */
  fromPage(message: unknown): void {
    const { type, id, verb, sub } = (message ?? {}) as Record<string, unknown>;
    if (type !== "request" || typeof id !== "number") return;
    this.asked += 1;
    const read = typeof sub === "number" ? sub : undefined;
    this.requests.set(id, verb === "subscribe" ? read : undefined);
    if (read === undefined) return;
    if (verb === "subscribe") this.reads.add(read);
    else this.reads.delete(read);
  }

  /** A message the host posted to the page. */
  toPage(message: HostMessage): void {
    if (message.type === "data") this.reads.delete(message.sub);
    if (message.type !== "response") return;
    const read = this.requests.get(message.id);
    this.requests.delete(message.id);
    if (!message.ok && read !== undefined) this.reads.delete(read);
  }

  end(): void {
    this.ended = true;
  }

  settled(): Promise<boolean> {
    this.settling ??= this.settle();
    return this.settling;
  }

  private async settle(): Promise<boolean> {
    const until = performance.now() + PAGE_SETTLE_MOST_MS;
    while (!this.ended) {
      if (performance.now() >= until) return true;
      await pause();
      if (this.waiting()) continue;
      const { asked } = this;
      if (!(await this.heard())) continue;
      await pause();
      if (!(await this.heard())) continue;
      if (!this.ended && !this.waiting() && this.asked === asked) return true;
    }
    return false;
  }

  private waiting(): boolean {
    return this.requests.size > 0 || this.reads.size > 0;
  }
}

function pause(): Promise<void> {
  return new Promise((done) => setTimeout(done, PAUSE_MS));
}
