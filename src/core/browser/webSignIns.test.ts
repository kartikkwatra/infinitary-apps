import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostCookie } from "../host";
import {
  cookiesOfSite,
  sameSignInSite,
  signedInSiteOf,
  siteHostname,
  WebSignIns,
} from "./webSignIns";

/**
 * The signed-in sites a computer keeps (docs/task-browser.md, "Signed-in
 * sites"): INF-4585's plan, "WebSignIns becomes the list of signed-in sites
 * and their rule, per computer, with no cookies in it", and old saved
 * sign-ins retire.
 */

const cookie = (domain: string, name: string, extra: Partial<HostCookie> = {}): HostCookie => ({
  name,
  value: `${name}-value`,
  domain,
  hostOnly: !domain.startsWith("."),
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  ...extra,
});

const folder = () => join(scratchDir("infinitary-web-sign-ins-"), "web-sign-ins");

describe("the list of signed-in sites", () => {
  it("keeps one entry per site in a folder only the person can read, with no part of the sign-in in it", () => {
    const root = folder();
    let now = 1_000;
    const store = new WebSignIns(root, () => now);
    expect(store.list()).toEqual([]);
    const aurora = store.record("Aurora.example", { automatic: false, via: ["login.example"] });
    now = 2_000;
    const local = store.record("localhost:5173", { automatic: true });
    expect(store.list()).toEqual([
      { site: "aurora.example", savedAt: 1_000, id: aurora.id },
      { site: "localhost:5173", savedAt: 2_000, id: local.id, automatic: true },
    ]);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    const files = readdirSync(root);
    expect(files).toHaveLength(2);
    for (const file of files) {
      expect(statSync(join(root, file)).mode & 0o777).toBe(0o600);
      // A site's own name, with its colon, never names a file.
      expect(file).toMatch(/^[0-9a-f]{32}\.json$/);
      const written = JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
      expect(Object.keys(written).sort()).toEqual(
        expect.arrayContaining(["id", "savedAt", "site", "version"]),
      );
      expect(written).not.toHaveProperty("cookies");
      expect(written).not.toHaveProperty("storage");
    }
    expect(store.get("AURORA.EXAMPLE")).toMatchObject({ via: ["login.example"] });
  });

  it("keeps the captain's rule across a restart, bound to the entry Settings showed", () => {
    const root = folder();
    const store = new WebSignIns(root);
    const record = store.record("aurora.example", { automatic: false });
    expect(store.get(record.site)?.automatic).toBeUndefined();
    expect(store.allowAutomatic(record.site, record.id, true)).toBe(true);
    const restarted = new WebSignIns(root);
    expect(restarted.get(record.site)?.automatic).toBe(true);
    expect(restarted.allowAutomatic(record.site, record.id, false)).toBe(true);
    expect(new WebSignIns(root).get(record.site)?.automatic).toBeUndefined();
    // An entry removed since is not changed by a stale Settings row.
    store.remove(record.site);
    expect(store.allowAutomatic(record.site, record.id, true)).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it("signing in again keeps the entry, adds the pages passed through, takes the new rule and clears a failure", () => {
    let now = 1_000;
    const store = new WebSignIns(folder(), () => now);
    const first = store.record("aurora.example", { automatic: true, via: ["login.example"] });
    expect(store.markFailed("aurora.example", "another-entry")).toBe(false);
    now = 1_500;
    expect(store.markFailed("aurora.example", first.id)).toBe(true);
    expect(store.get("aurora.example")?.failedAt).toBe(1_500);
    now = 2_000;
    const again = store.record("aurora.example", {
      automatic: false,
      via: ["LOGIN.example", "id.example", "aurora.example"],
    });
    expect(again).toEqual({
      site: "aurora.example",
      savedAt: 2_000,
      id: first.id,
      via: ["login.example", "id.example"],
    });
    expect(store.get("aurora.example")).toEqual(again);
  });

  it("answers what Remove took away, and nothing when none was kept", () => {
    const store = new WebSignIns(folder());
    const record = store.record("aurora.example", { automatic: false, via: ["login.example"] });
    expect(store.remove("aurora.example")).toEqual(record);
    expect(store.remove("aurora.example")).toBeUndefined();
    expect(store.get("aurora.example")).toBeUndefined();
  });

  it("deletes a saved copy of a sign-in from before unread, the first time it meets one", () => {
    const root = folder();
    const store = new WebSignIns(root);
    store.record("aurora.example", { automatic: false });
    const [file] = readdirSync(root);
    // A version 1 file held the site's cookies and page storage.
    writeFileSync(
      join(root, file as string),
      JSON.stringify({
        version: 1,
        site: "aurora.example",
        savedAt: 1,
        id: "old",
        cookies: [cookie("aurora.example", "sid")],
        storage: [],
      }),
    );
    expect(store.list()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  });

  it("reads a broken file as nothing kept, and signing in again replaces it whole", () => {
    const root = folder();
    const store = new WebSignIns(root);
    store.record("aurora.example", { automatic: false });
    const [file] = readdirSync(root);
    writeFileSync(join(root, file as string), "{ not json");
    expect(store.get("aurora.example")).toBeUndefined();
    expect(store.list()).toEqual([]);
    store.record("aurora.example", { automatic: false });
    expect(JSON.parse(readFileSync(join(root, file as string), "utf8"))).toMatchObject({
      version: 2,
      site: "aurora.example",
    });
  });
});

describe("which sites one allowance covers", () => {
  it("takes a site and the names under it as one, a public name at every port and a local page only at its own, never a sibling or a lookalike", () => {
    expect(sameSignInSite("aurora.example", "www.aurora.example:8443")).toBe(true);
    expect(sameSignInSite("login.aurora.example", "aurora.example")).toBe(true);
    expect(sameSignInSite("localhost:5173", "localhost:4000")).toBe(false);
    expect(sameSignInSite("aurora.example", "notaurora.example")).toBe(false);
    expect(sameSignInSite("login.aurora.example", "www.aurora.example")).toBe(false);
    expect(sameSignInSite("aurora.example", "skyfare.example")).toBe(false);
  });
});

describe("which cookies make up a site's sign-in", () => {
  const jar = [
    cookie("aurora.example", "own"),
    cookie(".aurora.example", "shared-by-parent"),
    cookie("login.aurora.example", "where-sign-in-started"),
    cookie("www.aurora.example", "under-it-too"),
    cookie("example", "public-ish-parent-host-only"),
    cookie(".skyfare.example", "another-site"),
    cookie("notaurora.example", "lookalike"),
  ];

  it("takes the site's own, its parent's shared ones and those under it, never a sibling's or another site's", () => {
    expect(cookiesOfSite(jar, "aurora.example").map((c) => c.name)).toEqual([
      "own",
      "shared-by-parent",
      "where-sign-in-started",
      "under-it-too",
    ]);
    expect(cookiesOfSite(jar, "login.aurora.example:8443").map((c) => c.name)).toEqual([
      "shared-by-parent",
      "where-sign-in-started",
    ]);
  });

  it("reads a site on this Mac by its name alone, as cookies do", () => {
    const local = [cookie("localhost", "sid"), cookie("127.0.0.1", "other"), cookie("::1", "six")];
    expect(cookiesOfSite(local, "localhost:5173").map((c) => c.name)).toEqual(["sid"]);
    expect(cookiesOfSite(local, "127.0.0.1:4000").map((c) => c.name)).toEqual(["other"]);
    expect(cookiesOfSite(local, "[::1]:4000").map((c) => c.name)).toEqual(["six"]);
    expect(siteHostname("[::1]:4000")).toBe("::1");
  });
});

describe("the site a sign-in covers (INF-6279's plan: key each entry by the site its own cookies cover)", () => {
  it("is the widest name the page's parent shares its cookies under, never a sibling's or a name under the page", () => {
    const cookies = [
      cookie(".apple.example", "myacinfo"),
      cookie("idmsa.apple.example", "session"),
      cookie(".deep.idmsa.apple.example", "below"),
      cookie(".other.example", "tracker"),
    ];
    expect(signedInSiteOf("idmsa.apple.example", cookies)).toBe("apple.example");
    // Only host-only cookies: the page's own host and port.
    expect(signedInSiteOf("localhost:5173", [cookie("localhost", "sid")])).toBe("localhost:5173");
    expect(signedInSiteOf("idmsa.apple.example", [cookie("idmsa.apple.example", "session")])).toBe(
      "idmsa.apple.example",
    );
  });

  it("folds an entry kept before under a narrower name into the wider one, keeping its id for a task allowed it", () => {
    const store = new WebSignIns(folder(), () => 1_000);
    const before = store.record("developer.apple.example", {
      automatic: false,
      via: ["idmsa.apple.example"],
    });
    const wider = store.record("apple.example", { automatic: true });
    expect(store.records()).toEqual([
      {
        site: "apple.example",
        savedAt: 1_000,
        id: before.id,
        automatic: true,
        via: ["developer.apple.example", "idmsa.apple.example"],
      },
    ]);
    expect(wider.id).toBe(before.id);
    expect(store.find("appstoreconnect.apple.example")?.id).toBe(before.id);
    expect(store.find("apple.example.attacker.example")).toBeUndefined();
  });
});

// INF-21959: Remove clears what a site stored inside other sites' pages, which
// Chrome does only for a page it is told of, so the list says which were shown.
describe("the sites the kept profile showed", () => {
  const shownBy = async (store: WebSignIns) => [...(await store.shownSites()).sites].sort();
  const shownIn = (root: string) => shownBy(new WebSignIns(root));
  /** A run that showed one site's page and ended once its name was written. */
  const showing = async (root: string, site: string) => {
    const store = new WebSignIns(root);
    store.shown(site, "page");
    await store.shownSites();
  };
  const shownFiles = (root: string) => readdirSync(root).filter((name) => name.endsWith(".txt"));

  it("keeps each once across restarts, as a page where it was ever one, in a file only the person can read", async () => {
    const root = folder();
    const store = new WebSignIns(root);
    store.record("club.example", { automatic: false });
    store.shown("Club.example", "frame");
    store.shown("shop.example:8443", "page");
    store.shown("club.example", "page");
    store.shown("club.example", "frame");
    store.shown("widget.club.example", "frame");
    const expected = [
      ["club.example", "page"],
      ["shop.example:8443", "page"],
      ["widget.club.example", "frame"],
    ];
    expect(await shownBy(store)).toEqual(expected);
    expect(await shownIn(root)).toEqual(expected);
    // The signed-in sites stay their own list, and Remove's entry takes no name out of this one.
    expect(store.records().map((record) => record.site)).toEqual(["club.example"]);
    store.remove("club.example");
    expect(await shownIn(root)).toEqual(expected);
    const [file, ...more] = shownFiles(root);
    expect(more).toEqual([]);
    expect(statSync(join(root, file as string)).mode & 0o777).toBe(0o600);
  });

  it("reads past a line a crash cut short, and never joins the next to it", async () => {
    const root = folder();
    await showing(root, "club.example");
    const [file] = shownFiles(root);
    appendFileSync(join(root, file as string), "\npage shop.exa");
    appendFileSync(join(root, file as string), "\npa");
    await showing(root, "news.example");
    expect(shownFiles(root)).toEqual([file]);
    expect(await shownIn(root)).toEqual([
      ["club.example", "page"],
      ["news.example", "page"],
      ["shop.exa", "page"],
    ]);
  });

  it("keeps a name the disk refused with the next one it takes", async () => {
    const root = folder();
    mkdirSync(root, { recursive: true });
    const store = new WebSignIns(root);
    chmodSync(root, 0o500);
    try {
      store.shown("club.example", "page");
      expect(await shownBy(store)).toEqual([["club.example", "page"]]);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      chmodSync(root, 0o700);
    }
    store.shown("shop.example", "frame");
    await store.shownSites();
    expect(await shownIn(root)).toEqual([
      ["club.example", "page"],
      ["shop.example", "frame"],
    ]);
  });

  it("reads both computers' lists where a first mate's move brought one beside the other", async () => {
    const here = folder();
    const there = folder();
    await showing(here, "club.example");
    await showing(there, "shop.example");
    for (const name of shownFiles(there)) {
      expect(readdirSync(here)).not.toContain(name);
      renameSync(join(there, name), join(here, name));
    }
    expect(await shownIn(here)).toEqual([
      ["club.example", "page"],
      ["shop.example", "page"],
    ]);
  });

  it("forgets them all with the profile Remove all emptied, and starts again", async () => {
    const root = folder();
    const store = new WebSignIns(root);
    store.shown("club.example", "page");
    await store.shownSites();
    expect(await shownIn(root)).toEqual([["club.example", "page"]]);
    await store.forgetShown();
    expect(await shownIn(root)).toEqual([]);
    store.shown("club.example", "frame");
    await store.shownSites();
    expect(await shownIn(root)).toEqual([["club.example", "frame"]]);
  });
});
