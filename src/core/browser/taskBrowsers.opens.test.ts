import { NO_BROWSER_RULES } from "@shared/browserRules";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type FakePage,
  flush,
  folderServers,
  harness,
} from "../../../tests/helpers/taskBrowserStandIn";
import { HERE } from "../../shared/deviceNames";
import { HostEngineRefused, type HostLoadOutcome } from "../host";
import type { ProjectServer } from "./projectServer";
import { TASK_BROWSER_IDLE_MS } from "./taskBrowsers";
import { WebSignIns } from "./webSignIns";

/**
 * The captain's own opens, a page from the project and Open again
 * (docs/task-browser.md, "A page from the project" and "The view"), when
 * something else happens while they wait: each refuses in words and closes
 * the project folder's server it started, which otherwise closes with the
 * browser. Against the stand-in host (tests/helpers/taskBrowserStandIn.ts).
 */

const PAGE = { folder: "/Users/someone/projects/meteor-run", path: "index.html" };
const POLICY_OFF = { ok: false, text: m.settingsPolicyBrowserOff() };
const NOTHING_TO_OPEN = { ok: false, text: "This task has no browser to open again." };

/** Browsers an administrator can turn off mid-step (docs/task-browser.md, "When an administrator turns task browsers off"). */
function withPolicy(options: Parameters<typeof harness>[0] = {}) {
  let disabled = false;
  const h = harness({ ...options, disabled: () => disabled });
  const turnOff = () => {
    disabled = true;
    h.browsers.policyChanged();
  };
  return { ...h, turnOff };
}

describe("a page from the project that cannot open after all", () => {
  it("answers as Take control does when the crewmate's browser stops before its command ends", async () => {
    const { served, serve } = folderServers();
    const { browsers, pages } = harness({ serve });
    const browser = browsers.forTask("t1");
    await browser.navigate({ url: "http://localhost:5173/" });
    const load = deferred<HostLoadOutcome>();
    (pages[0] as FakePage).pendingLoad = load.promise;
    const running = browser.navigate({ url: "http://localhost:5173/slow" });
    await flush();
    const opening = browsers.openPage("t1", PAGE);
    browsers.stopByCaptain("t1");
    load.resolve({ ok: true });
    await running;
    expect(await opening).toEqual({
      ok: false,
      text: "This browser stopped before you had control.",
    });
    expect(served).toEqual([]);
  });

  it("asks for another press when the crewmate's own open was there first", async () => {
    const { served, serve } = folderServers();
    const held = deferred<void>();
    const { browsers } = harness({ serve, holdOpen: () => held.promise });
    const crewmate = browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    await flush();
    const opening = browsers.openPage("t1", PAGE);
    held.resolve();
    await crewmate;
    expect(await opening).toEqual({
      ok: false,
      text: "This task's browser opened meanwhile; press the button again.",
    });
    expect(served).toEqual([]);
    expect(browsers.fact("t1")).not.toHaveProperty("control");
  });

  it("says the browser stopped when it stops as the page loads", async () => {
    const { served, serve } = folderServers();
    const { browsers, pages } = harness({ serve });
    await browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    const load = deferred<HostLoadOutcome>();
    (pages[0] as FakePage).pendingLoad = load.promise;
    const opening = browsers.openPage("t1", PAGE);
    await flush();
    expect(served).toHaveLength(1);
    browsers.stopByCaptain("t1");
    load.resolve({ ok: true });
    expect(await opening).toEqual({
      ok: false,
      text: "This task's browser stopped before the page opened.",
    });
    expect(served[0]?.closed).toBe(true);
  });

  it("closes the folder's server when the browser stops the moment it opens", async () => {
    const { served, serve } = folderServers();
    const h = harness({
      serve,
      onChange: (taskId) => {
        if (h.browsers.isOpen(taskId)) h.browsers.stopByCaptain(taskId);
      },
    });
    expect(await h.browsers.openPage("t1", PAGE)).toEqual({
      ok: false,
      text: "This task's browser stopped before the page opened.",
    });
    expect(served.map((server) => server.closed)).toEqual([true]);
  });
});

describe("task browsers turned off while the captain's page opens", () => {
  it("refuses with the policy's name while the crewmate's command still ends", async () => {
    const { served, serve } = folderServers();
    const { browsers, pages, turnOff } = withPolicy({ serve });
    const browser = browsers.forTask("t1");
    await browser.navigate({ url: "http://localhost:5173/" });
    const load = deferred<HostLoadOutcome>();
    (pages[0] as FakePage).pendingLoad = load.promise;
    const running = browser.navigate({ url: "http://localhost:5173/slow" });
    await flush();
    const opening = browsers.openPage("t1", PAGE);
    turnOff();
    load.resolve({ ok: true });
    await running;
    expect(await opening).toEqual(POLICY_OFF);
    expect(served).toEqual([]);
  });

  it("opens no browser once the folder is served, and closes that server", async () => {
    const { served, serve } = folderServers();
    const ready = deferred<void>();
    const { browsers, pages, turnOff } = withPolicy({
      serve: async (folder): Promise<ProjectServer> => {
        await ready.promise;
        return serve(folder);
      },
    });
    const opening = browsers.openPage("t1", PAGE);
    await flush();
    turnOff();
    ready.resolve();
    expect(await opening).toEqual(POLICY_OFF);
    expect(pages).toEqual([]);
    expect(served.map((server) => server.closed)).toEqual([true]);
  });

  it("refuses with the policy's name when the page was already loading", async () => {
    const { served, serve } = folderServers();
    const { browsers, pages, turnOff } = withPolicy({ serve });
    await browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    const load = deferred<HostLoadOutcome>();
    (pages[0] as FakePage).pendingLoad = load.promise;
    const opening = browsers.openPage("t1", PAGE);
    await flush();
    turnOff();
    load.resolve({ ok: true });
    expect(await opening).toEqual(POLICY_OFF);
    expect(served.map((server) => server.closed)).toEqual([true]);
  });

  it("refuses Open again with the policy's name when its page was already loading", async () => {
    const load = deferred<HostLoadOutcome>();
    const h = withPolicy({
      onChange: () => {
        const again = h.pages[1];
        if (again) again.pendingLoad = load.promise;
      },
    });
    await h.browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    h.browsers.stopByCaptain("t1");
    const opening = h.browsers.reopen("t1");
    await flush();
    expect(h.pages[1]?.effects).toEqual(["load http://localhost:5173/"]);
    h.turnOff();
    load.resolve({ ok: true });
    expect(await opening).toEqual(POLICY_OFF);
  });
});

describe("Open again on a page from the project", () => {
  /** The captain's own page from the project, stopped by the captain's Stop browser. */
  async function stoppedPage(options: Parameters<typeof harness>[0] = {}) {
    let refuse = false;
    const { served, serve } = folderServers(() => refuse);
    const h = harness({ ...options, serve });
    expect(await h.browsers.openPage("t1", PAGE)).toMatchObject({ ok: true });
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    const refuseFolder = () => {
      refuse = true;
    };
    return { ...h, served, refuseFolder };
  }

  it("refuses in words when the folder can no longer be served, and opens nothing", async () => {
    const { browsers, pages, refuseFolder } = await stoppedPage();
    refuseFolder();
    expect(await browsers.reopen("t1")).toEqual({
      ok: false,
      text: `${HERE.This} could not serve this project's files.`,
    });
    expect(pages).toHaveLength(1);
  });

  it("opens the address it had moved on to, serving no folder for it", async () => {
    const { served, serve } = folderServers();
    const { browsers, pages } = harness({ serve });
    await browsers.openPage("t1", PAGE);
    const page = pages[0] as FakePage;
    page.current = "https://scores.example.com/meteor-run";
    page.opened.onNavigated(page.current);
    browsers.stopByCaptain("t1");
    expect(await browsers.reopen("t1")).toEqual({ ok: true });
    expect(pages[1]?.effects).toEqual(["load https://scores.example.com/meteor-run"]);
    expect(served).toHaveLength(1);
  });

  it("goes back to the crewmate when the crewmate's browser showed the page, and closes its server with it", async () => {
    const { served, serve } = folderServers();
    const { browsers } = harness({ serve });
    const browser = browsers.forTask("t1");
    await browser.navigate({ url: "http://localhost:5173/" });
    const opened = await browsers.openPage("t1", PAGE);
    if (!opened.ok) throw new Error(opened.text);
    await browsers.returnControl("t1", opened.handle);
    await browser.close();
    expect(await browsers.reopen("t1")).toEqual({ ok: true });
    expect(browsers.fact("t1")).toMatchObject({ url: "http://127.0.0.1:41001/index.html" });
    expect(browsers.fact("t1")).not.toHaveProperty("own");
    expect(browsers.fact("t1")).not.toHaveProperty("control");
    expect(served.map((server) => server.closed)).toEqual([true, false]);
    await browser.close();
    expect(served.map((server) => server.closed)).toEqual([true, true]);
  });

  /** What has changed since the page stopped: each reads `changed` as the browser opens again. */
  const ways: {
    way: string;
    options: (changed: () => boolean) => Parameters<typeof harness>[0];
    text: string;
  }[] = [
    {
      way: "the organization blocks its address",
      options: (changed) => ({
        rules: () => ({ ...NO_BROWSER_RULES, blocked: changed() ? ["*"] : [] }),
      }),
      text: "Your organization blocks",
    },
    {
      way: "no browser starts",
      options: (changed) => ({ refuseOpen: changed }),
      text: `${HERE.This} could not open a browser for this task right now.`,
    },
    {
      way: "only an installed browser may open, and it lets nothing drive it",
      options: (changed) => ({
        installedOnly: changed,
        installedRefusal: new HostEngineRefused("debugging-off", "edge"),
      }),
      text: m.cardBrowserEngineDebuggingOff({ browser: "Microsoft Edge" }),
    },
  ];

  it.each(ways)("says why and keeps no server when $way", async ({ options, text }) => {
    let changed = false;
    const { browsers, served } = await stoppedPage(options(() => changed));
    changed = true;
    const answer = await browsers.reopen("t1");
    expect(answer).toEqual({ ok: false, text: expect.stringContaining(text) });
    expect(served.map((server) => server.closed)).toEqual([true, true]);
    expect(browsers.isOpen("t1")).toBe(false);
  });

  it("keeps no server when another task took the last room", async () => {
    const { browsers, served } = await stoppedPage({ max: 1 });
    await browsers.forTask("t2").navigate({ url: "http://localhost:5174/" });
    expect(await browsers.reopen("t1")).toMatchObject({ ok: false });
    expect(served.map((server) => server.closed)).toEqual([true, true]);
  });

  it("closes the fresh server when the browser stops the moment it opens again", async () => {
    let stop = false;
    const { served, serve } = folderServers();
    const h = harness({
      serve,
      onChange: (taskId) => {
        if (stop && h.browsers.isOpen(taskId)) h.browsers.stopByCaptain(taskId);
      },
    });
    await h.browsers.openPage("t1", PAGE);
    h.browsers.stopByCaptain("t1");
    stop = true;
    expect(await h.browsers.reopen("t1")).toEqual(NOTHING_TO_OPEN);
    expect(served.map((server) => server.closed)).toEqual([true, true]);
  });
});

describe("Open again on the crewmate's page", () => {
  // docs/task-browser.md, "Private sites": a site the captain removed is refused again.
  it("reads the private sites again, so one removed since is refused", async () => {
    let sites = ["wiki.corp.internal"];
    const { browsers, pages } = harness({ privateSites: () => sites });
    const answer = await browsers.forTask("t1").navigate({ url: "http://wiki.corp.internal/" });
    expect(answer.refused).toBeUndefined();
    browsers.stopByCaptain("t1");
    sites = [];
    expect(await browsers.reopen("t1")).toMatchObject({ ok: false });
    expect(pages).toHaveLength(1);
  });

  // docs/task-browser.md, "Who has it": half an hour with no command while nobody watches stops it.
  it("starts its half hour unused at once, and shows the page's own name once it loaded", async () => {
    const load = deferred<HostLoadOutcome>();
    const h = harness({
      onChange: () => {
        const again = h.pages[1];
        if (again) again.pendingLoad = load.promise;
      },
    });
    await h.browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    h.browsers.stopByCaptain("t1");
    const opening = h.browsers.reopen("t1");
    await flush();
    h.changes.length = 0;
    load.resolve({ ok: true });
    expect(await opening).toEqual({ ok: true });
    expect(h.changes).toEqual(["t1"]);
    h.fire(TASK_BROWSER_IDLE_MS);
    expect(h.browsers.fact("t1")).toMatchObject({ state: "stopped", stopped: "idle" });
  });

  it("tells the crewmate that the sign-ins the task may use stay", async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    signIns.record("shop.example.com", { automatic: true });
    const { browsers } = harness({ signIns });
    const browser = browsers.forTask("t1");
    await browser.navigate({ url: "https://shop.example.com/orders" });
    await browser.close();
    await browsers.reopen("t1");
    expect((await browser.inspect({})).text).toContain(
      "a fresh one, where the captain's sign-ins this task may use stay.",
    );
  });

  it("tells why the earlier browser stopped once, not again after the browser that followed it", async () => {
    const { serve } = folderServers();
    const { browsers } = harness({ serve });
    await browsers.openPage("t1", PAGE);
    browsers.stopByCaptain("t1");
    await browsers.reopen("t1");
    await browsers.returnControl("t1", { session: browsers.session, generation: 2 });
    const text = (await browsers.forTask("t1").navigate({ url: "http://localhost:5173/" })).text;
    expect(text).toContain("Opened http://localhost:5173/.");
    expect(text).not.toContain("Your earlier browser");
  });
});
