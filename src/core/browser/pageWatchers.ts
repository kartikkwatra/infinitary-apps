import { TASK_BROWSER_PAGE, type TaskBrowserSize } from "@shared/taskBrowser";
import type { HostBrowserViewport } from "../host";
import { type Browser, type BrowsersCore, sameSize } from "./browserRecord";
import type { PageOutages } from "./pageOutages";
import { type BrowserWatchWants, PageFeed, PLAIN_WATCH, togetherWants } from "./pagePictures";
import type { BrowserFrameSink } from "./taskBrowserOptions";

/**
 * Who watches each task's browser (docs/task-browser.md, "The view"):
 * pictures of its page while a view is shown, across a stop and an Open
 * again, and the room a maximized view gives the page. Watching keeps a
 * browser from stopping for being unused.
 */
export class PageWatchers {
  /** The captain's views of each task's browser, open or not. */
  private readonly watchers = new Map<string, Map<BrowserFrameSink, BrowserWatchWants>>();
  /**
   * The room a maximized view gives each task's page, with the view that
   * asked: its pages lay out at it, open now or later, until that view
   * restores or stops watching.
   */
  private readonly viewSizes = new Map<string, { sink: BrowserFrameSink; size: TaskBrowserSize }>();
  /** Browsers with a resize waiting: it takes the newest size when it runs. */
  private readonly resizing = new WeakSet<Browser>();

  constructor(
    private readonly core: BrowsersCore,
    private readonly outages: PageOutages,
  ) {}

  /** Whether any view watches the task's browser, open or not. */
  has(taskId: string): boolean {
    return this.watchers.has(taskId);
  }

  /**
   * The captain watches a task's browser: `sink` gets a picture of its page
   * now and each time it changes, across a stop and an Open again, until
   * the answered unwatch. While anyone watches, the browser does not stop
   * for being unused; its half hour starts again when the last view goes.
   * `wants` says which pictures it gets; a sink that watches again takes the
   * new ones in place of its last.
   */
  watch(
    taskId: string,
    sink: BrowserFrameSink,
    wants: BrowserWatchWants = PLAIN_WATCH,
  ): () => void {
    let sinks = this.watchers.get(taskId);
    const first = !sinks;
    if (!sinks) {
      sinks = new Map();
      this.watchers.set(taskId, sinks);
    }
    sinks.set(sink, wants);
    const browser = this.core.browsers.get(taskId);
    if (browser) {
      browser.cancelIdle?.();
      browser.cancelIdle = undefined;
      this.follow(taskId, browser);
      if (wants.paced) browser.feed?.again();
      // The captain looks at its page: whether anything answers there.
      if (first) void this.outages.checkAnswers(taskId, browser, { wake: true });
    }
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      const current = this.watchers.get(taskId);
      if (!current?.delete(sink)) return;
      // A maximized view that goes gives the page back its own size.
      if (this.viewSizes.get(taskId)?.sink === sink) {
        this.viewSizes.delete(taskId);
        this.resizePages(taskId);
      }
      if (current.size > 0) return;
      this.watchers.delete(taskId);
      const open = this.core.browsers.get(taskId);
      if (!open) return;
      open.feed?.end();
      open.feed = undefined;
      this.core.touch(taskId, open);
    };
  }

  /**
   * The captain's maximized view gives the page its room (docs/task-browser.md,
   * "The view"): every page of the task's browser lays out at `size`, and so
   * does a browser or page that opens while the view stays maximized; null,
   * once the view is restored, gives the pages back the check's own size, as
   * the view's unwatch does. Only a view that watches the task may ask. The
   * resize waits only for a click in progress, so it never moves the page
   * between a command finding a control and pressing it; a read, a wait or a
   * load goes on at the new size.
   */
  sizeView(taskId: string, sink: BrowserFrameSink, size: TaskBrowserSize | null): void {
    if (!this.watchers.get(taskId)?.has(sink)) return;
    if (size) {
      this.viewSizes.set(taskId, { sink, size: { width: size.width, height: size.height } });
    } else if (this.viewSizes.get(taskId)?.sink === sink) {
      this.viewSizes.delete(taskId);
    } else {
      return;
    }
    this.resizePages(taskId);
  }

  /** Pictures of the task's current page to everyone watching it, once per page; none while nobody does. */
  follow(taskId: string, browser: Browser): void {
    if (browser.feed || !this.has(taskId)) return;
    const entry = browser.current;
    browser.feed = new PageFeed(
      entry.page,
      () => togetherWants(this.watchers.get(taskId)?.values() ?? []),
      (picture, paced) => {
        if (this.core.browsers.get(taskId) !== browser || browser.current !== entry) return;
        for (const [sink, wants] of this.watchers.get(taskId) ?? [])
          if (paced ? wants.paced : wants.plain) sink(picture, paced);
      },
      this.core.timer,
    );
  }

  /** The size a task's pages lay out at: its maximized view's room, or the check's own. */
  pageSize(taskId: string): HostBrowserViewport {
    const size = this.viewSizes.get(taskId)?.size ?? TASK_BROWSER_PAGE;
    return { width: size.width, height: size.height };
  }

  /**
   * Lay the task's pages out at the size its view asks for now, once a
   * click in progress has landed. One resize waits at a time, and it takes
   * the newest size when it runs. A task with no browser has nothing to
   * resize: its next one opens at the size.
   */
  resizePages(taskId: string): void {
    const browser = this.core.browsers.get(taskId);
    if (!browser || this.resizing.has(browser)) return;
    this.resizing.add(browser);
    void this.core.steadily(browser, async () => {
      this.resizing.delete(browser);
      if (this.core.browsers.get(taskId) !== browser) return;
      const size = this.pageSize(taskId);
      if (sameSize(browser.size, size)) return;
      browser.size = size;
      await Promise.all(
        browser.pages.map((entry) => entry.page.resize({ ...size }).catch(() => undefined)),
      );
    });
  }
}
