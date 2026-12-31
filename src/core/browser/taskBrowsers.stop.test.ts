import { describe, expect, it } from "vitest";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostLoadOutcome } from "../host";

/**
 * A crewmate's stop ends what it asked before it (docs/task-browser.md, "What
 * a crewmate has"). Outside request #2029: an open whose page never loads
 * held its stop until the open's own limit.
 *
 * The rule, for every order of up to three commands before the stop: once
 * the stop is answered, none of them has or later opens a browser, and each is
 * answered. An action or a picture that began finishes first.
 */

const SITE = "https://members.example/";

/** What a step answered, or nothing while it waits with everything ready to run already run. */
async function settled<T>(step: Promise<T>): Promise<T | undefined> {
  let answer: T | undefined;
  void step.then((value) => {
    answer = value;
  });
  for (let turn = 0; turn < 30; turn += 1) await flush();
  return answer;
}

/** A step's answer, naming the case when none comes: a picture's file is written for real, so it takes a while. */
async function answered<T>(step: Promise<T>, name = "the step"): Promise<T> {
  let late: NodeJS.Timeout | undefined;
  const bound = new Promise<never>((_, reject) => {
    late = setTimeout(() => reject(new Error(`no answer: ${name}`)), 2_000);
  });
  return Promise.race([step, bound]).finally(() => clearTimeout(late));
}

/** A task's browser whose page loads, or whose next opens wait, as the test says. */
function task() {
  let hold: Promise<void> | undefined;
  let letOpen = (): void => undefined;
  const h = harness({ holdOpen: async () => hold });
  const crew = h.browsers.forTask("t1");
  return {
    ...h,
    crew,
    page: () => h.pages.at(-1) as FakePage,
    /** The next open's browser takes until `letOpen` to start. */
    holdStart: () => {
      hold = new Promise((resolve) => {
        letOpen = resolve;
      });
    },
    letOpen: () => letOpen(),
  };
}

/** The page never finishes its next load until it closes, as a page waiting on a site does. */
function stall(page: FakePage): void {
  let end = (_: HostLoadOutcome): void => undefined;
  page.pendingLoad = new Promise((resolve) => {
    end = resolve;
  });
  const close = page.close;
  page.close = () => {
    close();
    // Chrome's page answers a load its close ended as one that finished.
    end({ ok: true });
  };
}

const COMMANDS = ["open", "snapshot", "tabs", "click", "screenshot"] as const;
type Command = (typeof COMMANDS)[number];
const ORDERS: Command[][] = [1, 2, 3].flatMap((length) =>
  Array.from({ length: COMMANDS.length ** length }, (_, index) =>
    Array.from(
      { length },
      (_, at) => COMMANDS[Math.floor(index / COMMANDS.length ** at) % COMMANDS.length] as Command,
    ),
  ),
);

describe("a crewmate's stop", () => {
  it("bounded check: ends every command asked before it, whatever their order", async () => {
    for (const browserOpen of [true, false]) {
      for (const order of ORDERS) {
        const name = `${browserOpen ? "open" : "starting"}: ${order.join(", ")}`;
        const t = task();
        if (browserOpen) {
          await t.crew.navigate({ url: SITE });
          stall(t.page());
        } else {
          t.holdStart();
        }
        const run: Record<Command, () => Promise<{ text: string }>> = {
          open: () => t.crew.navigate({ url: `${SITE}slow` }),
          snapshot: () => t.crew.inspect({}),
          tabs: () => t.crew.pages(),
          click: () => t.crew.act({ action: "scroll", direction: "down" }),
          screenshot: () => t.crew.capture({}),
        };
        const asked = order.map((command) => run[command]());
        await flush();
        const stop = await answered(t.crew.close(), name);
        expect(stop.text, name).toMatch(/^Stopped|^No browser is open/);
        expect(t.browsers.isOpen("t1"), name).toBe(false);
        t.letOpen();
        for (const answer of asked) await answered(answer, name);
        expect(t.browsers.isOpen("t1"), name).toBe(false);
        expect(
          t.pages.every((page) => page.closed),
          name,
        ).toBe(true);
        // The next open is a fresh browser, which no earlier command touches.
        const next = await answered(t.crew.navigate({ url: SITE }), name);
        expect(next.text, name).toContain(`Opened ${SITE}.`);
        t.browsers.closeAll();
      }
    }
  });

  it("says in the open's own answer that the stop ended it", async () => {
    const t = task();
    await t.crew.navigate({ url: SITE });
    stall(t.page());
    const open = t.crew.navigate({ url: `${SITE}slow` });
    const waiting = t.crew.inspect({});
    await flush();
    await t.crew.close();
    expect(await open).toMatchObject({
      refused: "refused",
      text: "Your stop ended this command: this task's browser stopped before it finished.",
    });
    expect(await waiting).toMatchObject({
      refused: "refused",
      text: "Your stop came first, so this command was not run.",
    });
  });

  it("answers a read whose page never answers, though the page is gone", async () => {
    const t = task();
    await t.crew.navigate({ url: SITE });
    t.page().nodes = () => new Promise(() => undefined);
    const read = t.crew.inspect({});
    await flush();
    expect((await answered(t.crew.close())).text).toContain("Stopped this task's browser");
    expect((await answered(read)).text).toContain("Your stop ended this command");
  });

  it("lets a click that began finish first", async () => {
    const t = task();
    await t.crew.navigate({ url: SITE });
    const ref = (await t.crew.inspect({})).text.match(/"Send" \[(g\d+:e\d+)\]/)?.[1];
    let found = (): void => undefined;
    t.page().pendingBox = new Promise((resolve) => {
      found = resolve;
    });
    const click = t.crew.act({ action: "click", ref: ref as string });
    await flush();
    const stop = t.crew.close();
    expect(await settled(stop)).toBeUndefined();
    found();
    expect((await click).text).toContain('Clicked button "Send"');
    expect((await stop).text).toContain("Stopped this task's browser");
  });

  it("never ends an open in a browser the captain took", async () => {
    const t = task();
    await t.crew.navigate({ url: SITE });
    stall(t.page());
    void t.crew.navigate({ url: `${SITE}slow` });
    await flush();
    void t.browsers.takeControl("t1");
    expect((await settled(t.crew.close()))?.held ?? "still waiting").toMatch(
      /captain|still waiting/,
    );
    expect(t.browsers.isOpen("t1")).toBe(true);
    t.browsers.closeAll();
  });
});
