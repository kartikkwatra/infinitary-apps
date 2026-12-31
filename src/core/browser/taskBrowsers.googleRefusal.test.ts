import type { HostBrowserEngine } from "@core/host";
import { describe, expect, it } from "vitest";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";

/**
 * Google's refusal of a sign-in in the built-in engine (docs/task-browser.md,
 * "Google's sign-in"), against the stand-in host. Outside request #1047: a
 * person who took control of a task's browser to sign in to Google met
 * Google's "This browser or app may not be secure" page, and the step stayed
 * blocked with nothing from Infinitary saying why or what to do. INF-12544
 * reproduced it on the built-in engine only; Google accepts the installed
 * Google Chrome. The addresses are the ones Google served in that run.
 */

const SIGN_IN =
  "https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn&flowEntry=ServiceLogin&dsh=S-1440991824:1797096864123046";
const REJECTED =
  "https://accounts.google.com/v3/signin/rejected?dsh=S-1440991824%3A1797096864123046&flowName=GlifWebSignIn&flowEntry=ServiceLogin";
const BUILT_IN: HostBrowserEngine = { kind: "built-in", fallback: "not-installed" };
const CHROME: HostBrowserEngine = { kind: "chrome", version: "158.0.8127.108" };

async function held(engine: HostBrowserEngine) {
  const h = harness({ engine });
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: SIGN_IN });
  const page = h.pages[0] as FakePage;
  const handle = { session: h.browsers.session, generation: 1 };
  expect(await h.browsers.takeControl("t1", handle)).toEqual({ ok: true });
  return { ...h, browser, page, handle };
}

/** The captain's address step, which Google answers with its refusal page. */
function googleAnswers(page: FakePage, url: string): void {
  page.current = url;
  page.opened.onNavigated(url);
}

describe("Google's refusal of a sign-in in the built-in engine", () => {
  it("marks the captain's view once Google refuses, never on its sign-in page", async () => {
    const { browsers, page } = await held(BUILT_IN);
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
    googleAnswers(page, REJECTED);
    expect(browsers.fact("t1")).toMatchObject({ googleRefused: true, control: "captain" });
  });

  it("goes once the page moves on", async () => {
    const { browsers, page } = await held(BUILT_IN);
    googleAnswers(page, REJECTED);
    googleAnswers(page, SIGN_IN);
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
  });

  it("tells the crewmate's first look after the return why, and that Chrome is the way", async () => {
    const { browsers, browser, page, handle } = await held(BUILT_IN);
    googleAnswers(page, REJECTED);
    expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
    expect(browsers.fact("t1")).toMatchObject({ googleRefused: true });
    const look = (await browser.inspect({})).text;
    expect(look).toContain(
      "This page is Google's refusal of the sign-in: Google refuses browsers built into apps",
    );
    expect(look).toContain("Asking the captain to sign in again in this browser cannot help.");
    expect(look).toContain("installing or updating Google Chrome");
  });

  // Careful review of #2235's fix: the engine says why the last installed
  // browser was declined, not which one it was. With no Chrome there and only
  // Edge under a policy, installing Chrome helps; with Chrome under one, it does not.
  it.each([
    ["sign-in-off", "allowing digest in AuthSchemes is enough"],
    ["guard-bypassed", "ProxySettings or ProxyMode"],
  ] as const)(
    "names the policy and says when an install helps, when the last browser was out as %s",
    async (fallback, policy) => {
      const { browsers, browser, page, handle } = await held({ kind: "built-in", fallback });
      googleAnswers(page, REJECTED);
      await browsers.returnControl("t1", handle);
      const look = (await browser.inspect({})).text;
      expect(look).toContain(policy);
      expect(look).toContain("The last installed browser it tried");
      expect(look).toContain("installing or updating Google Chrome");
      expect(look).toContain("unless the organization's own policy keeps Chrome out");
    },
  );

  it("still says a policy can keep Chrome out when Edge was declined after it for no policy", async () => {
    const { browsers, browser, page, handle } = await held({
      kind: "built-in",
      fallback: "would-not-start",
    });
    googleAnswers(page, REJECTED);
    await browsers.returnControl("t1", handle);
    const look = (await browser.inspect({})).text;
    expect(look).toContain("unless the organization's own policy keeps Chrome out");
    expect(look).not.toContain("The last installed browser it tried");
  });

  it("says nothing in an installed Google Chrome, which Google accepts", async () => {
    const { browsers, browser, page, handle } = await held(CHROME);
    googleAnswers(page, REJECTED);
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
    await browsers.returnControl("t1", handle);
    expect((await browser.inspect({})).text).not.toContain("Google's refusal");
  });

  it("says nothing for another site's page at the same path", async () => {
    const { browsers, page } = await held(BUILT_IN);
    googleAnswers(page, "https://login.example.com/v3/signin/rejected");
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
  });
});
