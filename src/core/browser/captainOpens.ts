import { HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { said } from "@shared/i18n/said";
import type { TaskBrowserCommandResult, TaskBrowserHandle } from "@shared/taskBrowser";
import type { BrowserControl } from "./browserControl";
import { browserPolicyResult } from "./browserPolicy";
import {
  type Browser,
  type BrowsersCore,
  browserCountWord,
  loadWithinBound,
} from "./browserRecord";
import { checkOpenable, originKey } from "./destinations";
import type { EndedBrowsers } from "./endedBrowsers";
import { captainEngineRefusal } from "./engineRefusal";
import type { PageOutages } from "./pageOutages";
import { type ProjectServer, serveProjectFolder } from "./projectServer";
import type { ProjectPage } from "./taskBrowserOptions";

const reopenGone = () => ({ ok: false as const, text: "This task has no browser to open again." });

/**
 * What the captain opens in a task's browser: a page from the project
 * (docs/task-browser.md, "A page from the project") and Open again on a
 * stopped one ("The view"). Each waits its turn behind the crewmate's
 * commands, refuses in words, and closes a project folder's server it
 * started for a browser that never came to be.
 */
export class CaptainOpens {
  constructor(
    private readonly core: BrowsersCore,
    private readonly control: BrowserControl,
    private readonly outages: PageOutages,
    private readonly ended: EndedBrowsers,
  ) {}

  /**
   * The captain's click on a page from the task's project
   * (docs/task-browser.md, "A page from the project"): the page opens in the
   * task's own browser with him in control. A browser its crewmate has open
   * is taken first, as Take control takes it; with none open - stopped,
   * never opened, or its task closed - a fresh one starts that is his from
   * the start. The project folder is served on a loopback address of its own
   * whose origin the browser registers, and that server closes with it. The
   * answer names the browser, for the view to open on.
   */
  async openPage(
    taskId: string,
    page: ProjectPage,
  ): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> {
    const cancelled = this.core.policyCancellation();
    if (cancelled()) return browserPolicyResult();
    const open = this.core.browsers.get(taskId);
    if (open) {
      const taken = await this.control.takeControl(taskId);
      if (cancelled()) return browserPolicyResult();
      if (!taken.ok) return taken;
      return this.core.serial(taskId, () => this.loadPage(taskId, open, page, cancelled));
    }
    return this.core.serial(taskId, async () => {
      if (this.core.browsers.has(taskId)) {
        return { ok: false, text: "This task's browser opened meanwhile; press the button again." };
      }
      if (this.core.full()) {
        return {
          ok: false,
          text: m.cardBrowserFullPress({
            count: this.core.max,
            number: browserCountWord(this.core.max),
          }),
        };
      }
      const server = cancelled() ? undefined : await this.serveFolder(page.folder);
      if (cancelled()) {
        server?.close();
        return browserPolicyResult();
      }
      if (!server) return { ok: false, text: `${HERE.This} could not serve this project's files.` };
      const browser = await this.core.start(
        taskId,
        `${server.origin}/${page.path}`,
        said("recordNoteHostBrowserProjectPageOpened", { path: page.path }),
        { captains: true, cancelled },
      );
      if (!browser) {
        server.close();
        if (cancelled()) return browserPolicyResult();
        const refused = this.core.engineRefusal(taskId);
        return {
          ok: false,
          text: refused
            ? captainEngineRefusal(refused)
            : `${HERE.This} could not open a browser for this task right now.`,
        };
      }
      return this.loadPage(taskId, browser, page, cancelled, server);
    });
  }

  private async serveFolder(folder: string): Promise<ProjectServer | undefined> {
    try {
      return await (this.core.options.serve ?? serveProjectFolder)(folder);
    } catch {
      return undefined;
    }
  }

  private async loadPage(
    taskId: string,
    browser: Browser,
    page: ProjectPage,
    cancelled: () => boolean,
    given?: ProjectServer,
  ): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> {
    const stopped = () =>
      this.core.browsers.get(taskId) !== browser || browser.control !== "captain";
    const stoppedResult = {
      ok: false as const,
      text: "This task's browser stopped before the page opened.",
    };
    if (cancelled() || stopped()) {
      given?.close();
      return cancelled() ? browserPolicyResult() : stoppedResult;
    }
    let server = given;
    if (!server) {
      if (browser.server?.folder === page.folder) server = browser.server;
      else server = await this.serveFolder(page.folder);
    }
    if (cancelled() || stopped()) {
      if (server !== browser.server) server?.close();
      return cancelled() ? browserPolicyResult() : stoppedResult;
    }
    if (!server) return { ok: false, text: `${HERE.This} could not serve this project's files.` };
    if (browser.server !== server) {
      browser.server?.close();
      browser.server = server;
    }
    browser.origins.add(originKey(new URL(server.origin)));
    const url = `${server.origin}/${page.path}`;
    browser.firstUrl = url;
    const entry = browser.current;
    await loadWithinBound(this.core.timer, entry, entry.page.load(url));
    if (cancelled()) return browserPolicyResult();
    if (stopped()) return stoppedResult;
    this.core.options.onChange?.(taskId);
    return { ok: true, handle: { session: this.core.session, generation: browser.generation } };
  }

  /**
   * The captain's Open again: a fresh browser, signed in only where the
   * task may use a kept sign-in, at the page the stopped one was on. Its crewmate is told once.
   */
  reopen(taskId: string): Promise<TaskBrowserCommandResult> {
    const cancelled = this.core.policyCancellation();
    return this.core.serial(taskId, async () => {
      if (cancelled()) return browserPolicyResult();
      const result = await this.reopenNow(taskId, cancelled);
      return cancelled() ? browserPolicyResult() : result;
    });
  }

  private async reopenNow(
    taskId: string,
    cancelled: () => boolean,
  ): Promise<TaskBrowserCommandResult> {
    if (this.core.browsers.has(taskId)) return { ok: true };
    const ended = this.ended.of(taskId);
    if (!ended || ended.stopped === "task-closed") {
      return reopenGone();
    }
    // A page from the project opens again from a fresh server for its folder.
    const served = this.ended.served(taskId);
    const server =
      served && ended.url.startsWith(`${served.origin}/`)
        ? await this.serveFolder(served.folder)
        : undefined;
    if (cancelled() || this.ended.of(taskId) !== ended) {
      server?.close();
      return cancelled() ? browserPolicyResult() : reopenGone();
    }
    if (served && ended.url.startsWith(`${served.origin}/`) && !server) {
      return { ok: false, text: `${HERE.This} could not serve this project's files.` };
    }
    const address =
      served && server ? `${server.origin}${ended.url.slice(served.origin.length)}` : ended.url;
    await this.core.readSites(taskId);
    if (cancelled() || this.ended.of(taskId) !== ended) {
      server?.close();
      return cancelled() ? browserPolicyResult() : reopenGone();
    }
    const check = checkOpenable(address, (host) => this.core.listed(host), this.core.rules());
    if (!check.ok) {
      server?.close();
      return { ok: false, text: check.reason };
    }
    if (this.core.full()) {
      server?.close();
      return {
        ok: false,
        text: m.cardBrowserFullOpen({
          count: this.core.max,
          number: browserCountWord(this.core.max),
        }),
      };
    }
    const why = this.core.stopped.get(taskId);
    const browser = await this.core.start(
      taskId,
      check.url.href,
      said("recordNoteHostBrowserOpenedAgain", { origin: check.url.origin }),
      // A browser his own click started opens again as his.
      {
        captains: Boolean(server && served?.captains),
        cancelled,
        stillOpening: () => this.ended.of(taskId) === ended,
      },
    );
    if (!browser) {
      server?.close();
      if (this.ended.of(taskId) !== ended) return reopenGone();
      const refused = this.core.engineRefusal(taskId);
      return {
        ok: false,
        text: refused
          ? captainEngineRefusal(refused)
          : `${HERE.This} could not open a browser for this task right now.`,
      };
    }
    if (cancelled() || this.core.browsers.get(taskId) !== browser) {
      server?.close();
      return cancelled() ? browserPolicyResult() : reopenGone();
    }
    this.core.stopped.delete(taskId);
    if (server) browser.server = server;
    if (check.origin) browser.origins.add(check.origin);
    // i18n-exempt: the crewmate's tool answer, served only to a model
    browser.notices.notice = `${why ? `Your earlier browser ${why}. ` : ""}The captain opened this task's browser again at ${check.url.href}: a fresh one, ${browser.saved.size > 0 ? "where the captain's sign-ins this task may use stay" : "with nothing signed in"}.`;
    this.core.touch(taskId, browser);
    const entry = browser.current;
    const outcome = await loadWithinBound(this.core.timer, entry, entry.page.load(check.url.href));
    if (!outcome.ok) entry.moved = undefined;
    this.core.options.onChange?.(taskId);
    // The captain waits at its page: whether anything answers there.
    await this.outages.checkAnswers(taskId, browser, { wake: true });
    return { ok: true };
  }
}
