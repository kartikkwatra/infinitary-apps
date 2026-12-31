import { createHash } from "node:crypto";
import { HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { englishOf, type Said, said } from "@shared/i18n/said";
import {
  type OfferedSignIn,
  SAVED_SIGN_IN_FAILED_WORDS,
  SAVED_SIGN_INS_PER_TASK,
  type SavedSignIn,
  type TaskBrowserCommandResult,
  type TaskBrowserFact,
  type TaskBrowserHandle,
  type TaskBrowserReturn,
} from "@shared/taskBrowser";
import { FORM_RESEND, type HostCookie, type HostLoadOutcome } from "../host";
import {
  addressOf,
  type Browser,
  type BrowsersCore,
  insideOnly,
  loadOwn,
  siteNamed,
  siteOf,
} from "./browserRecord";
import { browserCommand } from "./commandWords";
import type { PageRequest } from "./destinations";
import {
  atOrUnder,
  cookiesOfSite,
  coversSite,
  nameAtOrUnder,
  namesPage,
  type SignedInSite,
  sameSignInSite,
  signedInSiteOf,
  signInSite,
  siteOrigins,
  type WebSignIns,
} from "./webSignIns";

type SignInRule = "ask" | "automatic";

/**
 * Where a computer's task browsers keep the list of signed-in sites
 * (docs/task-browser.md, "Signed-in sites"): its own `WebSignIns`, on the
 * home and on each computer that runs work alike.
 */
export type SignInStore = Pick<
  WebSignIns,
  | "list"
  | "records"
  | "get"
  | "find"
  | "own"
  | "record"
  | "remove"
  | "markFailed"
  | "allowAutomatic"
  | "shown"
  | "shownSites"
  | "forgetShown"
>;

/** Whether an address is a web page's, whose site an allowance names. */
function isWebAddress(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * The signed-in site a request card may offer for the browser a fact reads
 * (docs/task-browser.md, "Signed-in sites"): the one the fact offers while
 * its request waits, when the card names the site the browser is on. The
 * same rule wherever the browser runs: the fact is all it reads.
 */
export function offeredSignIn(
  fact: TaskBrowserFact | undefined,
  site: string,
): OfferedSignIn | undefined {
  if (fact?.state !== "open" || !fact.offer) return undefined;
  return siteNamed(site) === fact.site.toLowerCase() ? fact.offer : undefined;
}

/** A cookie as a digest, so what a browser holds in memory to compare is never its value. */
function digest({ domain, path, name, value }: HostCookie): string {
  return createHash("sha256")
    .update(JSON.stringify([domain, path, name, value]))
    .digest("base64");
}

/** Whether the page a kept sign-in opened on goes by the sign-in's own name. */
function onOwnPage(kept: string, page: string): boolean {
  return signInSite(kept) === signInSite(page);
}

/** The page a kept sign-in opened on, when that is another name than the sign-in's own. */
function pageAt(kept: string, page: string, words: string): string {
  return onOwnPage(kept, page) ? "" : `${words}${page}`;
}

/**
 * The task's timeline line once its crewmate said a signed-in site did not
 * sign its page in: the kept sign-in the captain chose, and the page it
 * opened on when that is another name, such as a shared sign-in page. A
 * fact, which the record words in the reader's language.
 */
function failedSignInSaid(kept: string, page: string): Said {
  return onOwnPage(kept, page)
    ? said("recordNoteHostBrowserSignInFailed", { site: kept })
    : said("recordNoteHostBrowserSignInFailedAt", { site: kept, page });
}

/** `failedSignInSaid`'s English, the line as an agent reads it. */
export function failedSignInNote(kept: string, page: string): string {
  return englishOf(failedSignInSaid(kept, page));
}

/**
 * The signed-in sites a computer keeps, as its task browsers use them
 * (docs/task-browser.md, "Signed-in sites"). The sign-ins themselves stay
 * in the computer's kept profile, one per engine, and nothing of them is
 * copied anywhere. A browser starts in its own empty context; it opens in
 * the kept profile when the captain takes it to sign in, when the captain
 * lets it use a site on its request card, or when its crewmate opens a site whose
 * rule lets tasks use it without asking. There its pages open only the
 * sites it may use and the sign-in pages passed through on the way; any
 * other site opens in an empty context again. Remove signs the site out
 * of the kept profile.
 */
export class SavedSignInGrants {
  /** Browsers held by the captain when Remove ran, reconciled once Return control finishes. */
  private readonly pendingReturn = new WeakSet<Browser>();

  constructor(private readonly core: BrowsersCore) {}

  /** The signed-in sites this computer keeps, by site, as Settings lists them. */
  list(): SavedSignIn[] {
    return this.core.options.signIns?.list() ?? [];
  }

  /**
   * The signed-in site a request card may offer, as the browser's fact
   * carries it while its crewmate holds it: the one kept for the page's site,
   * unless the browser may use it already - then the kept sign-in has ended
   * and the captain signs in - or the captain's own click opened it.
   */
  offerOf(browser: Browser): { offer?: OfferedSignIn } {
    if (browser.captains) return {};
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return {};
    const site = siteOf(address);
    const given = (id: string): boolean => [...browser.saved.values()].includes(id);
    let record = this.find(browser, site);
    // The page of an account another given entry passed through still has a
    // sign-in of its own to offer.
    if (record && given(record.id)) record = this.own(site);
    if (!record || given(record.id)) return {};
    return {
      offer: {
        site: record.site,
        savedAt: record.savedAt,
        ...(record.failedAt !== undefined ? { failedAt: record.failedAt } : {}),
      },
    };
  }

  /**
   * The captain's rule for the page's site, as the browser's fact carries it
   * while the captain holds it in the kept profile: the entry this computer
   * keeps, so the Return control question starts from the rule chosen on the
   * computer the browser runs on. Absent while this computer lists none.
   * With it, the wider site the question names when the page's cookies
   * cover a name above the page's (`keepAs`, read by `readSignIns`), and the
   * accounts signed in through beside it, each with its own rule.
   */
  ruleOf(browser: Browser): {
    rule?: SignInRule;
    keepAs?: string;
    accounts?: { site: string; rule?: SignInRule }[];
  } {
    if (!browser.kept || browser.control !== "captain") return {};
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return {};
    const site = signInSite(siteOf(address));
    const keepAs =
      browser.keepAs && browser.keepAs !== site && namesPage(browser.keepAs, site)
        ? browser.keepAs
        : undefined;
    // A name not yet listed starts at the rule of the entries keeping it would fold in, Ask winning.
    const ruled = (one: string): { rule?: SignInRule } => {
      const own = this.own(one);
      const records = own ? [own] : this.foldedInto(one);
      if (records.length === 0) return {};
      return { rule: records.every((record) => record.automatic) ? "automatic" : "ask" };
    };
    const accounts = (browser.accounts ?? [])
      .filter((account) => !sameSignInSite(account, keepAs ?? site))
      .map((account) => ({ site: account, ...ruled(account) }));
    return {
      ...ruled(keepAs ?? site),
      ...(keepAs ? { keepAs } : {}),
      ...(accounts.length > 0 ? { accounts } : {}),
    };
  }

  /** The captain pressed or typed on a page at `url` while holding the kept profile. */
  captainActed(browser: Browser, url: string): void {
    if (!browser.kept || !isWebAddress(url)) return;
    browser.acted ??= new Set();
    browser.acted.add(signInSite(siteOf(url)));
  }

  /** The captain took the kept profile's page: what it holds now is not a sign-in made since. */
  async holdStarted(browser: Browser): Promise<void> {
    const cookies = await browser.current.page.cookies.all().catch(() => undefined);
    // Unread, nothing would tell a new sign-in from an old one: no account is offered.
    browser.heldCookies =
      cookies && new Set(cookies.filter((cookie) => cookie.httpOnly).map(digest));
  }

  /** The hold is over: what it noted goes with it. */
  holdEnded(browser: Browser): void {
    browser.acted = undefined;
    browser.heldCookies = undefined;
    browser.accounts = undefined;
  }

  /**
   * The accounts signed in through while the captain held the browser: each
   * site the captain acted on that stored an HttpOnly cookie since, by the
   * widest name its cookies cover, none under another.
   */
  private accountsIn(browser: Browser, cookies: readonly HostCookie[]): string[] {
    const held = browser.heldCookies;
    if (!held) return [];
    const names = [...(browser.acted ?? [])].flatMap((acted) => {
      const name = signedInSiteOf(acted, cookiesOfSite(cookies, acted));
      const stored = cookiesOfSite(cookies, name).some(
        (cookie) => cookie.httpOnly && !held.has(digest(cookie)),
      );
      return stored ? [name] : [];
    });
    return [...new Set(names)].filter(
      (name) => !names.some((other) => other !== name && atOrUnder(name, other)),
    );
  }

  /**
   * What the Return control question names, read from the kept profile's
   * cookies as the captain goes: the site the page's sign-in would be kept
   * under, and the accounts signed in through. The browser's fact moves when
   * either changes.
   */
  async readSignIns(taskId: string, browser: Browser): Promise<void> {
    if (!browser.kept || browser.control !== "captain") return;
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return;
    const pageSite = signInSite(siteOf(address));
    const cookies = await browser.current.page.cookies.all().catch(() => undefined);
    if (!cookies || this.core.browsers.get(taskId) !== browser) return;
    const keepAs = signedInSiteOf(pageSite, cookiesOfSite(cookies, pageSite));
    const accounts = this.accountsIn(browser, cookies);
    if (keepAs === browser.keepAs && accounts.join() === (browser.accounts ?? []).join()) return;
    browser.keepAs = keepAs;
    browser.accounts = accounts;
    this.core.options.onChange?.(taskId);
  }

  /**
   * The entry a page at `site` may be signed in by (`WebSignIns.find`), the
   * one covering the browser's first address first; nothing when this
   * computer keeps none or its list cannot be read.
   */
  private find(browser: Browser, site: string): SignedInSite | undefined {
    try {
      return this.core.options.signIns?.find(site, siteOf(browser.firstUrl));
    } catch {
      return undefined;
    }
  }

  private own(site: string): SignedInSite | undefined {
    try {
      return this.core.options.signIns?.own(site);
    } catch {
      return undefined;
    }
  }

  private foldedInto(site: string): SignedInSite[] {
    try {
      const records = this.core.options.signIns?.records() ?? [];
      return records.filter((record) => atOrUnder(record.site, site));
    } catch {
      return [];
    }
  }

  /** The entry a card's button named, while this computer keeps it and it still covers the page at `site`. */
  private offeredEntry(offered: string, site: string): SignedInSite | undefined {
    try {
      const record = this.core.options.signIns?.get(offered);
      return record && coversSite(record, site) ? record : undefined;
    } catch {
      return undefined;
    }
  }

  offerFor(taskId: string, site: string): OfferedSignIn | undefined {
    const browser = this.core.browsers.get(taskId);
    const offer = browser ? this.offerOf(browser).offer : undefined;
    if (!browser || !offer) return undefined;
    return siteNamed(site) === siteOf(addressOf(browser, browser.current)).toLowerCase()
      ? offer
      : undefined;
  }

  /**
   * The crewmate said on its request card that the signed-in site its
   * browser was given did not sign the page in: that entry keeps the mark,
   * and the task's timeline says so. The entry is found as the offer finds
   * it - by its own site or by the sign-in pages it passed through - among
   * the entries this browser was given, and only one is marked: its own
   * site first, then one covering the browser's first address, then the one
   * given last. False when the browser uses none for the site, or that
   * entry was removed or replaced since. "blocked" marks nothing: Infinitary
   * itself refused a page, so a signed-out page says nothing of the sign-in.
   */
  markFailed(taskId: string, site: string): boolean | "blocked" {
    const key = siteNamed(site);
    const browser = this.core.browsers.get(taskId);
    const store = this.core.options.signIns;
    if (!browser || !store || browser.saved.size === 0) return false;
    if (browser.blockedKept && !browser.kept) return "blocked";
    let records: SignedInSite[];
    try {
      records = store.records();
    } catch {
      return false;
    }
    const first = siteOf(browser.firstUrl);
    const covers = (record: SignedInSite, one: string): boolean =>
      sameSignInSite(record.site, one) ||
      (record.via ?? []).some((via) => sameSignInSite(via, one));
    const given = [...browser.saved.values()]
      .map((id, order) => ({ record: records.find((one) => one.id === id), order }))
      .filter(
        (entry): entry is { record: SignedInSite; order: number } =>
          entry.record !== undefined && covers(entry.record, key),
      );
    const rank = ({ record }: { record: SignedInSite }): number =>
      (sameSignInSite(record.site, key) ? 2 : 0) + (first && covers(record, first) ? 1 : 0);
    const chosen = given.sort((a, b) => rank(b) - rank(a) || b.order - a.order)[0]?.record;
    if (!chosen || !store.markFailed(chosen.site, chosen.id)) return false;
    this.core.options.note?.(taskId, failedSignInSaid(chosen.site, key));
    return true;
  }

  /** Whether the browser may open this address in the kept profile. */
  allows(browser: Browser, url: string): boolean {
    if (insideOnly(browser, url)) return false;
    if (browser.control === "captain" || browser.control === "taking") return true;
    if (!isWebAddress(url)) return true;
    const site = siteOf(url);
    return [...browser.saved.keys(), ...(browser.passed ?? [])].some((allowed) =>
      sameSignInSite(allowed, site),
    );
  }

  /**
   * A kept page's own navigation, checked as it starts: one to a site the
   * browser may not use there is refused, and the browser opens it in an
   * empty context of its own once the command running ends.
   */
  keptMayOpen(taskId: string, browser: Browser, url: string): boolean {
    if (this.allows(browser, url)) return true;
    void this.core.serial(taskId, () => this.leaveKept(taskId, browser, url));
    return false;
  }

  /** The captain went to a page while signing in, in the kept profile: the task may open its site too. */
  passedThrough(browser: Browser, url: string): void {
    if (!isWebAddress(url)) return;
    browser.passed ??= new Set();
    browser.passed.add(signInSite(siteOf(url)));
  }

  /**
   * A page or a frame the kept profile is about to load, or a page it loaded,
   * whoever drives it: Remove finds by this what its site keeps, on its own
   * pages and inside other sites'.
   */
  shownKept(request: PageRequest): void {
    if (!isWebAddress(request.url)) return;
    this.core.options.signIns?.shown(siteOf(request.url), request.topLevel ? "page" : "frame");
  }

  /**
   * Where the crewmate's own open of `url` loads (docs/task-browser.md,
   * "Signed-in sites"): out of the kept profile for a site its task may not
   * use there, into it for one it may - one it was given, or one whose rule
   * lets tasks use it without asking - and otherwise where it is. The
   * outcome of a load in the other profile, or nothing to load it here.
   */
  async openIn(
    taskId: string,
    browser: Browser,
    url: string,
  ): Promise<HostLoadOutcome | undefined> {
    if (browser.control !== "crewmate") return undefined;
    const site = isWebAddress(url) ? signInSite(siteOf(url)) : undefined;
    const given =
      site !== undefined &&
      [...browser.saved.keys()].some((allowed) => sameSignInSite(allowed, site));
    if (browser.kept) {
      // An account with an entry of its own opens by that entry's rule, never
      // only because another entry passed through it.
      if (given || (this.allows(browser, url) && (!site || !this.own(site)))) return undefined;
      const record = site && !browser.captains ? this.automaticFor(browser, site) : undefined;
      if (record) {
        browser.saved.set(record.site, record.id);
        this.recomputePassed(browser);
        this.usedByRule(taskId, browser, record.site);
        return undefined;
      }
      const left = await this.move(taskId, browser, false, url);
      // Still in the kept profile: a load there would sign the page in against its rule.
      if (!left) return { ok: false, code: "ERR_FAILED" };
      browser.blockedKept = true;
      return left;
    }
    if (!site || browser.captains) return undefined;
    if (given) {
      browser.passed = new Set([...(browser.passed ?? []), ...this.viaOf(browser)]);
      return this.move(taskId, browser, true, url);
    }
    const record = this.automaticFor(browser, site);
    if (!record) return undefined;
    browser.saved.set(record.site, record.id);
    this.recomputePassed(browser);
    const outcome = await this.move(taskId, browser, true, url);
    if (!outcome) {
      browser.saved.delete(record.site);
      browser.passed = undefined;
      return undefined;
    }
    this.usedByRule(taskId, browser, record.site);
    return outcome;
  }

  /**
   * The entry the captain's rule lets the browser use for `site` without
   * asking, looked for once per site; the page's own entry decides before
   * one that only passed through it.
   */
  private automaticFor(browser: Browser, site: string): SignedInSite | undefined {
    if (browser.saved.size >= SAVED_SIGN_INS_PER_TASK || browser.automaticTried?.has(site)) {
      return undefined;
    }
    browser.automaticTried ??= new Set();
    browser.automaticTried.add(site);
    const record = this.own(site) ?? this.find(browser, site);
    return record?.automatic ? record : undefined;
  }

  private usedByRule(taskId: string, browser: Browser, site: string): void {
    browser.notices.notice = `The captain lets tasks use the sign-in kept for ${site} on ${HERE.this} without asking, so this browser opened it in the kept profile. Take a fresh look; this never authorizes a payment or final submission. ${SAVED_SIGN_IN_FAILED_WORDS}`;
    this.core.options.note?.(taskId, said("recordNoteHostBrowserSignInUsedByRule", { site }));
    this.core.options.onChange?.(taskId);
  }

  /** The sign-in pages the entries a browser was given passed through, which its pages may open beside them. */
  private viaOf(browser: Browser): string[] {
    let records: SignedInSite[];
    try {
      records = this.core.options.signIns?.records() ?? [];
    } catch {
      return [];
    }
    const ids = new Set(browser.saved.values());
    return records.filter((record) => ids.has(record.id)).flatMap((record) => record.via ?? []);
  }

  /** The captain's rule for a signed-in site, bound to the entry Settings showed. */
  allowAutomatic(site: string, id: string, automatic: boolean): TaskBrowserCommandResult {
    return this.core.options.signIns?.allowAutomatic(site, id, automatic)
      ? { ok: true }
      : { ok: false, text: "That signed-in site changed. Open Website sign-ins again." };
  }

  /**
   * The captain took a browser whose crewmate asked for a sign-in: its
   * page reopens in the kept profile, at the same address, so what the
   * captain signs in to stays (docs/task-browser.md, "Signed-in sites").
   * `ready` runs once, when no later step here replaces the page: as the
   * kept one takes its place, before it loads, or on the page as it is when
   * nothing reopens.
   */
  async openForSignIn(taskId: string, browser: Browser, ready: () => void): Promise<void> {
    const url = addressOf(browser, browser.current);
    if (
      !isWebAddress(url) ||
      browser.captains ||
      !this.core.options.signIns ||
      insideOnly(browser, url)
    ) {
      ready();
      return;
    }
    const moved = await this.move(taskId, browser, true, url, ready);
    // A stop ends the move too, and says nothing of the kept profile.
    if (!moved && this.core.browsers.get(taskId) === browser) {
      ready();
      this.core.options.note?.(taskId, said("recordNoteHostBrowserKeptProfileFailed"));
    }
  }

  /**
   * The captain's Return control from the kept profile: the site signed in
   * to stays on the list, with the captain's rule, and this browser may use it.
   * A site whose cookies and page storage hold nothing keeps no entry. Each
   * account signed in through that the question showed stays too, as an entry
   * of its own with its own rule; this browser uses it only as that rule lets
   * a later one.
   */
  async keep(
    browser: Browser,
    shownSite: string,
    automatic: boolean,
    accounts: NonNullable<TaskBrowserReturn["accounts"]> = [],
  ): Promise<string | undefined> {
    const store = this.core.options.signIns;
    if (!store) return "Control returned, but this computer keeps no sign-ins.";
    const pageSite = signInSite(siteOf(addressOf(browser, browser.current)));
    const shown = signInSite(shownSite);
    const moved = !namesPage(shown, pageSite);
    let warning: string | undefined = moved
      ? "Control returned, but the page changed sites. Its sign-in was not added to the list."
      : undefined;
    try {
      const page = browser.current.page;
      const all = await page.cookies.all();
      let kept: string | undefined;
      if (!moved) {
        const cookies = cookiesOfSite(all, pageSite);
        const storage = await page.storage.read().catch(() => undefined);
        if (cookies.length === 0 && (storage?.items.length ?? 0) === 0) {
          warning =
            "Control returned. This site holds no sign-in, so nothing was added for later tasks.";
        } else {
          // Kept for the whole site its cookies cover, but never wider than the
          // name the captain's question showed: a session cookie set after the
          // question last read them keeps the page's own name, as he agreed to.
          // The page's own name stays among the pages passed through, so Remove
          // clears its page storage too.
          const wide = signedInSiteOf(pageSite, cookies);
          kept = wide === shown ? wide : pageSite;
          const via = [...(browser.passed ?? []), pageSite].filter(
            (one) => signInSite(one) !== kept,
          );
          const record = store.record(kept, { automatic, via });
          browser.saved.set(record.site, record.id);
        }
      }
      const found = this.accountsIn(browser, all);
      for (const account of accounts) {
        const site = signInSite(account.site);
        if (!found.includes(site) || (kept && sameSignInSite(site, kept))) continue;
        const via = [...(browser.passed ?? []), ...(browser.acted ?? [])].filter(
          (one) => one !== site && atOrUnder(one, site),
        );
        store.record(site, { automatic: account.automatic, via });
      }
      return warning;
    } catch {
      return "Control returned, but the sign-in could not be added to the list. It was not retried.";
    }
  }

  /**
   * The captain's click on a request card's signed-in site: the browser the
   * card names opens its page in the kept profile, signed in, and goes back
   * to its crewmate, woken once to take a fresh look. It grants the task
   * that site, never authority to spend. Refused in words unless that
   * browser still waits for the captain on a site the computer keeps.
   * `offered` is the entry the card's button named: a page that moved or a
   * sign-in kept since never puts another in its place. A home without
   * `saved-sign-in-offered` names none, and gets the page's own.
   */
  async grant(
    taskId: string,
    handle: TaskBrowserHandle,
    offered?: string,
  ): Promise<TaskBrowserCommandResult> {
    const browser = this.core.browsers.get(taskId);
    if (!browser || !this.core.isHandled(browser, handle)) {
      return {
        ok: false,
        text: "This browser is no longer running, so it cannot use your sign-in.",
      };
    }
    return this.core.serial(taskId, async () => {
      if (this.core.browsers.get(taskId) !== browser || browser.control !== "waiting") {
        return { ok: false, text: "This browser is no longer waiting for your sign-in." };
      }
      const address = addressOf(browser, browser.current);
      const site = siteOf(address);
      const record =
        offered === undefined ? this.find(browser, site) : this.offeredEntry(offered, site);
      if (!record && offered !== undefined)
        return { ok: false, text: m.cardBrowserSignInChanged() };
      if (!record) return { ok: false, text: `No sign-in for ${site} is kept on ${HERE.this}.` };
      const request = browser.request;
      const after = request?.after;
      browser.saved.set(record.site, record.id);
      browser.passed = new Set([...(browser.passed ?? []), ...(record.via ?? [])]);
      browser.control = "crewmate";
      browser.request = undefined;
      // The site reads its sign-in on the next load: in the kept profile, or
      // a reload there, unless the page answers a form a reload would resend.
      const outcome = browser.kept
        ? await loadOwn(browser.current, browser.current.page.reload()).catch(() => undefined)
        : await this.move(taskId, browser, true, address);
      if (this.core.browsers.get(taskId) !== browser) {
        return { ok: false, text: "This browser stopped before it could use your sign-in." };
      }
      if (!outcome && !browser.kept) {
        browser.saved.delete(record.site);
        browser.control = "waiting";
        browser.request = request;
        return { ok: false, text: `${HERE.This} could not open its kept profile right now.` };
      }
      const resent = outcome?.ok === false && outcome.code === FORM_RESEND;
      this.core.handBack(taskId, browser, {
        // i18n-exempt: the notice is served to the crewmate's model, never shown to a person
        notice: resent
          ? `The captain let this task use the sign-in kept for ${record.site} on ${HERE.this}${pageAt(record.site, site, " for its page at ")}. The page answers a form that was sent, so it was not reloaded and may not show the sign-in yet: open the site's address with ${browserCommand("open <url>")} to see it signed in. Refs from before are gone.`
          : `The captain let this task use the sign-in kept for ${record.site} on ${HERE.this}, and the page${pageAt(record.site, site, " at ")} opened with it: this is a fresh look at the page as it is now, and refs from before are gone. ${SAVED_SIGN_IN_FAILED_WORDS}`,
        note: onOwnPage(record.site, site)
          ? said("recordNoteHostBrowserSignInLent", { site: record.site })
          : said("recordNoteHostBrowserSignInLentOnPage", { site: record.site, page: site }),
        returned: {
          site,
          ...(record.site === signInSite(site) ? {} : { kept: record.site }),
          ...(after ? { after } : {}),
          saved: true,
          once: `browser-saved-sign-in:${this.core.session}:${browser.generation}:${signInSite(site)}`,
        },
      });
      return { ok: true };
    });
  }

  /** Recompute `passed` from the entries still in `browser.saved`. */
  private recomputePassed(browser: Browser): void {
    const via = this.viaOf(browser);
    browser.passed = via.length > 0 ? new Set(via) : undefined;
  }

  /**
   * Return control from the kept profile, once its crewmate holds the
   * browser again (docs/task-browser.md, "What a task may open there"): the
   * pages it may open there beside its entries become the sign-in pages those
   * entries name, so a sign-in that kept nothing leaves none of the pages the
   * captain passed through. Its open pages stay where they are, never
   * reloaded, since the page it was left on may be a sign-in's one-time
   * return address. A browser Remove reached while the captain held it is
   * reconciled as Remove would have done.
   */
  reconcileReturned(taskId: string, browser: Browser): Promise<string | undefined> {
    // Run once the crewmate holds it, so no navigation of the captain's time adds a page after.
    this.recomputePassed(browser);
    if (!this.pendingReturn.delete(browser)) return Promise.resolve(undefined);
    return this.reconcileKept(taskId, browser);
  }

  /**
   * Ensure a kept-profile browser holds only pages its remaining grants allow
   * (docs/task-browser.md, "Signed-in sites"): recompute `passed` from the
   * entries left, leave a browser the captain holds until Return control, and
   * reopen out of the kept profile unless remaining grants allow the current
   * page (or reopen in the kept profile if only another open page was
   * disallowed, closing that page).
   */
  async reconcileKept(taskId: string, browser: Browser): Promise<string | undefined> {
    if (this.core.browsers.get(taskId) !== browser) return undefined;
    if (browser.control === "captain" || browser.control === "taking") return undefined;
    this.recomputePassed(browser);
    if (!browser.kept) return undefined;
    const currentUrl = addressOf(browser, browser.current);
    const keepCurrent = browser.saved.size > 0 && this.allows(browser, currentUrl);
    const allAllowed =
      keepCurrent &&
      browser.pages.every((entry) => this.allows(browser, addressOf(browser, entry)));
    if (allAllowed) return undefined;
    const before = browser.notices.pageNotes.length;
    await this.move(taskId, browser, keepCurrent, currentUrl);
    return browser.notices.pageNotes.slice(before).at(-1);
  }

  /**
   * The captain's Remove in Settings: the site's entry goes from this
   * computer, every browser that used it loses the grant and the sign-in pages
   * it passed through for it and reopens its open page out of the kept profile
   * unless its remaining grants allow the address (a browser the captain holds
   * waits for Return control), and the kept profile signs out of it - its
   * cookies, and its own origins' page storage, with those of the sign-in pages
   * it passed through and the names under it the profile showed, on their own
   * pages and inside any other site's. A name another entry holds, or that lies
   * under one it holds, is that sign-in's and stays. Each affected crewmate is
   * told on its next command.
   */
  async remove(site: string): Promise<TaskBrowserCommandResult> {
    const key = signInSite(site);
    const store = this.core.options.signIns;
    const removed = store?.remove(key);
    // By id too: a browser may hold an entry by a narrower name it had before it folded into this one.
    // Also any browser whose passed-through pages name the site.
    const using = [...this.core.browsers].filter(
      ([, browser]) =>
        [...browser.saved.keys()].some((saved) => sameSignInSite(saved, key)) ||
        (removed !== undefined && [...browser.saved.values()].includes(removed.id)) ||
        [...(browser.passed ?? [])].some((passed) => sameSignInSite(passed, key)),
    );
    if (!removed && using.length === 0) {
      return { ok: false, text: `${HERE.This} keeps no sign-in for ${key}.` };
    }
    // Every grant goes before anything waits, so no open while browsers move or the kept
    // profile signs out - and none after a failed try - finds its way back in.
    for (const [, browser] of using) {
      for (const [savedSite, id] of browser.saved) {
        if (sameSignInSite(savedSite, key) || id === removed?.id) browser.saved.delete(savedSite);
      }
      if (browser.automaticTried) {
        for (const tried of browser.automaticTried) {
          if (sameSignInSite(tried, key)) browser.automaticTried.delete(tried);
        }
        if (browser.automaticTried.size === 0) browser.automaticTried = undefined;
      }
      if (browser.control === "captain" || browser.control === "taking") {
        this.pendingReturn.add(browser);
        if (browser.passed) {
          for (const passed of browser.passed) {
            if (sameSignInSite(passed, key)) browser.passed.delete(passed);
          }
          if (browser.passed.size === 0) browser.passed = undefined;
        }
      } else {
        this.recomputePassed(browser);
      }
    }
    // Affected kept browsers leave the kept profile before the profile clears the site.
    await Promise.all(
      using.map(([taskId, browser]) =>
        this.core.serial(taskId, () => this.reconcileKept(taskId, browser)),
      ),
    );
    const others = new Set(
      (store?.records() ?? []).flatMap((record) => [
        record.site,
        ...(record.via ?? []),
        ...(record.opened ?? []),
      ]),
    );
    // A name that covers the removed site too claims nothing, or names under this one would stay.
    const claiming = [...others].filter((other) => !nameAtOrUnder(key, other));
    const anothers = (one: string): boolean =>
      others.has(one) || claiming.some((other) => nameAtOrUnder(one, other));
    const passed = [...(removed?.via ?? []), ...(removed?.opened ?? [])].filter(
      (one) => !anothers(one),
    );
    const sites = [key, ...passed];
    // A passed-through name may lie above a listed site, whose cookies are still its own.
    const listed = (store?.records() ?? [])
      .map((record) => record.site)
      .filter((site) => !nameAtOrUnder(key, site));
    const ofListed = (cookie: HostCookie): boolean =>
      listed.some((site) => nameAtOrUnder(cookie.domain, site));
    const shown = await store?.shownSites();
    const names = [...(shown?.sites ?? [])];
    const under = names
      .map(([one]) => one)
      .filter((one) => sites.some((site) => nameAtOrUnder(one, site)) && !anothers(one));
    const pages = names.filter(([, as]) => as === "page").map(([one]) => one);
    let failed = shown?.unread ?? false;
    try {
      await this.core.options.host.kept?.forget(
        (cookies) => [
          ...cookiesOfSite(cookies, key),
          ...passed
            .flatMap((one) => cookiesOfSite(cookies, one))
            .filter((cookie) => !ofListed(cookie)),
        ],
        [...new Set([...sites, ...under])].flatMap(siteOrigins),
        // The entries' own names too: their pages may have been open before this list was kept.
        [...new Set([...pages, ...others, ...sites])].flatMap(siteOrigins),
      );
    } catch {
      failed = true;
    }
    for (const [taskId, browser] of using) {
      if (this.core.browsers.get(taskId) !== browser) continue;
      const notices = browser.notices;
      notices.notice = `${notices.notice ? `${notices.notice} ` : ""}The captain removed the sign-in kept for ${key} from ${HERE.this}, so this browser is no longer signed in there. Ask on a card if the task still needs that site.`;
      this.core.options.note?.(taskId, said("recordNoteHostBrowserSignInRemoved", { site: key }));
      this.core.options.onChange?.(taskId);
    }
    return failed
      ? {
          ok: false,
          text: `${HERE.This} removed ${key} from the list, but could not clear everything it kept there. Remove all clears the rest, with every other sign-in.`,
        }
      : { ok: true };
  }

  /**
   * The captain's Remove all in Settings: every entry goes from this
   * computer, every browser in the kept profile reopens its page out of it,
   * signed out, and the kept profile signs out of every site - those on the
   * list and any it holds that never reached it. Each crewmate whose browser
   * could use a sign-in is told on its next command.
   */
  async removeAll(): Promise<TaskBrowserCommandResult> {
    const store = this.core.options.signIns;
    for (const record of store?.records() ?? []) store?.remove(record.site);
    // Every grant goes before anything waits, so no open while the kept
    // profile empties - and none after a failed try - finds its way back in.
    const touched = [...this.core.browsers].filter(
      ([, browser]) => browser.kept || browser.saved.size > 0,
    );
    for (const [, browser] of this.core.browsers) {
      browser.saved.clear();
      browser.passed = undefined;
      browser.automaticTried = undefined;
    }
    // The kept profile empties only once no browser draws from it.
    await Promise.all(
      touched.map(([taskId, browser]) =>
        this.core.serial(taskId, async () => {
          if (this.core.browsers.get(taskId) !== browser || !browser.kept) return;
          await this.move(taskId, browser, false, addressOf(browser, browser.current));
        }),
      ),
    );
    let failed = false;
    try {
      await this.core.options.host.kept?.forgetAll();
      await store?.forgetShown();
    } catch {
      failed = true;
    }
    for (const [taskId, browser] of touched) {
      if (this.core.browsers.get(taskId) !== browser) continue;
      const notices = browser.notices;
      notices.notice = `${notices.notice ? `${notices.notice} ` : ""}The captain removed every sign-in kept on ${HERE.this}, so this browser is no longer signed in anywhere. Ask on a card if the task still needs a site signed in.`;
      this.core.options.note?.(taskId, said("recordNoteHostBrowserSignInsRemoved"));
      this.core.options.onChange?.(taskId);
    }
    return failed
      ? {
          ok: false,
          text: `${HERE.This} removed every site from the list, but could not sign the kept profile out of them all. Remove all again.`,
        }
      : { ok: true };
  }

  /**
   * The crewmate's browser leaves the kept profile for a site it may not
   * use there: the site opens in an empty context of its own, signed out,
   * and its next answer says so.
   */
  private async leaveKept(taskId: string, browser: Browser, url: string): Promise<void> {
    if (this.core.browsers.get(taskId) !== browser || !browser.kept) return;
    if (this.allows(browser, url)) return;
    if (!(await this.move(taskId, browser, false, url))) return;
    browser.blockedKept = true;
    // i18n-exempt: the crewmate reads it, and words served to a model stay English
    browser.notices.keep(
      "pageNotes",
      `Infinitary did that, not the site, so it does not mean a saved sign-in failed: do not set saved_failed. Open the address yourself with ${browserCommand("open <url>")}: a sign-in the captain lets tasks use without asking opens then.`,
    );
  }

  /**
   * The browser's pages reopen at `url` in the kept profile or out of it,
   * and its crewmate's next answer says which. The load's outcome, or
   * nothing when they could not.
   */
  private async move(
    taskId: string,
    browser: Browser,
    kept: boolean,
    url: string,
    replaced?: () => void,
  ): Promise<HostLoadOutcome | undefined> {
    const outcome = await this.core.moveProfile(taskId, browser, kept, url, replaced);
    if (!outcome || this.core.browsers.get(taskId) !== browser) return undefined;
    const site = siteOf(url);
    browser.notices.keep(
      "pageNotes",
      kept
        ? `This browser opened ${site} in the kept profile, where the captain's sign-in for it stays; refs from before are gone.`
        : `This task may not use the captain's sign-ins at ${site}, so the browser opened it in an empty context of its own, signed out; refs from before are gone.`,
    );
    return outcome;
  }
}
