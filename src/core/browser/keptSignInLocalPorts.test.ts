import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { atOrUnder, coversSite, namesPage, sameSignInSite, WebSignIns } from "./webSignIns";

/**
 * Intent, the captain's rule: on a local page a kept sign-in works only on the
 * exact port it was kept for, and a public name is one site at every port
 * (docs/task-browser.md, "What a task may open there").
 */
const sid = (domain: string, hostOnly = true): HostCookie => ({
  name: "sid",
  value: "sam-1",
  domain,
  hostOnly,
  path: "/",
  secure: false,
  httpOnly: true,
  sameSite: "strict",
});
const request = { site: "", reason: "The page needs your sign-in", after: "read the page" };

function onThisComputer() {
  const signIns = new WebSignIns(
    join(scratchDir("infinitary-local-ports-"), "web-sign-ins"),
    () => 1_000,
  );
  const h = { ...harness({ signIns, now: () => 1_000 }), signIns };
  h.kept.cookies.cookies = [sid("localhost"), sid("127.0.0.1"), sid("::1")];
  return h;
}
const last = (h: ReturnType<typeof onThisComputer>) => h.pages.at(-1) as FakePage;

describe("a kept sign-in on a local page works only on its own port", () => {
  for (const [host, other] of [
    ["localhost", "localhost"],
    ["127.0.0.1", "127.0.0.1"],
    ["[::1]", "[::1]"],
    ["app.localhost", "app.localhost"],
    ["localhost", "app.localhost"],
  ] as const) {
    it(`opens ${host}:5173 signed in where it was kept, and ${other}:4000 in an empty context`, async () => {
      const h = onThisComputer();
      h.signIns.record(`${host}:5173`, { automatic: true });
      await h.browsers.forTask("t1").navigate({ url: `http://${other}:4000/` });
      expect(last(h).opened.kept).toBeUndefined();
      expect(last(h).cookies.cookies).toEqual([]);
      await h.browsers.forTask("t2").navigate({ url: `http://${host}:5173/` });
      expect(last(h).opened.kept).toBe(true);
    });
  }

  it("covers a local page a sign-in passed through at that page's own port", async () => {
    const h = onThisComputer();
    h.signIns.record("club.example", { automatic: true, via: ["localhost:1455"] });
    await h.browsers.forTask("t1").navigate({ url: "http://localhost:4000/" });
    expect(last(h).opened.kept).toBeUndefined();
    await h.browsers.forTask("t2").navigate({ url: "http://localhost:1455/" });
    expect(last(h).opened.kept).toBe(true);
  });

  it("is offered under Ask me each time on its own port alone", async () => {
    const h = onThisComputer();
    h.signIns.record("localhost:5173", { automatic: false });
    for (const [task, port] of [
      ["t1", 4000],
      ["t2", 5173],
    ] as const) {
      await h.browsers.forTask(task).navigate({ url: `http://localhost:${port}/` });
      await h.browsers.requestHelp(task, { ...request, site: `localhost:${port}` });
    }
    expect(h.browsers.fact("t1")).not.toHaveProperty("offer");
    expect(h.browsers.fact("t2")).toMatchObject({ offer: { site: "localhost:5173" } });
  });

  it("takes a page in the kept profile out of it when it moves to another port", async () => {
    const h = onThisComputer();
    h.signIns.record("localhost:5173", { automatic: true });
    const browser = h.browsers.forTask("t1");
    await browser.navigate({ url: "http://localhost:5173/" });
    expect(last(h).opened.kept).toBe(true);
    await browser.navigate({ url: "http://localhost:4000/" });
    expect(last(h).opened.kept).toBeUndefined();
  });

  it("keeps each local port as its own entry with its own rule", () => {
    const { signIns } = onThisComputer();
    signIns.record("localhost:5173", { automatic: false });
    signIns.record("localhost:4000", { automatic: true });
    expect(signIns.list().map(({ site, automatic }) => [site, automatic === true])).toEqual([
      ["localhost:4000", true],
      ["localhost:5173", false],
    ]);
  });

  it("keeps a sign-in shared with the names under a local name at the page's port", async () => {
    const h = onThisComputer();
    const page = "http://login.app.localhost:5173/";
    await h.browsers.forTask("t1").navigate({ url: page });
    const handle = { session: h.browsers.session, generation: 1 };
    const site = "login.app.localhost:5173";
    await h.browsers.requestHelp("t1", { ...request, site, signIn: true });
    await h.browsers.takeControl("t1", handle);
    h.kept.cookies.cookies = [sid("app.localhost", false)];
    await last(h).load(page);
    await vi.waitFor(() =>
      expect(h.browsers.fact("t1")).toMatchObject({ keepAs: "app.localhost:5173" }),
    );
    const answer = { site: "app.localhost:5173", automatic: true };
    expect(await h.browsers.returnControl("t1", handle, answer)).toEqual({ ok: true });
    expect(h.signIns.list().map(({ site }) => site)).toEqual(["app.localhost:5173"]);
    for (const [task, port, kept] of [
      ["t2", 5173, true],
      ["t3", 4000, undefined],
    ] as const) {
      await h.browsers.forTask(task).navigate({ url: `http://app.localhost:${port}/` });
      expect(last(h).opened.kept).toBe(kept);
    }
  });

  it("leaves a public name one site at every port", async () => {
    const h = onThisComputer();
    h.signIns.record("club.example:8443", { automatic: true });
    await h.browsers.forTask("t1").navigate({ url: "https://club.example:9443/" });
    expect(last(h).opened.kept).toBe(true);
  });
});

/** Each host with the hosts at or above it, worked out by hand. */
const HOSTS = {
  localhost: { local: true, above: ["localhost"] },
  "app.localhost": { local: true, above: ["app.localhost", "localhost"] },
  "login.app.localhost": {
    local: true,
    above: ["login.app.localhost", "app.localhost", "localhost"],
  },
  "127.0.0.1": { local: true, above: ["127.0.0.1"] },
  "127.8.0.1": { local: true, above: ["127.8.0.1"] },
  "[::1]": { local: true, above: ["[::1]"] },
  "club.example": { local: false, above: ["club.example"] },
  "www.club.example": { local: false, above: ["www.club.example", "club.example"] },
  "notlocalhost.example": { local: false, above: ["notlocalhost.example"] },
  "nas.lan": { local: false, above: ["nas.lan"] },
  "192.168.1.5": { local: false, above: ["192.168.1.5"] },
} as const;
const PORTS = ["", ":4000", ":5173", ":8443"] as const;

const SITES = Object.entries(HOSTS).flatMap(([host, { local, above }]) =>
  PORTS.map((port) => ({
    site: `${host}${port}`,
    host,
    port,
    local,
    above: above as readonly string[],
  })),
);

describe("which page a kept site covers, over every pair of site shapes", () => {
  it("never covers a local page at a port other than its own, and covers a public name at every port", () => {
    let covered = 0;
    for (const kept of SITES) {
      for (const page of SITES) {
        const pair = `${kept.site} -> ${page.site}`;
        const ports = page.port === kept.port || !(page.local || kept.local);
        const under = ports && page.above.includes(kept.host);
        const either = under || (ports && kept.above.includes(page.host));
        const entry = { site: "elsewhere.example", savedAt: 1, id: "one" };
        expect(atOrUnder(page.site, kept.site), pair).toBe(under);
        expect(sameSignInSite(kept.site, page.site), pair).toBe(either);
        expect(coversSite({ ...entry, site: kept.site }, page.site), pair).toBe(under);
        expect(coversSite({ ...entry, via: [kept.site] }, page.site), pair).toBe(either);
        // The name a question shows never covers another port of a local page either.
        if (page.local && page.port !== kept.port) {
          expect(namesPage(kept.site, page.site), pair).toBe(false);
        }
        if (under) covered += 1;
      }
    }
    // Hosts at or above themselves: 9 local pairs at 4 equal ports, 6 public pairs at 16.
    expect(covered).toBe(9 * 4 + 6 * 16);
  });
});
