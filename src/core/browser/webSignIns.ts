import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  bareSiteName,
  namesPage,
  portOf,
  portsAgree,
  signInSite,
  siteHostname,
} from "@shared/signInSite";
import type { SavedSignIn } from "@shared/taskBrowser";
import { z } from "zod";
import type { HostCookie } from "../host";

export { namesPage, signInSite, siteHostname };

/**
 * The signed-in sites a computer keeps (docs/task-browser.md, "Signed-in
 * sites"): the one writer over `userData/web-sign-ins/`, a 0700 folder with
 * one 0600 file per site.
 *
 * The sign-in itself stays where the browser engine put it, in the
 * computer's kept profile; this list holds none of it - no cookie, no page
 * storage. It holds which sites the captain signed in to there, when, the
 * captain's rule for each (`automatic`: later tasks use it without asking;
 * otherwise the captain is asked on a card each time), the sign-in pages passed through on
 * the way (`via`), which a task allowed the site may open too, and when a
 * crewmate last said the sign-in did not sign its page in.
 *
 * A file from before, a copy of a site's cookies and page storage (version
 * 1), retires: it is deleted unread the first time the list meets it.
 *
 * Beside the entries, one text file names every site the kept profile showed
 * (`shown`), for Remove: an engine keeps what a site stored inside another
 * site's page apart, and Chrome never tells whose page that was.
 */

/** How the kept profile showed a site: on a page of its own, or only in a frame of another's. */
export type ShownAs = "page" | "frame";

export type SignedInSite = {
  site: string;
  /** When the captain signed in there, last. */
  savedAt: number;
  id: string;
  /** Later tasks use it without asking; otherwise the captain is asked each time. */
  automatic?: boolean;
  /** The sign-in pages the captain passed through on the way, by site. */
  via?: string[];
  /**
   * Other names under the site that task browsers opened with this sign-in,
   * in an entry written before the kept profile's own list (`shown`) held
   * them. Nothing adds to it; Remove still reads it.
   */
  opened?: string[];
  /** When a crewmate last said this sign-in did not sign its page in; absent while none has. */
  failedAt?: number;
};

const recordSchema = z.object({
  version: z.literal(2),
  site: z.string().min(1),
  savedAt: z.number(),
  id: z.string().min(1),
  automatic: z.boolean().optional(),
  via: z.array(z.string().min(1)).optional(),
  opened: z.array(z.string().min(1)).optional(),
  failedAt: z.number().optional(),
});

/**
 * The cookies that make up one site's signed-in state: those the browser
 * sends to the site's own name - its own, and those its parent shares with
 * every name under it - and those of the names under it, where a sign-in
 * often starts. Cookies of a sibling or another site are not its.
 */
export function cookiesOfSite(cookies: readonly HostCookie[], site: string): HostCookie[] {
  const name = siteHostname(site);
  return cookies.filter((cookie) => {
    const domain = bareSiteName(cookie.domain);
    if (!domain) return false;
    if (domain === name) return true;
    // A cookie under the site's own name.
    if (domain.endsWith(`.${name}`)) return true;
    // A cookie the site's parent shares with every name under it.
    return !cookie.hostOnly && name.endsWith(`.${domain}`);
  });
}

/** A site's own origins, whose page storage is the site's: plain and secure, at its host and port. */
export function siteOrigins(site: string): string[] {
  const key = signInSite(site);
  return [`http://${key}`, `https://${key}`];
}

/**
 * Whether a site's name is an entry's or under it, whatever the ports of
 * both, as cookies go. For what Remove clears, never for what a sign-in opens
 * (`atOrUnder`).
 */
export function nameAtOrUnder(site: string, entry: string): boolean {
  const name = siteHostname(site);
  const above = siteHostname(entry);
  return name === above || name.endsWith(`.${above}`);
}

/**
 * Whether two sites are one for a task's allowance: the same name, or one
 * served under the other (`www.example.com` and `example.com`), at ports
 * that agree (`portsAgree`).
 */
export function sameSignInSite(a: string, b: string): boolean {
  return portsAgree(a, b) && (nameAtOrUnder(a, b) || nameAtOrUnder(b, a));
}

/**
 * The site a sign-in made at `site` covers, as the store keys its entry: the
 * widest name among the cookies the browser sends to the page that its
 * parent shares with every name under it (`apple.com` for a sign-in at
 * `idmsa.apple.com`), with the page's port on a local page, otherwise the
 * page's own host and port. The engine
 * never accepts a cookie on a public suffix, so this stops at the
 * registrable domain with no list of suffixes.
 */
export function signedInSiteOf(site: string, cookies: readonly HostCookie[]): string {
  const name = siteHostname(site);
  let widest: string | undefined;
  for (const cookie of cookies) {
    const domain = bareSiteName(cookie.domain);
    if (cookie.hostOnly || !domain.includes(".")) continue;
    if (domain !== name && !name.endsWith(`.${domain}`)) continue;
    if (!widest || domain.length < widest.length) widest = domain;
  }
  if (!widest || widest === name) return signInSite(site);
  const { port, local } = portOf(site);
  return local && port ? `${widest}:${port}` : widest;
}

/**
 * Whether a page at `site` lies at an entry's site or under it
 * (`idmsa.apple.com` under `apple.com`), at ports that agree (`portsAgree`).
 */
export function atOrUnder(site: string, entry: string): boolean {
  return portsAgree(site, entry) && nameAtOrUnder(site, entry);
}

/** Whether an entry signs a page at `site` in: its own site, one under it, or a sign-in page it passed through. */
export function coversSite(record: SignedInSite, site: string): boolean {
  return (
    atOrUnder(site, record.site) || (record.via ?? []).some((via) => sameSignInSite(via, site))
  );
}

/**
 * A file of the sites shown. Each computer's has a name of its own, so where
 * a first mate's move brings one beside another both stay and both are read.
 */
const SHOWN_FILE = /^shown-.+\.txt$/;

export class WebSignIns {
  /** The sites this run showed, and its reads and writes of their files, one after the other. */
  private readonly shownNow = new Map<string, ShownAs>();
  private shownWork: Promise<void> = Promise.resolve();

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every signed-in site, by site, as Settings lists them. */
  list(): SavedSignIn[] {
    return this.records()
      .map(({ site, savedAt, id, automatic }) => ({
        site,
        savedAt,
        id,
        ...(automatic ? { automatic } : {}),
      }))
      .sort((a, b) => a.site.localeCompare(b.site));
  }

  /** Every signed-in site, whole. */
  records(): SignedInSite[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root)
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.read(join(this.root, name)))
      .filter((record): record is SignedInSite => record !== undefined);
  }

  /** The entry keyed by exactly this site, or nothing (an unreadable or retired file is nothing). */
  get(site: string): SignedInSite | undefined {
    return this.read(this.fileFor(signInSite(site)));
  }

  /**
   * The entry a page at `site` may be signed in by: one whose site is the
   * page's or a name above it, or whose sign-in pages passed through hold
   * the page's site. One that also covers `prefer` (the browser's first
   * address) comes first, then one the page lies under, then the newest.
   */
  find(site: string, prefer?: string): SignedInSite | undefined {
    const rank = (record: SignedInSite): number =>
      (prefer && coversSite(record, prefer) ? 2 : 0) + (atOrUnder(site, record.site) ? 1 : 0);
    return this.records()
      .filter((record) => coversSite(record, site))
      .sort((a, b) => rank(b) - rank(a) || b.savedAt - a.savedAt)[0];
  }

  /**
   * The entry that is the page's own: one whose site is the page's or a name
   * above it, the narrowest first. A sign-in page another entry merely passed
   * through (`via`) is not its own.
   */
  own(site: string): SignedInSite | undefined {
    return this.records()
      .filter((record) => atOrUnder(site, record.site))
      .sort((a, b) => b.site.length - a.site.length)[0];
  }

  /**
   * The captain signed in to a site in the kept profile and handed the
   * browser back: its entry, with the captain's rule and the sign-in pages
   * passed through. An entry already there keeps its id and the pages it named;
   * a crewmate's mark that it failed goes, since the captain signed in again.
   * Entries for names under the site (an older `developer.apple.com` once
   * `apple.com` is kept) fold into it, their id, pages and opened names with them, so a
   * task allowed the narrower one keeps its allowance.
   */
  record(site: string, rule: { automatic: boolean; via?: readonly string[] }): SignedInSite {
    const key = signInSite(site);
    const before = this.get(key);
    const under = this.records().filter(
      (record) => record.site !== key && atOrUnder(record.site, key),
    );
    const via = [
      ...new Set(
        [
          ...(before?.via ?? []),
          ...under.flatMap((one) => [one.site, ...(one.via ?? [])]),
          ...(rule.via ?? []),
        ].map(signInSite),
      ),
    ].filter((one) => one !== key);
    const opened = [
      ...new Set([...(before?.opened ?? []), ...under.flatMap((one) => one.opened ?? [])]),
    ].filter((one) => one !== key && !via.includes(one));
    const record: SignedInSite = {
      site: key,
      savedAt: this.now(),
      id: before?.id ?? under[0]?.id ?? randomUUID(),
      ...(rule.automatic ? { automatic: true } : {}),
      ...(via.length > 0 ? { via } : {}),
      ...(opened.length > 0 ? { opened } : {}),
    };
    this.write(record);
    for (const one of under) rmSync(this.fileFor(one.site), { force: true });
    return record;
  }

  /**
   * A crewmate said the sign-in it was given did not sign its page in: the
   * entry keeps the mark, with when, until the captain signs in again.
   * False when that entry was removed or replaced since.
   */
  markFailed(site: string, id: string): boolean {
    const record = this.get(site);
    if (!record || record.id !== id) return false;
    this.write({ ...record, failedAt: this.now() });
    return true;
  }

  /** The captain's rule for a site, bound to the entry shown in Settings. */
  allowAutomatic(site: string, id: string, automatic: boolean): boolean {
    const record = this.get(site);
    if (!record || record.id !== id) return false;
    const { automatic: _was, ...rest } = record;
    this.write(automatic ? { ...rest, automatic: true } : rest);
    return true;
  }

  remove(site: string): SignedInSite | undefined {
    const record = this.get(site);
    rmSync(this.fileFor(signInSite(site)), { force: true });
    return record;
  }

  /**
   * The kept profile is about to load a document of `site`, as a page or in a
   * page's frame. It stays named past its entry's Remove, since another
   * site's storage may lie under its pages, until `forgetShown`.
   */
  shown(site: string, as: ShownAs): void {
    const key = signInSite(site);
    const before = this.shownNow.get(key);
    if (before === as || before === "page") return;
    this.shownNow.set(key, as);
    // A disk that takes no write now is given these names again with the next site's.
    this.shownWork = this.shownWork.then(() => this.writeShown()).catch(() => {});
  }

  /**
   * Every site the kept profile showed since it was last emptied, a page's own
   * rather than a frame's where it was both. `unread` when a file of them
   * cannot be read: the sites are then only those this run showed.
   */
  async shownSites(): Promise<{ sites: Map<string, ShownAs>; unread: boolean }> {
    await this.shownWork;
    let unread = false;
    const sites = await this.readShown().catch(() => {
      unread = true;
      return new Map<string, ShownAs>();
    });
    for (const [site, as] of this.shownNow) if (sites.get(site) !== "page") sites.set(site, as);
    return { sites, unread };
  }

  /** The kept profile was emptied: nothing any site stored is left in it. */
  async forgetShown(): Promise<void> {
    this.shownNow.clear();
    const removal = this.shownWork.then(async () => {
      for (const file of await this.shownFiles()) await rm(join(this.root, file), { force: true });
    });
    this.shownWork = removal.catch(() => {});
    await removal;
  }

  private async writeShown(): Promise<void> {
    const kept = await this.readShown();
    const lines = [...this.shownNow]
      .filter(([site, as]) => kept.get(site) !== "page" && kept.get(site) !== as)
      .map(([site, as]) => `\n${as} ${site}`);
    if (lines.length === 0) return;
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    // A line break leads each line, so one a crash cut short never spoils the next.
    await appendFile(
      join(this.root, (await this.shownFiles())[0] ?? `shown-${randomUUID()}.txt`),
      lines.join(""),
      { mode: 0o600 },
    );
  }

  private async readShown(): Promise<Map<string, ShownAs>> {
    const sites = new Map<string, ShownAs>();
    for (const file of await this.shownFiles()) {
      for (const line of (await readFile(join(this.root, file), "utf8")).split("\n")) {
        const [, as, site] = /^(page|frame) (\S+)$/.exec(line) ?? [];
        if (site && sites.get(site) !== "page") sites.set(site, as as ShownAs);
      }
    }
    return sites;
  }

  /** None where the folder was never made. */
  private async shownFiles(): Promise<string[]> {
    const names = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return names.filter((name) => SHOWN_FILE.test(name)).sort();
  }

  private read(file: string): SignedInSite | undefined {
    if (!existsSync(file)) return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
    // A copy from before retires unread.
    if ((raw as { version?: unknown } | null)?.version === 1) {
      rmSync(file, { force: true });
      return undefined;
    }
    const parsed = recordSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    const { version: _version, ...record } = parsed.data;
    return record;
  }

  /** Write one site's file, whole, never readable by anyone else even mid-write. */
  private write(record: SignedInSite): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = this.fileFor(record.site);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 2, ...record })}\n`, { mode: 0o600 });
    renameSync(temp, file);
  }

  /** A site's file: named by a digest, since a site's own name may hold a colon or brackets. */
  private fileFor(site: string): string {
    return join(this.root, `${createHash("sha256").update(site).digest("hex").slice(0, 32)}.json`);
  }
}
