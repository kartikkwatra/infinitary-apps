import { SLOW_WAIT_MS, WAIT_AGAIN_MS, type WriteWait } from "@core/devices/slowAnswers";
import type { WebContents } from "electron";

/**
 * Whether a window's page answers (docs/freeze-recorder.md, "A window's own
 * waits"). It asks the page to run an empty step and waits for that before it
 * asks again, so a held page has one ask waiting, never a queue. Electron's
 * own `unresponsive` event comes only after many seconds with a click waiting.
 */
export class PageWatch {
  /** When the page last answered; null until it is known to run. */
  private heardAt: number | null = null;
  private asking = false;
  private loaded = false;
  /** Counts the documents, so an answer from one that went is dropped. */
  private life = 0;
  private write: WriteWait | undefined;
  private writtenAt = 0;

  constructor(
    private readonly contents: Pick<WebContents, "on" | "isDestroyed" | "mainFrame">,
    private readonly options: {
      now: () => number;
      /** Notes that the main process runs, before a wait is measured. */
      beat: () => void;
      watching: () => boolean;
      open: () => WriteWait;
    },
  ) {
    contents.on("did-finish-load", () => {
      this.loaded = true;
      if (options.watching()) this.heardAt = options.now();
    });
    // Not `did-start-navigation`, which also comes for one the app then blocks.
    contents.on("did-navigate", () => this.gone());
    contents.on("render-process-gone", () => this.gone());
    contents.on("destroyed", () => this.gone());
  }

  tick(): void {
    const now = this.options.now();
    const { heardAt } = this;
    if (heardAt !== null && now - heardAt > SLOW_WAIT_MS) {
      if (!this.write || now - this.writtenAt >= WAIT_AGAIN_MS) this.note(heardAt, now);
    }
    if (this.loaded && !this.asking) this.ask();
  }

  /** The main process was held from `from` to `to`, so it heard nothing the page answered meanwhile. */
  mainHeld(from: number, to: number): void {
    if (this.heardAt !== null) this.heardAt += to - Math.max(from, this.heardAt);
  }

  /** The window shows no other computer's first mate now: what was measured ends. */
  rest(): void {
    this.life += 1;
    this.asking = false;
    this.heardAt = null;
    this.write = undefined;
  }

  private gone(): void {
    if (this.write && this.heardAt !== null) this.note(this.heardAt, this.options.now(), "gone");
    this.rest();
    this.loaded = false;
  }

  private ask(): void {
    const { life } = this;
    if (this.contents.isDestroyed()) return;
    this.asking = true;
    this.contents.mainFrame.executeJavaScript("0").then(
      () => this.answered(life),
      // The frame went, or could not run it: nothing is known of the page until it next answers.
      () => {
        if (life === this.life) this.rest();
      },
    );
  }

  private answered(life: number): void {
    if (life !== this.life) return;
    this.asking = false;
    this.options.beat();
    const now = this.options.now();
    if (this.heardAt !== null && (this.write || now - this.heardAt > SLOW_WAIT_MS))
      this.note(this.heardAt, now, "answered");
    this.heardAt = now;
    this.write = undefined;
  }

  private note(from: number, now: number, ended?: "answered" | "gone"): void {
    this.write ??= this.options.open();
    this.writtenAt = now;
    this.write({
      wait: "page",
      at: new Date(Date.now() - (now - from)).toISOString(),
      ms: Math.round(now - from),
      ...(ended ? { ended } : {}),
    });
  }
}
