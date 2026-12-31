import {
  SAVED_SIGN_INS_PER_TASK,
  type TaskBrowserFact,
  type TaskBrowserStop,
} from "@shared/taskBrowser";
import { type Browser, type BrowsersCore, keptAddress, pageAddress } from "./browserRecord";
import type { ProjectServer } from "./projectServer";
import type { SignedInSite } from "./webSignIns";

type StoppedFact = Extract<TaskBrowserFact, { state: "stopped" }>;

/** The project folder a browser's page serves, as Open again needs it. */
function servedOf(browser: Browser): Pick<ProjectServer, "folder" | "origin"> & {
  captains?: true;
} {
  const server = browser.server as ProjectServer;
  return {
    folder: server.folder,
    origin: server.origin,
    ...(browser.captains ? { captains: true as const } : {}),
  };
}

/**
 * What stays of a task's browser once it stopped (docs/task-browser.md,
 * "After a restart" and "What a task keeps"): the fact the captain keeps
 * reading, the project folder its page served and the signed-in sites the
 * task may use, in this run and in the page kept with the task. The task's
 * close leaves none of it.
 */
export class EndedBrowsers {
  /** A task's last browser, stopped, as the captain reads it until the app quits. */
  private readonly ended = new Map<string, StoppedFact>();
  /** The project folder a task's stopped browser served, so Open again serves it afresh. */
  private readonly endedServers = new Map<
    string,
    Pick<ProjectServer, "folder" | "origin"> & { captains?: true }
  >();
  /**
   * The signed-in sites each task may use, site to entry id, kept from its
   * last browser's stop until the captain's Stop browser or the task's close
   * (docs/task-browser.md, "Signed-in sites"): its next browser starts with
   * those whose entry this computer still keeps.
   */
  private readonly allowed = new Map<string, Map<string, string>>();
  /** The tasks whose kept page this run has read, or no longer needs to. */
  private readonly restored = new Set<string>();

  constructor(private readonly core: BrowsersCore) {}

  /**
   * A task's stopped browser: this run's, or the page kept with the task,
   * read once per run after a restart (docs/task-browser.md, "After a
   * restart").
   */
  of(taskId: string): StoppedFact | undefined {
    const ended = this.ended.get(taskId);
    if (ended || this.restored.has(taskId)) return ended;
    this.restored.add(taskId);
    const page = this.core.options.kept?.read(taskId);
    if (!page || page.fact.stopped === "task-closed") return undefined;
    this.ended.set(taskId, page.fact);
    if (page.served) this.endedServers.set(taskId, page.served);
    if (page.saved) this.allowed.set(taskId, new Map(Object.entries(page.saved)));
    return page.fact;
  }

  /** The project folder the task's stopped browser served, if any. */
  served(taskId: string) {
    return this.endedServers.get(taskId);
  }

  /**
   * The signed-in sites a task's new browser may use: those its last one
   * could, whose entry this computer still keeps by its id - a removed one
   * is gone - by the site the entry names now.
   */
  allowanceOf(taskId: string): Map<string, string> {
    if (!this.restored.has(taskId)) this.of(taskId);
    const allowed = this.allowed.get(taskId);
    if (!allowed?.size) return new Map();
    let records: SignedInSite[];
    try {
      records = this.core.options.signIns?.records() ?? [];
    } catch {
      return new Map();
    }
    const ids = new Set(allowed.values());
    return new Map(
      records
        .filter((record) => ids.has(record.id))
        .map((record) => [record.site, record.id] as const)
        .slice(-SAVED_SIGN_INS_PER_TASK),
    );
  }

  /** The task's browser opened: what was kept from its last stop goes. */
  opened(taskId: string): void {
    this.ended.delete(taskId);
    // An open browser is this run's to tell: the page kept from a stop goes.
    this.restored.add(taskId);
    this.core.options.kept?.remove(taskId);
  }

  /** What the stopping browser's task may still use of the kept sign-ins. */
  keepAllowance(
    taskId: string,
    browser: Browser,
    why: TaskBrowserStop | undefined,
    returned: boolean,
  ): void {
    // The captain's Stop browser and the task's close end what it may use; any other stop
    // keeps it. A page the captain's own click opened used none of it, so its Return
    // control (`returned`) leaves the task's as it was.
    if (why === "task-closed" || (why === "captain" && !returned)) this.allowed.delete(taskId);
    else if (!browser.captains) {
      if (browser.saved.size === 0) this.allowed.delete(taskId);
      else this.allowed.set(taskId, new Map(browser.saved));
    }
  }

  /** The stopping browser's project folder is served no more; with a reason, Open again may serve it afresh. */
  closeServer(taskId: string, browser: Browser, why: TaskBrowserStop | undefined): void {
    if (browser.server) {
      browser.server.close();
      if (why) this.endedServers.set(taskId, servedOf(browser));
    } else if (why) this.endedServers.delete(taskId);
  }

  /** The browser stopped for a reason, which the captain keeps reading. */
  keep(taskId: string, browser: Browser, why: TaskBrowserStop, fact: TaskBrowserFact): void {
    const ended: StoppedFact = {
      state: "stopped",
      site: fact.site,
      url: keptAddress(browser, fact.url),
      stopped: why,
      at: Date.now(),
      session: this.core.session,
      generation: browser.generation,
    };
    this.ended.set(taskId, ended);
    // Kept with the task, so a restart can still open it again; never once it closed.
    if (why === "task-closed") this.core.options.kept?.remove(taskId);
    else {
      const served = this.endedServers.get(taskId);
      const saved = this.allowed.get(taskId);
      this.core.options.kept?.write(taskId, {
        fact: ended,
        ...(served ? { served } : {}),
        ...(saved ? { saved: Object.fromEntries(saved) } : {}),
      });
    }
    this.core.options.onChange?.(taskId);
  }

  /** The app quits with the browser open: its page is kept with its task as stopped by the quit. */
  keepAtQuit(taskId: string, browser: Browser, fact: TaskBrowserFact): void {
    // A page the captain's own click opened holds none of the task's sign-ins; the task keeps them.
    const saved = browser.captains ? this.allowed.get(taskId) : browser.saved;
    this.core.options.kept?.write(taskId, {
      fact: {
        state: "stopped",
        site: fact.site,
        url: keptAddress(browser, pageAddress(browser)),
        stopped: "gone",
        at: Date.now(),
        quit: true,
        session: this.core.session,
        generation: browser.generation,
      },
      ...(browser.server ? { served: servedOf(browser) } : {}),
      ...(saved?.size ? { saved: Object.fromEntries(saved) } : {}),
    });
  }

  /** The task closed: a browser that had stopped before reads as stopped by the close, and nothing is kept. */
  closeTask(taskId: string): void {
    const ended = this.of(taskId);
    if (ended && ended.stopped !== "task-closed") {
      const { quit: _quit, ...rest } = ended;
      this.ended.set(taskId, { ...rest, stopped: "task-closed" });
      this.core.options.onChange?.(taskId);
    }
    // A closed task's build is not brought back: nothing is kept for it.
    this.restored.add(taskId);
    this.core.options.kept?.remove(taskId);
    this.allowed.delete(taskId);
  }
}
