import { randomUUID } from "node:crypto";
import { type BrowserRules, NO_BROWSER_RULES } from "@shared/browserRules";
import { type Said, said } from "@shared/i18n/said";
import { listsPrivateSite, privateSitesOnBoth } from "@shared/privateSites";
import type {
  OfferedSignIn,
  SavedSignIn,
  TaskBrowserAskAnswer,
  TaskBrowserCommandResult,
  TaskBrowserFact,
  TaskBrowserHandle,
  TaskBrowserInput,
  TaskBrowserInputResult,
  TaskBrowserPlaces,
  TaskBrowserRequest,
  TaskBrowserReturn,
  TaskBrowserSize,
  TaskBrowserStop,
} from "@shared/taskBrowser";
import {
  type HostBrowserPage,
  type HostBrowserViewport,
  HostEngineRefused,
  type HostLoadOutcome,
} from "../host";
import type { PageKeys } from "../secrets/bringSource";
import { auditDownload, auditSender } from "./browserAudit";
import { BrowserControl } from "./browserControl";
import { BrowserFacts } from "./browserFacts";
import { taskBrowserLimit, thisComputerSize } from "./browserLimit";
import { browserPolicyRefusal, browserPolicyResult } from "./browserPolicy";
import {
  addressOf,
  allowsHttp,
  type Browser,
  type BrowsersCore,
  heldRefusal,
  insideOnly,
  loadWithinBound,
  type PageEntry,
  pageAddress,
  Queues,
  sameSize,
  servesPort,
  shown,
  signedIn,
  siteOf,
  tellPages,
  titleOf,
  toldApp,
} from "./browserRecord";
import { CaptainInput } from "./captainInput";
import { CaptainOpens } from "./captainOpens";
import { type ConnectionGuardHandle, startConnectionGuard } from "./connectionGuard";
import {
  type BrowserAnswer,
  CrewmateCommands,
  refused,
  stoppedFirst,
  stoppedOpening,
} from "./crewmateCommands";
import { type CrewmateTurn, CrewmateTurns } from "./crewmateTurns";
import { decidePageRequest, headersOf, originKey } from "./destinations";
import { PageDiagnostics } from "./diagnostics";
import { EndedBrowsers } from "./endedBrowsers";
import { saveDownload } from "./evidenceFiles";
import { HiddenKeys } from "./hiddenKeys";
import { HomeAnswers } from "./homeAnswers";
import { RefBook } from "./outline";
import { PageActions } from "./pageActions";
import { answerProbeOf } from "./pageAnswers";
import { PageDialogs } from "./pageDialogs";
import { PageEvents } from "./pageEvents";
import { downloadsOffWords, PageNotices, refusalWords } from "./pageNotices";
import { PageOutages } from "./pageOutages";
import type { BrowserWatchWants } from "./pagePictures";
import { startAfterOpen, startBeforeOpen, startMissing } from "./pageStartSteps";
import { PageWatchers } from "./pageWatchers";
import { pagePlaces } from "./places";
import { SavedSignInGrants } from "./savedSignInGrants";
import { SiteAsks } from "./siteAsks";
import type {
  BrowserFrameSink,
  CrewmateBrowser,
  ProjectPage,
  TaskBrowsersOptions,
} from "./taskBrowserOptions";

export type {
  BrowserFrameSink,
  BrowserReturned,
  BrowserSlotFree,
  CrewmateBrowser,
  PageUnanswered,
  ProjectPage,
  TaskBrowsersOptions,
} from "./taskBrowserOptions";

/**
 * Each task's own browser (docs/task-browser.md): the one owner of every
 * task browser page this Mac runs, keyed by the task that opened it.
 *
 * A crewmate opens its task's browser on a public website or a page a
 * project serves on this Mac, reads it as an outline with refs, acts on it
 * with real input, photographs it into its evidence folder, and closes it.
 * The browser stays open across the crewmate's turns until it closes it,
 * its task closes, it sits unused for half an hour, or the app quits;
 * whatever stopped it is told to the crewmate once, and the next open is a
 * fresh browser, signed in only where the captain let the task use a kept
 * sign-in. At most the computer's own limit run at once (`browserLimit.ts`):
 * the next one is refused in words, never made room for by stopping
 * another.
 *
 * Policy lives here, effects in the host (`HostTaskBrowser`): which request
 * a page may make (`destinations.ts`), which address its connections may
 * reach (each browser's own connection guard, `connectionGuard.ts`), what
 * the crewmate reads (`outline.ts`), and every refusal's words. One command
 * runs at a time per task, each within a bound, so a stuck page answers in
 * words rather than holding the crewmate's turn; its stop alone goes ahead
 * (`crewmateTurns.ts`). Its owners each hold one
 * typed view of it (`BrowsersCore`, `browserRecord.ts`): the crewmate's
 * commands (`crewmateCommands.ts`), its actions on a page
 * (`pageActions.ts`), the signed-in sites it allows and the kept profile
 * they live in (`savedSignInGrants.ts`), what a browser keeps to tell its crewmate
 * (`pageNotices.ts`), the files it writes (`evidenceFiles.ts`), a site's asks
 * of its pages (`siteAsks.ts`), whether anything answers at its page's
 * loopback address (`pageOutages.ts`), the captain's own input while
 * holding the page (`captainInput.ts`), who holds it and the crewmate's
 * request for help (`browserControl.ts`), what the captain reads of it
 * (`browserFacts.ts`), who watches it and the room a view gives its page
 * (`pageWatchers.ts`), the captain's own opens (`captainOpens.ts`), what
 * stays of it once it stopped (`endedBrowsers.ts`), and what each of its
 * pages does, a second page included (`pageEvents.ts`).
 *
 * The captain reads each task's browser here too (docs/task-browser.md,
 * "The view"): its fact - the site, what the crewmate did last, or why it
 * stopped - and, while the view is shown, pictures of the page. Watching
 * keeps a browser from stopping for being unused. The captain may stop a
 * browser and open a stopped one again, fresh; its crewmate is told once.
 *
 * The captain may take control of a browser and hand it back
 * (docs/task-browser.md, "Taking control"), and a crewmate may ask him to
 * ("Asking for help"). While he holds it, its crewmate's commands refuse,
 * nothing the page says is kept for the crewmate, nothing he types is kept
 * anywhere, and it never stops for being unused. Returning it forgets every
 * ref and wakes the crewmate once, through its task's inbox.
 *
 * A page may open a second page - a sign-in, a bank's check - which opens
 * inside the same browser (docs/task-browser.md, "A second page"): the
 * crewmate's commands move to it, and the captain's view names each page
 * by its own site. Once the captain has handed a browser back it may hold
 * his sign-in, so it keeps only what the task needs ("A signed-in page"):
 * a picture needs the crewmate's reason, a page's error words and the
 * details of its addresses are not passed on.
 *
 * The captain may save a site's sign-in on this Mac while handing a browser
 * back, and let a later task's browser use it from its request card
 * (docs/task-browser.md, "Signed-in sites"). A browser starts with none:
 * the captain's one click copies that one site's cookies and page storage
 * in and hands the page back, and the browser copies them back into the
 * save when it stops.
 * Removing a saved sign-in signs out every browser using it.
 */

/**
 * The longest an installed browser under the organization's policy key is
 * carried by its guard without the sign-in while it starts, as long as the
 * host waits for its forced extensions.
 */
const UNSIGNED_INSTALL_MS = 30_000;
/** A browser no command touched for this long stops, and says so on its task's record. */
export const TASK_BROWSER_IDLE_MS = 30 * 60 * 1000;

export { RETURNED_NOTICE } from "./browserControl";
export { FORM_RESEND_CAPTAIN_WORDS } from "./captainInput";

const defaultTimer = (ms: number, fn: () => void): (() => void) => {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return () => clearTimeout(handle);
};

/**
 * Whether a browser's crewmate opened a loopback origin at this host and
 * port, a page's own move reached it, or the captain let a page call it with
 * Allow once: the guard asks this for any page's socket, since it never
 * knows which page asked, so the engine's own request check is what keeps
 * an allowed port to the page's origin, except for Chrome's websockets,
 * which its pausing never sees: any page of that browser, or of any
 * browser in the kept profile, whose shared guard asks every kept browser,
 * may open one to an allowed port (docs/task-browser.md, "A program on the
 * browser's computer").
 */
function reachesOrigin(browser: Browser, host: string, port: number): boolean {
  // A name the address parser refuses is no origin anyone opened.
  return ["http:", "https:"].some((scheme) => {
    const url = URL.parse(`${scheme}//${host}:${port}`);
    if (url === null) return false;
    const key = originKey(url);
    return (
      browser.origins.has(key) ||
      browser.reached.has(key) ||
      [...(browser.reachAllowed ?? [])].some((pair) => pair.endsWith(` ${key}`))
    );
  });
}

export class TaskBrowsers {
  private readonly browsers = new Map<string, Browser>();
  /** Why each task's last open failed under the managed key, until it is told. */
  private readonly engineRefusals = new Map<string, HostEngineRefused>();
  /** Why a task's last browser stopped, told to its crewmate once. */
  private readonly stopped = new Map<string, string>();
  /**
   * The tasks whose crewmate's open the limit refused, in the order they
   * were refused, until a browser here stops and wakes them or they open one
   * (docs/task-browser.md, "What a crewmate has").
   */
  private readonly waiting = new Set<string>();
  /** Browsers whose start has claimed room under the limit and not yet opened or failed. */
  private starting = 0;
  /** The app quits: no room it frees is offered to anyone, since nothing opens again in this run. */
  private quitting = false;
  /** How many browsers each task has had in this run: the next one's generation follows. */
  private readonly generations = new Map<string, number>();
  /**
   * The last ref book each task's browsers numbered in this run: the next
   * page read takes the next number, so a ref from any earlier page, the
   * other page or an earlier browser never names an element on this one.
   */
  private readonly books = new Map<string, number>();
  /**
   * This run of the task browsers, new each time the app starts: with a
   * generation it names one browser, so a card emitted before a restart
   * never points at a browser opened after it.
   */
  readonly session: string;
  /** One command at a time per task, in the order they came but for a stop that ends the running one. */
  private readonly queues = new Queues<string>();
  /** What each task's crewmate asked and has not been answered, so its stop can end it. */
  private readonly turns = new CrewmateTurns();
  /**
   * A click at a control's place, or a resize, one at a time per browser:
   * neither starts while the other runs, so a page never moves between a
   * command finding a control and pressing it.
   */
  private readonly steady = new Queues<Browser>();
  private readonly max: number;
  private readonly idleMs: number;
  private readonly timer: (ms: number, fn: () => void) => () => void;
  private readonly commands: CrewmateCommands;
  private readonly actions: PageActions;
  private readonly grants: SavedSignInGrants;
  private readonly asks: SiteAsks;
  private readonly dialogs: PageDialogs;
  private readonly outages: PageOutages;
  private readonly ended: EndedBrowsers;
  private readonly facts: BrowserFacts;
  private readonly watchers: PageWatchers;
  private readonly opens: CaptainOpens;
  private readonly captain: CaptainInput;
  private readonly control: BrowserControl;
  private readonly events: PageEvents;
  private readonly keys: HiddenKeys;
  /** The private sites list as last read: what the guard and the policy check a name against. */
  private sites: readonly string[] = [];
  private readonly siteAnswers = new HomeAnswers();
  /**
   * The kept profile's one connection guard (docs/task-browser.md,
   * "Signed-in sites"): every kept page shares the engine's one profile,
   * so they share its way to the internet. It starts with the first kept
   * page and closes as the app quits.
   */
  private policyEpoch = 0;
  private keptGuard?: Promise<ConnectionGuardHandle | undefined>;

  constructor(private readonly options: TaskBrowsersOptions) {
    this.max = options.max ?? taskBrowserLimit(thisComputerSize());
    this.idleMs = options.idleMs ?? TASK_BROWSER_IDLE_MS;
    this.timer = options.timer ?? defaultTimer;
    this.session = options.session ?? randomUUID();
    // The core exists before its owners; they read each other through it once built.
    const core: BrowsersCore = {
      options,
      session: this.session,
      browsers: this.browsers,
      stopped: this.stopped,
      waiting: this.waiting,
      max: this.max,
      full: () => this.full(),
      policyCancellation: () => this.policyCancellation(),
      timer: this.timer,
      lastBook: (taskId) => this.books.get(taskId) ?? 0,
      fact: (taskId) => this.fact(taskId),
      isHandled: (browser, handle) => this.isHandled(browser, handle),
      start: (taskId, url, opened, startOptions) => this.start(taskId, url, opened, startOptions),
      engineRefusal: (taskId) => this.takeEngineRefusal(taskId),
      moveProfile: (taskId, browser, kept, url, replaced) =>
        this.moveProfile(taskId, browser, kept, url, replaced),
      stop: (taskId, why, returned) => this.stop(taskId, why, returned),
      select: (taskId, browser, entry) => this.select(taskId, browser, entry),
      dropPage: (taskId, browser, entry) => this.dropPage(taskId, browser, entry),
      touch: (taskId, browser) => this.touch(taskId, browser),
      handBackBooks: (taskId, browser) => this.handBackBooks(taskId, browser),
      handBack: (taskId, browser, back) => this.control.handBack(taskId, browser, back),
      serial: (taskId, run) => this.queues.run(taskId, run),
      listed: (hostname) => listsPrivateSite(this.sites, hostname),
      rules: () => this.rules(),
      readSites: (taskId) => this.readSites(taskId),
      steadily: (browser, run) => this.steady.run(browser, run),
      newBook: (taskId) => this.newBook(taskId),
      pageBlockOf: (browser, entry) => this.facts.pageBlockOf(browser, entry),
      endHttp: (browser) => this.endHttp(browser),
      get commands() {
        return commands;
      },
      get grants() {
        return grants;
      },
      get asks() {
        return asks;
      },
      get dialogs() {
        return dialogs;
      },
    };
    const commands = new CrewmateCommands(core);
    const grants = new SavedSignInGrants(core);
    const asks = new SiteAsks(core);
    const dialogs = new PageDialogs(core);
    this.commands = commands;
    this.actions = new PageActions(core);
    this.grants = grants;
    this.asks = asks;
    this.dialogs = dialogs;
    this.outages = new PageOutages(core);
    this.captain = new CaptainInput(core);
    this.control = new BrowserControl(core);
    this.ended = new EndedBrowsers(core);
    this.facts = new BrowserFacts(core, this.outages, this.ended);
    this.watchers = new PageWatchers(core, this.outages);
    this.opens = new CaptainOpens(core, this.control, this.outages, this.ended);
    this.events = new PageEvents(core);
    this.keys = new HiddenKeys(core);
  }

  /**
   * Read the private sites list again; an unreadable one keeps the last read,
   * which a computer that runs work starts empty, so it refuses as before.
   */
  private async readSites(taskId: string): Promise<void> {
    const read = this.options.privateSites;
    if (!read) return;
    try {
      await this.siteAnswers.newest(
        taskId,
        async () => read(taskId),
        (sites) => this.takeSites(sites),
        (sites) => this.takeSites(privateSitesOnBoth(this.sites, sites)),
      );
    } catch {
      // The home out of reach, or one without the list: the last read stands.
    }
  }

  /**
   * The captain changed the private sites list. On a computer that runs work
   * this word can arrive after an answer the home gave later, so it only takes
   * sites away, at once; a site it adds is reached once the list is read again.
   */
  privateSitesChanged(sites: readonly string[]): void {
    this.siteAnswers.changed();
    this.takeSites(privateSitesOnBoth(this.sites, sites));
    const [task = this.siteAnswers.askedFor] = this.browsers.keys();
    if (task !== undefined) void this.readSites(task);
  }

  /** Checks every name against `sites` from now on, and ends each connection to one no longer listed. */
  private takeSites(sites: readonly string[]): void {
    this.sites = [...sites];
    for (const browser of this.browsers.values()) browser.guard?.recheck?.();
    void this.keptGuard?.then((guard) => guard?.recheck?.());
  }

  policyChanged(): void {
    const disabled = this.disabled();
    if (disabled) {
      this.policyEpoch += 1;
      this.waiting.clear();
      this.options.starts?.stopAll();
      const guard = this.keptGuard;
      this.keptGuard = undefined;
      void guard?.then((handle) => handle?.close());
    }
    for (const [taskId, browser] of [...this.browsers]) {
      if (disabled) {
        const site = siteOf(pageAddress(browser));
        this.stop(taskId);
        this.outages.forget(taskId);
        if (!browser.captains && browser.control !== "crewmate") {
          this.options.onReturned?.(taskId, {
            site,
            cancelled: { session: this.session, generation: browser.generation },
            once: `${this.session}:${taskId}:${browser.generation}:disableBrowser`,
          });
        }
      }
      this.options.onChange?.(taskId);
    }
  }

  private disabled(): boolean {
    return this.options.disabled?.() === true;
  }

  private policyCancellation(): () => boolean {
    const epoch = this.policyEpoch;
    return () => this.disabled() || epoch !== this.policyEpoch;
  }

  get openCount(): number {
    return this.browsers.size;
  }

  isOpen(taskId: string): boolean {
    return this.browsers.has(taskId);
  }

  /** One task's browser as the captain reads it; absent while it never had one. */
  fact(taskId: string): TaskBrowserFact | undefined {
    return this.disabled() ? undefined : this.lifecycleFact(taskId);
  }

  /** The same fact while an administrator has task browsers off, for the closes that turn-off makes. */
  lifecycleFact(taskId: string): TaskBrowserFact | undefined {
    return this.facts.lifecycleFact(taskId);
  }

  /**
   * The organization's rules for this computer's browsers, read as each
   * asks (docs/task-browser.md, "An organization's rules"). A read that
   * throws holds the strictest rules, since this cannot tell what the
   * organization set: every page refused, downloads off, no Open over http.
   */
  private rules(): BrowserRules {
    try {
      return this.options.rules?.() ?? NO_BROWSER_RULES;
    } catch {
      return { blocked: ["*"], allowed: [], headers: [], downloadsOff: true, httpLocked: true };
    }
  }

  /**
   * Whether a task's browser is in the captain's hands: paused for his
   * help, being taken, or his. Its return is the crewmate's next wake, so
   * the idle ladder reads the task as his turn.
   */
  withCaptain(taskId: string): boolean {
    const control = this.browsers.get(taskId)?.control;
    return control !== undefined && control !== "crewmate";
  }

  /** The captain watches a task's browser, across a stop and an Open again, until the answered unwatch (`pageWatchers.ts`). */
  watch(taskId: string, sink: BrowserFrameSink, wants?: BrowserWatchWants): () => void {
    return this.watchers.watch(taskId, sink, wants);
  }

  /** A maximized view gives the page its room, or takes it back with null (`pageWatchers.ts`). */
  sizeView(taskId: string, sink: BrowserFrameSink, size: TaskBrowserSize | null): void {
    this.watchers.sizeView(taskId, sink, size);
  }

  /** The captain's Stop browser: its pages, history and site data go at once. */
  stopByCaptain(taskId: string): TaskBrowserCommandResult {
    if (!this.browsers.has(taskId)) {
      return { ok: false, text: "This task's browser is not running." };
    }
    this.stop(taskId, "captain");
    this.stopped.set(taskId, "was stopped by the captain");
    this.options.note?.(taskId, said("recordNoteHostBrowserStopped"));
    return { ok: true };
  }

  /** The captain's Open again on a stopped browser (`captainOpens.ts`). */
  reopen(taskId: string): Promise<TaskBrowserCommandResult> {
    return this.opens.reopen(taskId);
  }

  /** The captain's click on a page from the task's project (`captainOpens.ts`). */
  openPage(
    taskId: string,
    page: ProjectPage,
  ): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> {
    return this.opens.openPage(taskId, page);
  }

  /**
   * The browser one task's crewmate drives. Each command asks, as it starts,
   * whether the captain holds the browser, so a command queued behind the
   * one running when he took it refuses too.
   */
  forTask(taskId: string): CrewmateBrowser {
    const commands = this.commands;
    const policy = () => (this.disabled() ? browserPolicyRefusal() : undefined);
    const queued = (work: () => Promise<BrowserAnswer>) => this.queues.run(taskId, work);
    const ask = (ends: boolean, run: () => BrowserAnswer | Promise<BrowserAnswer>) =>
      this.turns.ask(
        taskId,
        ends,
        queued,
        async () => policy() ?? this.control.held(taskId) ?? run(),
        stoppedFirst,
      );
    const open = async (
      turn: CrewmateTurn,
      { start: asked, ...input }: Parameters<CrewmateBrowser["navigate"]>[0],
      inOrder: (work: () => Promise<BrowserAnswer>) => Promise<BrowserAnswer>,
    ): Promise<BrowserAnswer> => {
      if (this.disabled()) return browserPolicyRefusal();
      const off = this.policyCancellation();
      const cancelled = () => off() || turn.stopped();
      const { starts } = this.options;
      const probe = answerProbeOf(this.options, taskId);
      // A saved start runs before the queue: the captain's moves never wait behind a build.
      const before =
        asked && !this.control.held(taskId)
          ? await startBeforeOpen({ taskId, url: input.url, asked, starts, probe, cancelled })
          : undefined;
      if (off()) return browserPolicyRefusal();
      if (before && "refused" in before) return refused(before.refused);
      const answer = await inOrder(async () => {
        if (cancelled()) return browserPolicyRefusal();
        return this.control.held(taskId) ?? (await commands.navigate(taskId, input, cancelled));
      });
      if (off()) return browserPolicyRefusal();
      return startAfterOpen(taskId, answer, before, this.browsers.has(taskId), starts);
    };
    return {
      navigate: (input) =>
        this.turns
          .open(taskId, queued, (turn, inOrder) => open(turn, input, inOrder), stoppedFirst)
          .finally(() => this.outages.answeredAgain(taskId)),
      inspect: (input) => ask(true, () => commands.inspect(taskId, input)),
      act: (input) => ask(false, () => this.actions.act(taskId, input)),
      capture: (input) => ask(false, () => commands.capture(taskId, input)),
      // A crewmate whose request still waits may withdraw it, keeping the browser, or stop it.
      close: (input) => {
        const refusal = () => policy() ?? this.control.held(taskId, { waiting: false });
        if (input?.withdraw || input?.page !== undefined) {
          return this.turns.ask(
            taskId,
            false,
            queued,
            async () =>
              refusal() ??
              (input.withdraw ? this.control.withdraw(taskId) : commands.close(taskId, input.page)),
            stoppedFirst,
          );
        }
        return this.turns.stop(taskId, queued, {
          refusal,
          open: () => this.browsers.has(taskId),
          close: () => commands.close(taskId),
          opening: stoppedOpening,
        });
      },
      pages: () => ask(true, () => commands.pages(taskId)),
    };
  }

  /** The crewmate asks the captain to take over (`browserControl.ts`). */
  requestHelp(
    taskId: string,
    request: TaskBrowserRequest & { site: string },
  ): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> {
    return this.disabled()
      ? Promise.resolve(browserPolicyResult())
      : this.control.requestHelp(taskId, request);
  }

  /** The captain's Take control (`browserControl.ts`). */
  takeControl(taskId: string, handle?: TaskBrowserHandle): Promise<TaskBrowserCommandResult> {
    return this.control.takeControl(taskId, handle);
  }

  /** The captain's Return control (`browserControl.ts`). */
  returnControl(
    taskId: string,
    handle: TaskBrowserHandle,
    options: TaskBrowserReturn = {},
  ): Promise<TaskBrowserCommandResult> {
    return this.control.returnControl(taskId, handle, options);
  }

  /** The captain's own input while holding the page (`captainInput.ts`). */
  captainInput(taskId: string, input: TaskBrowserInput): Promise<TaskBrowserInputResult> {
    return this.disabled()
      ? Promise.resolve(browserPolicyResult())
      : this.captain.input(taskId, input);
  }

  /**
   * What the outline of the task's page names on screen now (docs/task-browser.md,
   * "Pointing at a page"): read once when the captain's Point at holds the page's
   * picture, through the same read the crewmate's outline takes. Names only, with a
   * key hidden where the crewmate's own reads hide it; nothing is recorded.
   */
  async places(taskId: string): Promise<TaskBrowserPlaces> {
    const browser = this.browsers.get(taskId);
    // A mark on a page the captain hid leaves with no name from it, as the crewmate reads none.
    if (!browser || browser.current.hidden) return { ok: false };
    try {
      const nodes = await browser.current.page.nodes();
      const size = { width: browser.size.width, height: browser.size.height };
      // A mark made while the captain holds the browser reads as its crewmate's next read will.
      const held = browser.control === "captain";
      const hides = held || signedIn(browser);
      return {
        ok: true,
        ...size,
        // The address and title as the crewmate's own reads give them (`shown`, `titleOf`).
        url: shown(browser, addressOf(browser, browser.current), held).slice(0, 2_048),
        title: titleOf(browser, browser.current, held).slice(0, 240),
        places: pagePlaces(nodes, size, { typedOnly: hides, hideKeys: hides }),
      };
    } catch {
      return { ok: false };
    }
  }

  /**
   * Whether the captain's window is on the computer the task's browser runs
   * on, and, when the caller can say, whether it shows a page's dialog
   * (docs/task-browser.md, "A page's dialog").
   */
  captainAt(
    taskId: string,
    here: boolean,
    showsDialogs?: boolean,
    picker?: Browser["picker"],
  ): void {
    const browser = this.browsers.get(taskId);
    if (browser && browser.picker?.deviceId !== picker?.deviceId) {
      browser.picker = picker;
      for (const entry of browser.pages) entry.captainChooser = undefined;
    }
    this.asks.captainAt(taskId, here);
    if (showsDialogs !== undefined) this.dialogs.captainShows(taskId, showsDialogs);
  }

  /** The captain's answer to what the task's page asks now. */
  answerAsk(
    taskId: string,
    handle: TaskBrowserHandle,
    id: number,
    answer: TaskBrowserAskAnswer,
  ): Promise<TaskBrowserCommandResult> {
    return this.asks.answerAsk(taskId, handle, id, answer);
  }

  /** The signed-in sites this computer keeps, by site, as Settings lists them. */
  savedSignIns(): SavedSignIn[] {
    return this.grants.list();
  }

  /** The signed-in site a request card may offer for the site the task's browser is on. */
  savedSignInFor(taskId: string, site: string): OfferedSignIn | undefined {
    return this.grants.offerFor(taskId, site);
  }

  /** The crewmate said the signed-in site its browser was given did not sign the page in. */
  markSavedSignInFailed(taskId: string, site: string): boolean | "blocked" {
    return this.grants.markFailed(taskId, site);
  }

  /** The captain's rule for a signed-in site: later tasks use it without asking, or ask him. */
  allowAutomaticSignIn(site: string, id: string, automatic: boolean): TaskBrowserCommandResult {
    return this.grants.allowAutomatic(site, id, automatic);
  }

  /** The captain's click on a request card's signed-in site. */
  grantSavedSignIn(
    taskId: string,
    handle: TaskBrowserHandle,
    offered?: string,
  ): Promise<TaskBrowserCommandResult> {
    return this.grants.grant(taskId, handle, offered);
  }

  /** The captain's Remove in Settings: the kept profile signs the site out. */
  removeSavedSignIn(site: string): Promise<TaskBrowserCommandResult> {
    return this.grants.remove(site);
  }

  /** The captain's Remove all in Settings: this computer signs out of every site (docs/task-browser.md, "Signed-in sites"). */
  removeAllSavedSignIns(): Promise<TaskBrowserCommandResult> {
    return this.grants.removeAll();
  }

  /** Whether the captain's handle names this browser; no handle is the one there is. */
  private isHandled(browser: Browser, handle: TaskBrowserHandle | undefined): boolean {
    return (
      handle === undefined ||
      (handle.session === this.session && handle.generation === browser.generation)
    );
  }

  /**
   * The captain's Open over http allowances go (docs/task-browser.md, "Open
   * over http"), at Return control or a stop, and every connection its guard
   * carried for one ends.
   */
  private endHttp(browser: Browser): void {
    browser.heldPrivate.clear();
    if (browser.insecure.size === 0) return;
    browser.insecure.clear();
    browser.guard?.recheck?.();
    if (browser.kept) void this.keptGuard?.then((guard) => guard?.recheck?.());
  }

  /** The keys a task's own signed-in page hides, for a bring's card and press alone (docs/secrets.md, "Bringing a key a website shows"). */
  get pageKeys(): PageKeys {
    return this.keys;
  }

  /** A page this computer serves with no saved start for it: emit_card says so in one line. */
  unstarted(taskId: string): boolean {
    const served = this.browsers.get(taskId)?.server ?? this.ended.served(taskId);
    return !served && startMissing(this.options.starts, taskId, this.fact(taskId)?.url);
  }

  /** A turn of the task's crewmate began or ended: a build the host started lives through it. */
  turn(taskId: string, running: boolean): void {
    if (!this.disabled()) this.options.starts?.turn(taskId, running, this.browsers.has(taskId));
  }

  /** Whether the task's crewmate waits for room under the limit, so its close must forget it. */
  waits(taskId: string): boolean {
    return this.waiting.has(taskId);
  }

  /** The task left this computer: a refusal here belonged to that placement alone. */
  forgetWait(taskId: string): void {
    this.waiting.delete(taskId);
  }

  /** The task closed: its browser goes, with nothing kept and nothing to tell. */
  closeTask(taskId: string, options: { gone?: boolean } = {}): void {
    // A closed task's build is never started again, and one the host started stops.
    this.options.starts?.forget(taskId);
    // A page from the project the captain opened is his own: the task's
    // close leaves it running, and only the task's removal stops it.
    if (this.browsers.get(taskId)?.captains && !options.gone) return;
    this.stop(taskId, "task-closed");
    this.ended.closeTask(taskId);
    this.outages.forget(taskId);
    this.stopped.delete(taskId);
    this.waiting.delete(taskId);
  }

  /**
   * The app quits: every task browser goes. Each one's page is kept with its
   * task, so after the restart it reads as stopped by the quit and Open
   * again starts it there (docs/task-browser.md, "After a restart").
   */
  closeAll(): void {
    this.quitting = true;
    for (const [taskId, browser] of [...this.browsers]) {
      const fact = this.fact(taskId);
      if (fact) this.ended.keepAtQuit(taskId, browser, fact);
      this.stop(taskId);
    }
    this.options.starts?.stopAll();
    const guard = this.keptGuard;
    this.keptGuard = undefined;
    void guard?.then((handle) => handle?.close());
  }

  /**
   * A fresh browser for the task, about to load `url`; `opened` is its
   * timeline line. With `kept` its first page opens in the kept profile.
   */
  private async start(
    taskId: string,
    url: string,
    opened: Said,
    options: {
      captains?: boolean;
      kept?: boolean;
      cancelled?: () => boolean;
      stillOpening?: () => boolean;
    } = {},
  ): Promise<Browser | undefined> {
    // The check and the claim run with no await between them, so two opens
    // racing for the last room under the limit never both take it.
    const cancelled = options.cancelled ?? this.policyCancellation();
    if (cancelled() || this.full()) return undefined;
    this.starting += 1;
    const claim = { held: true };
    try {
      return await this.startClaimed(taskId, url, opened, options, claim, cancelled);
    } finally {
      // A start that failed gives its room back, so a crewmate refused while
      // it held the room is woken; it has no browser to name the wake by.
      if (claim.held) {
        this.starting -= 1;
        this.wakeWaiting(`${this.session}:failed-start:${randomUUID()}`);
      }
    }
  }

  /** No room under the limit: browsers open and browsers still starting both take it. */
  private full(): boolean {
    return this.browsers.size + this.starting >= this.max;
  }

  private async startClaimed(
    taskId: string,
    url: string,
    opened: Said,
    options: { captains?: boolean; kept?: boolean; stillOpening?: () => boolean },
    claim: { held: boolean },
    cancelled: () => boolean,
  ): Promise<Browser | undefined> {
    const inside = await this.options.inside?.(taskId);
    const allowed = this.ended.allowanceOf(taskId);
    // A page the captain's own click opens is his, signed in to nothing of the task's.
    const saved = options.captains ? new Map<string, string>() : allowed;
    const first = this.newEntry(taskId);
    const browser: Browser = {
      pages: [first],
      size: this.watchers.pageSize(taskId),
      ...(inside ? { contained: true as const } : {}),
      current: first,
      guard: undefined as unknown as ConnectionGuardHandle,
      firstUrl: url,
      generation: (this.generations.get(taskId) ?? 0) + 1,
      booksFrom: (this.books.get(taskId) ?? 0) + 1,
      origins: new Set(),
      hiddenAddresses: new Set(),
      reached: new Set(),
      insecure: new Set(),
      heldPrivate: new Set(),
      // While the captain holds the page, what it says is his and is kept for nobody.
      notices: new PageNotices(() => browser.control === "captain"),
      // His own from the start, before anything hears it opened.
      control: options.captains ? "captain" : "crewmate",
      returns: 0,
      saved,
      ...(options.captains ? { captains: true as const } : {}),
    };
    const notices = browser.notices;
    try {
      browser.guard = await (this.options.guard ?? startConnectionGuard)({
        onRefused: (refusal) => {
          if (heldRefusal(browser, refusal)) return;
          notices.tunnels.set(refusal.host, refusal);
          notices.block(refusal.host, refusal.noRoute ? "no-route" : refusal.kind);
        },
        onCertificateAsked: (asker) => tellPages(browser, asker),
        ...(this.options.lookup ? { lookup: this.options.lookup } : {}),
        ...(this.options.localDialProcess
          ? { localDialProcess: this.options.localDialProcess }
          : {}),
        listed: (host) => listsPrivateSite(this.sites, host),
        // An engine that sends loopback here reaches only the origins its
        // crewmate opened, a live-reload socket on the same port included.
        local: (host, port) => reachesOrigin(browser, host, port),
        insecure: (host, port) => allowsHttp(browser, host, port),
        inside: (port) => (servesPort(browser, port) ? undefined : inside?.connect(port)),
      });
    } catch {
      return undefined;
    }
    const current = () => !cancelled() && options.stillOpening?.() !== false;
    const page = current()
      ? await this.openPageIn(
          taskId,
          browser,
          first,
          options.kept === true,
          { ...browser.size },
          cancelled,
        )
      : undefined;
    if (!page || "refused" in page || !current()) {
      if (page && !("refused" in page)) page.close();
      browser.guard.close();
      return undefined;
    }
    first.page = page;
    if (options.kept) browser.kept = true;
    // His own from the start: its sites may copy for him at once.
    if (options.captains) page.allowCopies();
    this.generations.set(taskId, browser.generation);
    this.browsers.set(taskId, browser);
    // The claim becomes the open browser in the same step, so no check sees it counted twice.
    this.starting -= 1;
    claim.held = false;
    this.waiting.delete(taskId);
    // A view maximized or restored while it opened: the page follows.
    if (!sameSize(browser.size, this.watchers.pageSize(taskId))) this.watchers.resizePages(taskId);
    this.ended.opened(taskId);
    this.options.note?.(taskId, opened);
    // A view already watching this task sees the new page from its start.
    this.watchers.follow(taskId, browser);
    this.options.onChange?.(taskId);
    return browser;
  }

  /** A page entry not yet opened, with its own new ref book. */
  private newEntry(taskId: string): PageEntry {
    return {
      diagnostics: new PageDiagnostics(),
      page: undefined as unknown as HostBrowserPage,
      refs: this.newBook(taskId),
      loading: false,
    };
  }

  /**
   * The kept profile's connection guard, started with the first kept page
   * (docs/task-browser.md, "Signed-in sites"). A loopback origin is reached
   * when a kept browser's crewmate opened it, and a refusal is told to each
   * kept browser its crewmate holds.
   */
  private keptGuardFor(): Promise<ConnectionGuardHandle | undefined> {
    const kept = (): Browser[] => [...this.browsers.values()].filter((browser) => browser.kept);
    this.keptGuard ??= (this.options.guard ?? startConnectionGuard)({
      onRefused: (refusal) => {
        for (const browser of kept()) {
          if (heldRefusal(browser, refusal)) continue;
          browser.notices.tunnels.set(refusal.host, refusal);
          browser.notices.block(refusal.host, refusal.noRoute ? "no-route" : refusal.kind);
        }
      },
      onCertificateAsked: (asker) => {
        for (const browser of kept()) tellPages(browser, asker);
      },
      ...(this.options.lookup ? { lookup: this.options.lookup } : {}),
      ...(this.options.localDialProcess ? { localDialProcess: this.options.localDialProcess } : {}),
      listed: (host) => listsPrivateSite(this.sites, host),
      local: (host, port) => kept().some((browser) => reachesOrigin(browser, host, port)),
      insecure: (host, port) => kept().some((browser) => allowsHttp(browser, host, port)),
    }).catch(() => {
      this.keptGuard = undefined;
      return undefined;
    });
    return this.keptGuard;
  }

  /**
   * Open one of the browser's first pages: in its own empty context behind
   * its own guard, or in the kept profile behind the kept guard. Nothing
   * when the engine or the guard could not.
   */
  private async openPageIn(
    taskId: string,
    browser: Browser,
    entry: PageEntry,
    kept: boolean,
    viewport: HostBrowserViewport,
    cancelled = this.policyCancellation(),
  ): Promise<HostBrowserPage | ReturnType<typeof browserPolicyRefusal> | undefined> {
    if (cancelled()) return browserPolicyRefusal();
    const guard = kept ? await this.keptGuardFor() : browser.guard;
    if (cancelled()) return browserPolicyRefusal();
    if (!guard) return undefined;
    const notices = browser.notices;
    let closeUnsigned: (() => void) | undefined;
    try {
      // A refusal from an earlier open is no longer why this one failed.
      this.engineRefusals.delete(taskId);
      const installedOnly = await Promise.resolve(
        this.options.installedOnly?.(taskId) ?? false,
      ).catch(() => true);
      // The installed browser's extension installer never answers the
      // guard's sign-in, so the guard carries it unsigned until the browser
      // opened, at most UNSIGNED_INSTALL_MS (docs/architecture.md §1).
      closeUnsigned = installedOnly ? guard.admitUnsigned?.(UNSIGNED_INSTALL_MS) : undefined;
      const page = await this.options.host.open({
        viewport,
        proxy: {
          host: guard.host,
          port: guard.port,
          username: guard.username,
          password: guard.password,
          checkSignIn: guard.checkSignIn,
        },
        ...(kept ? { kept: true as const } : {}),
        ...(!kept && browser.contained ? { guardsLoopback: true as const } : {}),
        ...(installedOnly ? { installedOnly: true as const } : {}),
        allow: (request) => {
          if (cancelled()) return false;
          const decision = decidePageRequest(
            request,
            browser.origins,
            browser.reached,
            (host) => listsPrivateSite(this.sites, host),
            browser.insecure,
            this.rules(),
            browser.reachAllowed,
          );
          // A top-level page is the audit stream's, but never one the captain holds.
          const page = (outcome: "opened" | "refused", refusal?: string) => {
            const audit = auditSender(this.options);
            if (audit && request.topLevel && browser.control !== "captain")
              audit(taskId, {
                name: "browser.page",
                url: request.url,
                outcome,
                ...(refusal ? { refusal } : {}),
              });
          };
          if (!decision.allowed) {
            page("refused", decision.kind);
            if (browser.control !== "captain") notices.block(decision.host, decision.kind);
            else if (this.browsers.get(taskId) !== browser) return false;
            else if (decision.kind === "local") this.asks.pageCalled(taskId, browser, request);
            else if (toldApp(browser, request, this.options.host.openApp !== undefined)) {
              this.options.onChange?.(taskId);
            }
            return false;
          }
          // The kept profile's pages reach loopback on this computer, which is not this task's.
          if (kept && insideOnly(browser, request.url)) {
            if (request.topLevel) this.grants.keptMayOpen(taskId, browser, request.url);
            page("refused", "kept-profile");
            return false;
          }
          // A page of the kept profile goes only to the sites its task may use there.
          if (kept && request.topLevel && !this.grants.keptMayOpen(taskId, browser, request.url)) {
            page("refused", "kept-profile");
            return false;
          }
          if ("reach" in decision) browser.reached.add(decision.reach);
          if (kept && (request.topLevel || request.frame)) this.grants.shownKept(request);
          page("opened");
          return true;
        },
        // A site's every picture may fail its certificate: it is said once.
        onRefused: (refusal) => {
          const words = refusalWords(refusal);
          if (!notices.refusals.includes(words)) notices.keep("refusals", words);
        },
        headers: (url) => headersOf(this.rules(), url),
        onDownload: (offer) => {
          // The organization turned downloads off: nothing is saved, and the
          // crewmate's next answer says why (docs/task-browser.md, "A download").
          if (this.rules().downloadsOff) {
            if (browser.control !== "captain") {
              notices.keep("refusals", downloadsOffWords(offer));
              // The organization's collector hears it start and end unsaved, as any download.
              const audit = auditSender(this.options);
              if (audit) auditDownload((body) => audit(taskId, body), offer, undefined);
            }
            return undefined;
          }
          // As it starts, too: what the captain starts, and what a page that may
          // show their account starts, may hold a key ("A key in a download").
          const mayHoldKey = browser.control === "captain" || signedIn(browser);
          const saved = saveDownload(this.options.evidenceDir(taskId), offer, mayHoldKey, notices, {
            saved: (line) => this.options.note?.(taskId, line),
            ended: () => {
              if (this.browsers.get(taskId) === browser) this.options.onChange?.(taskId);
            },
          });
          // Who held the browser as it started decides: a download the
          // captain started is never the audit stream's, even if it ends
          // after the return.
          const audit = auditSender(this.options);
          return audit && browser.control !== "captain"
            ? auditDownload((body) => audit(taskId, body), offer, saved)
            : saved;
        },
        ...this.events.pageEvents(taskId, browser, entry),
      });
      if (cancelled()) {
        page.close();
        return browserPolicyRefusal();
      }
      return page;
    } catch (error) {
      if (error instanceof HostEngineRefused) this.engineRefusals.set(taskId, error);
      return undefined;
    } finally {
      closeUnsigned?.();
    }
  }

  private takeEngineRefusal(taskId: string): HostEngineRefused | undefined {
    const refused = this.engineRefusals.get(taskId);
    this.engineRefusals.delete(taskId);
    return refused;
  }

  /**
   * The browser's pages reopen in the other profile at `url`
   * (docs/task-browser.md, "Signed-in sites"): into the kept profile, or
   * out of it into a fresh empty context of its own. Its pages there close,
   * its refs start again, and its allowance, generation and holder stay.
   * The load's outcome, or nothing when the new page could not open; the
   * browser then stays as it was. `replaced` runs between the two: a take
   * makes the page the captain's there, so its load's asks and dialogs reach them.
   */
  private async moveProfile(
    taskId: string,
    browser: Browser,
    kept: boolean,
    url: string,
    replaced?: () => void,
  ): Promise<HostLoadOutcome | undefined> {
    const entry = this.newEntry(taskId);
    const viewport = { ...browser.size };
    const page = await this.openPageIn(taskId, browser, entry, kept, viewport);
    if (!page || "refused" in page) return undefined;
    if (this.browsers.get(taskId) !== browser) {
      page.close();
      return undefined;
    }
    entry.page = page;
    const before = browser.pages;
    browser.pages = [entry];
    browser.current = entry;
    // A resize while it opened went to the pages it replaces; this one follows.
    if (!sameSize(viewport, browser.size)) {
      void page.resize({ ...browser.size }).catch(() => undefined);
    }
    browser.firstUrl = url;
    if (kept) {
      browser.kept = true;
      browser.blockedKept = undefined;
    } else {
      browser.kept = undefined;
      browser.passed = undefined;
    }
    browser.feed?.end();
    browser.feed = undefined;
    this.watchers.follow(taskId, browser);
    // A second page first; the first page's close ends an empty context's site data.
    for (const old of [...before].reverse()) {
      try {
        old.page.close();
      } catch {
        // A page that is already gone has nothing left to close.
      }
    }
    replaced?.();
    const outcome = await loadWithinBound(this.timer, entry, page.load(url)).catch(
      (): HostLoadOutcome => ({ ok: false, code: "ERR_FAILED" }),
    );
    this.options.onChange?.(taskId);
    return outcome;
  }

  /** Take a page another page opened off the browser; the first page goes only with it. */
  private dropPage(taskId: string, browser: Browser, entry: PageEntry): void {
    const index = browser.pages.indexOf(entry);
    if (index <= 0) return;
    this.dialogs.end(browser, entry);
    browser.pages.splice(index, 1);
    if (browser.current === entry) this.select(taskId, browser, browser.pages[0] as PageEntry);
    this.options.onChange?.(taskId);
  }

  /** The page the crewmate's commands, the captain's input and every view go to. */
  private select(taskId: string, browser: Browser, entry: PageEntry): void {
    if (browser.current === entry) return;
    browser.current = entry;
    browser.feed?.end();
    browser.feed = undefined;
    this.watchers.follow(taskId, browser);
    this.options.onChange?.(taskId);
  }

  /**
   * The browser goes: its pages, history and site data, and its connection
   * guard. With a reason the captain keeps reading why, and Open again
   * starts from its last page; without one (the app quits) nothing is kept.
   */
  private stop(taskId: string, why?: TaskBrowserStop, returned = false): void {
    const browser = this.browsers.get(taskId);
    if (!browser) return;
    const fact = why ? this.fact(taskId) : undefined;
    this.browsers.delete(taskId);
    this.keys.forget(taskId);
    for (const release of browser.releasePicks ?? []) release();
    this.dialogs.end(browser);
    this.ended.keepAllowance(taskId, browser, why, returned);
    // A build the host started stops with its browser, after a running turn; a crewmate's own never does.
    this.options.starts?.stopWithBrowser(taskId);
    browser.cancelIdle?.();
    browser.feed?.end();
    browser.feed = undefined;
    this.ended.closeServer(taskId, browser, why);
    // A second page first; the first page's close ends an empty context's
    // site data, while a kept page's close leaves the kept profile as it is.
    for (const entry of [...browser.pages].reverse()) {
      try {
        entry.page.close();
      } catch {
        // A page that is already gone has nothing left to close.
      }
    }
    browser.guard.close();
    // The kept profile's guard outlives this browser: what it let through for it ends now.
    this.endHttp(browser);
    if (why && fact) this.ended.keep(taskId, browser, why, fact);
    if (why) this.wakeWaiting(`${this.session}:${taskId}:${browser.generation}`);
  }

  /**
   * A browser stopped for a reason, or a start failed, so there is room again: every crewmate
   * the limit refused is woken once, and the first to open again takes the
   * room; one refused again waits for the next stop. The app's quit wakes
   * nobody, since no browser opens again in this run.
   */
  private wakeWaiting(stopped: string): void {
    if (this.quitting || this.full()) return;
    const woken = [...this.waiting];
    this.waiting.clear();
    for (const taskId of woken) {
      this.options.onSlotFree?.(taskId, { once: `browser-slot-free:${stopped}` });
    }
  }

  /**
   * A command touched the browser: its half hour starts again, unless the
   * captain watches it or holds it - a browser in his hands never stops for
   * being unused.
   */
  private touch(taskId: string, browser: Browser): void {
    browser.cancelIdle?.();
    browser.cancelIdle = undefined;
    if (this.watchers.has(taskId) || browser.control !== "crewmate") return;
    browser.cancelIdle = this.timer(this.idleMs, () => {
      if (this.browsers.get(taskId) !== browser) return;
      this.stop(taskId, "idle");
      const minutes = Math.round(this.idleMs / 60_000);
      this.stopped.set(taskId, `was stopped after ${minutes} minutes unused`);
      this.options.note?.(
        taskId,
        said("recordNoteHostBrowserStoppedUnused", { minutes: String(minutes) }),
      );
    });
  }

  /** A new page's book of refs, numbered after every book its task has had in this run. */
  private newBook(taskId: string): RefBook {
    return new RefBook(() => {
      const next = (this.books.get(taskId) ?? 0) + 1;
      this.books.set(taskId, next);
      return next;
    });
  }

  /** The captain handed the browser back: every page starts a new book, and older refs are refused. */
  private handBackBooks(taskId: string, browser: Browser): void {
    browser.handedBackFrom = (this.books.get(taskId) ?? 0) + 1;
    for (const entry of browser.pages) {
      entry.refs = this.newBook(taskId);
      entry.answered = undefined;
    }
  }
}
