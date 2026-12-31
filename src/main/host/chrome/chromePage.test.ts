import type { HostPageEvents } from "@core/host";
import { describe, expect, it } from "vitest";
import type { CdpPipe } from "./cdpPipe";
import { type ChromePage, type ChromePageInput, driveChromePage } from "./chromePage";

const TARGET = "target";
const SESSION = "session";

/**
 * A stand-in Chrome over the page's session that answers every command
 * empty, and a page open in it as Chrome orders the page's events. For a
 * move within the document it answers with no loader, then tells of the
 * move and its stop in a later read of the pipe: the order a bare Chrome
 * showed in five rounds of five (INF-17783's move-then-open probe).
 */
async function chromeWithPage(
  quietMoves = false,
): Promise<{ page: ChromePage; navigated: string[] }> {
  const navigated: string[] = [];
  let chrome: ChromePage | undefined;
  const event = (method: string, params: Record<string, unknown>) =>
    chrome?.message(method, params, SESSION);
  let loaders = 0;
  const pipe = {
    send: async (method: string, params: Record<string, unknown> = {}) => {
      if (method !== "Page.navigate") return {};
      const url = String(params.url);
      if (url.includes("#") && quietMoves) {
        setTimeout(() => event("Page.navigatedWithinDocument", { frameId: TARGET, url }), 5);
        return { frameId: TARGET };
      }
      event("Page.frameStartedLoading", { frameId: TARGET });
      if (url.includes("#")) {
        setTimeout(() => {
          event("Page.navigatedWithinDocument", { frameId: TARGET, url });
          event("Page.frameStoppedLoading", { frameId: TARGET });
        }, 5);
        return { frameId: TARGET };
      }
      setTimeout(() => {
        event("Page.frameNavigated", { frame: { id: TARGET, url, securityOrigin: url } });
        event("Page.loadEventFired", {});
        event("Page.frameStoppedLoading", { frameId: TARGET });
      }, 40);
      return { frameId: TARGET, loaderId: `loader-${++loaders}` };
    },
  } as unknown as CdpPipe;
  const events = new Proxy(
    { onNavigated: (url: string) => navigated.push(url) },
    { get: (own, name) => Reflect.get(own, name) ?? (() => undefined) },
  ) as unknown as HostPageEvents;
  chrome = await driveChromePage({
    pipe,
    sessionId: SESSION,
    targetId: TARGET,
    events,
    open: { allow: () => true, onRefused: () => undefined },
    viewport: { width: 1280, height: 800 },
    pictureFromStream: false,
    claims: () => false,
    showWindow: async () => undefined,
    close: () => undefined,
  } as unknown as ChromePageInput);
  return { page: chrome, navigated };
}

describe("a Chrome page's load", () => {
  it("answers an open right after a move within the page with the page it opened", async () => {
    const { page, navigated } = await chromeWithPage();
    expect(await page.page.load("https://a.test/")).toEqual({ ok: true });
    expect(await page.page.load("https://a.test/#moved")).toEqual({ ok: true });
    expect(page.page.url()).toBe("https://a.test/#moved");
    expect(await page.page.load("https://b.test/")).toEqual({ ok: true });
    expect(page.page.url()).toBe("https://b.test/");
    expect(navigated).toEqual(["https://a.test/", "https://a.test/#moved", "https://b.test/"]);
  });

  it("ends a move's wait at once when Chrome starts no load for it", async () => {
    const { page } = await chromeWithPage(true);
    await page.page.load("https://a.test/");
    const started = Date.now();
    expect(await page.page.load("https://a.test/#moved")).toEqual({ ok: true });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

/** A page in a stand-in Chrome whose requests to a site wait, as they do while Chrome asks for a certificate. */
async function waitingOn(requests: { url: string; type: string }[]) {
  const sent: string[] = [];
  const refused: unknown[] = [];
  let chrome: ChromePage | undefined;
  let stop = (): void => undefined;
  const pipe = {
    send: async (method: string) => {
      sent.push(method);
      if (method === "Page.stopLoading") stop();
      if (method !== "Page.navigate") return {};
      chrome?.message("Page.frameStartedLoading", { frameId: TARGET }, SESSION);
      requests.forEach(({ url, type }, at) => {
        chrome?.message(
          "Network.requestWillBeSent",
          {
            requestId: `r${at}`,
            loaderId: "l",
            type,
            frameId: TARGET,
            request: { url, headers: {} },
          },
          SESSION,
        );
      });
      return new Promise((resolve) => {
        // As Chrome answered a stopped load.
        stop = () => resolve({ frameId: TARGET, loaderId: "l", errorText: "net::ERR_ABORTED" });
      });
    },
  } as unknown as CdpPipe;
  chrome = await driveChromePage({
    pipe,
    sessionId: SESSION,
    targetId: TARGET,
    events: new Proxy({}, { get: () => () => undefined }) as unknown as HostPageEvents,
    open: { allow: () => true, onRefused: (refusal: unknown) => refused.push(refusal) },
    viewport: { width: 1280, height: 800 },
    pictureFromStream: false,
    claims: () => false,
    showWindow: async () => undefined,
    close: () => undefined,
  } as unknown as ChromePageInput);
  return { page: chrome.page, sent, refused };
}

// Outside request #2029.
describe("a Chrome page whose site asks for a client certificate", () => {
  const MEMBERS = "https://members.example/";

  it("ends its load with a refusal, and only for the site that asked", async () => {
    const { page, sent, refused } = await waitingOn([{ url: MEMBERS, type: "Document" }]);
    const load = page.load(MEMBERS);
    page.certificateAsked?.({ host: "other.example", port: 443 });
    page.certificateAsked?.({ host: "members.example", port: 8443 });
    expect(sent).not.toContain("Page.stopLoading");
    page.certificateAsked?.({ host: "members.example", port: 443 });
    expect(await load).toEqual({ ok: false, code: "ERR_BAD_SSL_CLIENT_AUTH_CERT" });
    expect(refused).toEqual([{ kind: "client-certificate", url: MEMBERS }]);
  });

  it("names a picture's site, and not the page, as the one that asked", async () => {
    const { page, refused } = await waitingOn([
      { url: "https://news.example/", type: "Document" },
      { url: `${MEMBERS}logo.png`, type: "Image" },
    ]);
    const load = page.load("https://news.example/");
    page.certificateAsked?.({ host: "members.example", port: 443 });
    expect(await load).not.toMatchObject({ code: "ERR_BAD_SSL_CLIENT_AUTH_CERT" });
    expect(refused).toEqual([{ kind: "client-certificate", url: `${MEMBERS}logo.png` }]);
  });
});
