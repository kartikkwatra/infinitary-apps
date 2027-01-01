import {
  SAVED_SIGN_INS_PER_TASK,
  type TaskBrowserBlock,
  type TaskBrowserFact,
  type TaskBrowserReach,
} from "@shared/taskBrowser";
import {
  addressOf,
  type Browser,
  type BrowsersCore,
  type PageEntry,
  siteOf,
} from "./browserRecord";
import { pageBlock } from "./destinations";
import type { EndedBrowsers } from "./endedBrowsers";
import { onGoogleRefusal } from "./googleRefusal";
import type { PageOutages } from "./pageOutages";

/**
 * A task's browser as the captain reads it (docs/task-browser.md, "The
 * view"): its fact - the site, what the crewmate did last, or why it
 * stopped - with each page's own site and title, and why a page on a
 * refused address is refused. Each fact names its browser by this run's
 * `session` and the browser's generation, which a card's attachment keeps
 * (docs/task-browser.md, "From a card").
 */
export class BrowserFacts {
  constructor(
    private readonly core: BrowsersCore,
    private readonly outages: PageOutages,
    private readonly ended: EndedBrowsers,
  ) {}

  /** One task's browser, open or stopped; absent while it never had one. */
  lifecycleFact(taskId: string): TaskBrowserFact | undefined {
    const browser = this.core.browsers.get(taskId);
    if (!browser) return this.ended.of(taskId);
    const url = addressOf(browser, browser.current);
    const many = browser.pages.length > 1;
    return {
      state: "open",
      site: siteOf(url),
      url,
      title: this.viewTitle(browser, browser.current),
      ...(many
        ? {
            pages: browser.pages.map((entry) => ({
              site: siteOf(addressOf(browser, entry)),
              title: this.viewTitle(browser, entry),
            })),
            page: browser.pages.indexOf(browser.current) + 1,
          }
        : {}),
      ...(browser.did ? { did: browser.did } : {}),
      ...(browser.control !== "crewmate" ? { control: browser.control } : {}),
      ...(browser.request ? { request: browser.request } : {}),
      ...(browser.returns > 0 ? { returned: true as const } : {}),
      ...(browser.captains ? { own: true as const } : {}),
      ...(browser.control === "captain" ? { hold: browser.returns + 1 } : {}),
      ...(browser.control === "captain" && !browser.captains ? { canHide: true as const } : {}),
      ...(browser.saved.size > 0
        ? { saved: [...browser.saved.keys()].slice(-SAVED_SIGN_INS_PER_TASK) }
        : {}),
      ...(browser.kept ? { kept: true as const } : {}),
      ...this.core.grants.ruleOf(browser),
      // What a request card would offer, read before the card pauses the browser.
      ...(browser.control === "crewmate" || browser.control === "waiting"
        ? this.core.grants.offerOf(browser)
        : {}),
      ...(browser.control === "captain" && browser.asking
        ? {
            ask: {
              id: browser.asking.id,
              kind: browser.asking.kind,
              site: browser.asking.site,
              ...(browser.asking.shown ? { allowed: true as const } : {}),
            },
          }
        : {}),
      ...this.core.dialogs.factOf(browser),
      ...(browser.control === "captain" && browser.told?.kind === "passkey"
        ? { told: browser.told }
        : {}),
      ...(browser.control === "captain" && browser.told?.kind === "app"
        ? { toldApp: { site: browser.told.site } }
        : {}),
      ...this.reachOf(browser),
      ...(this.outages.isUnanswered(taskId, browser)
        ? {
            unanswered: true as const,
            ...(this.core.options.starts?.starting(taskId) ? { starting: true as const } : {}),
          }
        : {}),
      ...this.blockOf(browser),
      ...(onGoogleRefusal(addressOf(browser, browser.current), browser.pages[0]?.page.engine)
        ? { googleRefused: true as const }
        : {}),
      ...(this.core.rules().httpLocked ? { httpLocked: true as const } : {}),
      session: this.core.session,
      generation: browser.generation,
    };
  }

  /** A refused call to a program on the browser's computer, as the fact carries it while the captain holds the browser. */
  private reachOf(browser: Browser): { reach?: TaskBrowserReach } {
    const reach = browser.reach;
    if (browser.control !== "captain" || !reach) return {};
    if (reach.kind === "app") return { reach: { id: reach.id, site: reach.site, app: reach.app } };
    return {
      reach: {
        id: reach.id,
        site: reach.site,
        port: reach.port,
        ...(reach.allowed ? { allowed: true as const } : {}),
      },
    };
  }

  /** The page's own address, when the browser refuses it, as the fact carries it. */
  private blockOf(browser: Browser): { blocked?: TaskBrowserBlock; policyBlocked?: true } {
    const block = this.pageBlockOf(browser);
    if (!block) return {};
    return block.kind === "policy" ? { policyBlocked: true } : { blocked: block.kind };
  }

  /** Why the current page's own address is refused, so it shows the browser's refusal; nothing otherwise. */
  pageBlockOf(browser: Browser, entry = browser.current): ReturnType<typeof pageBlock> {
    return pageBlock(
      addressOf(browser, entry),
      new Set([...browser.origins, ...browser.reached]),
      (host) => this.core.listed(host),
      browser.insecure,
      this.core.rules(),
    );
  }

  /**
   * A page's title as the captain's view reads it. The browser's refusal of
   * an address has no title of its own and takes that address, whose query
   * may carry a sign-in's code: it reads as the refused host and port.
   */
  private viewTitle(browser: Browser, entry: PageEntry): string {
    const title = entry.page.title().trim();
    const block = this.pageBlockOf(browser, entry);
    return block && title && entry.page.url().includes(title) ? block.host : title;
  }
}
