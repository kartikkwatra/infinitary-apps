import { Worker } from "node:worker_threads";
import {
  type AnswerLine,
  SLOW_WAIT_MS,
  SlowAnswers,
  type StallLine,
  WAIT_AGAIN_MS,
  type WriteWait,
} from "@core/devices/slowAnswers";
import type { WebContents } from "electron";
import { PageWatch } from "./pageWatch";
import { WAIT_WATCHER_SOURCE } from "./waitWatcher";

/** How often the main process says it runs, and asks the page. */
export const WAIT_BEAT_MS = 500;
/** The record keeps its newest lines: at about 200 bytes each, never much over 100 KB. */
export const WAIT_LINES_MAX = 500;

/** One link's part in the record (`WindowWaits.follow`). */
export type FollowedWaits = {
  answers: SlowAnswers;
  /** The window shows this link's first mate now, or another. */
  showing: (shown: boolean) => void;
  close: () => void;
};

type Link = { shown: boolean; answers: SlowAnswers };

/**
 * What a window that shows another computer's first mate notes of its own
 * slow waits (docs/freeze-recorder.md, "A window's own waits"): each answer
 * that took long and each stretch its main process or page did not respond.
 * It watches only while the window shows such a first mate. A thread of its
 * own writes the record, since a held main process can write nothing.
 */
export class WindowWaits {
  private readonly links = new Set<Link>();
  private readonly pages = new Set<PageWatch>();
  /** The main process's newest beat, in nanoseconds, which the thread reads. */
  private readonly beatAt = new BigInt64Array(new SharedArrayBuffer(8));
  private watcher: Worker | null = null;
  private failed = false;
  private timer: NodeJS.Timeout | undefined;
  private lastBeat = 0;
  private opened = 0;

  constructor(
    private readonly path: string,
    private readonly version: string,
  ) {}

  follow(shown: boolean): FollowedWaits {
    const link: Link = {
      shown,
      answers: new SlowAnswers({
        now,
        beat: this.beat,
        shown: () => link.shown,
        open: this.open,
      }),
    };
    this.links.add(link);
    this.reconcile();
    return {
      answers: link.answers,
      showing: (next) => {
        link.shown = next;
        this.reconcile();
      },
      close: () => {
        this.links.delete(link);
        this.reconcile();
      },
    };
  }

  watchPage(contents: WebContents): void {
    const page = new PageWatch(contents, {
      now,
      beat: this.beat,
      watching: () => this.timer !== undefined,
      open: this.open,
    });
    this.pages.add(page);
    contents.once("destroyed", () => this.pages.delete(page));
  }

  private reconcile(): void {
    const watch = !this.failed && [...this.links].some((link) => link.shown);
    if (watch === (this.timer !== undefined)) return;
    if (!watch) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.watcher?.postMessage({ watch: false });
      for (const page of this.pages) page.rest();
      return;
    }
    this.lastBeat = now();
    this.stamp();
    const watcher = this.start();
    if (!watcher) return;
    watcher.postMessage({ watch: true });
    this.timer = setInterval(() => {
      this.beat();
      for (const link of this.links) link.answers.tick();
      for (const page of this.pages) page.tick();
    }, WAIT_BEAT_MS);
    this.timer.unref();
  }

  private start(): Worker | null {
    if (this.watcher) return this.watcher;
    try {
      const watcher = new Worker(WAIT_WATCHER_SOURCE, {
        eval: true,
        workerData: {
          path: this.path,
          version: this.version,
          beatAt: this.beatAt,
          beatMs: WAIT_BEAT_MS,
          slowMs: SLOW_WAIT_MS,
          againMs: WAIT_AGAIN_MS,
          maxLines: WAIT_LINES_MAX,
        },
      });
      watcher.on("error", (error) => {
        this.stopped(error);
        this.reconcile();
      });
      watcher.unref();
      this.watcher = watcher;
    } catch (error) {
      // The system can refuse a thread; the window opens its first mate with no record.
      this.stopped(error);
    }
    return this.watcher;
  }

  private stopped(error: unknown): void {
    this.failed = true;
    this.watcher = null;
    console.warn(`[window waits] the record stopped: ${String(error)}`);
  }

  /**
   * The main process runs now. A gap since its last beat is its own hold, so
   * the thread hears where one long enough began and ended, and neither a page
   * nor the first mate's computer is blamed for an answer the main process
   * could not hear.
   */
  private readonly beat = (): void => {
    // With no first mate shown nothing beats, so the time since the last one is no hold.
    if (this.timer === undefined) return;
    const at = now();
    const gap = at - this.lastBeat;
    if (gap > SLOW_WAIT_MS) this.watcher?.postMessage({ held: { from: this.lastBeat, to: at } });
    if (gap > WAIT_BEAT_MS * 2) {
      for (const page of this.pages) page.mainHeld(this.lastBeat, at);
      for (const link of this.links) link.answers.mainHeld(this.lastBeat, at);
    }
    this.lastBeat = at;
    this.stamp();
  };

  private stamp(): void {
    Atomics.store(this.beatAt, 0, BigInt(Math.round(this.lastBeat * 1e6)));
  }

  /** Gives one wait its line in the record. */
  private readonly open = (): WriteWait => {
    this.opened += 1;
    const id = this.opened;
    return (line: AnswerLine | StallLine) => this.watcher?.postMessage({ id, line });
  };
}

/** Milliseconds on the clock every thread of the process reads alike. */
function now(): number {
  return Number(process.hrtime.bigint()) / 1e6;
}
