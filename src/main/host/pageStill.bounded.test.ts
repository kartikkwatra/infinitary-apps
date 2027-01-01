import { PageFeed } from "@core/browser/pagePictures";
import type { HostPageEvents } from "@core/host";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AskGrants,
  type ProtocolPage,
  protocolCommands,
  protocolMessage,
  protocolState,
  screencast,
} from "./pageProtocol";
import { besideStill, inputsBesideStill } from "./pageStill";

/**
 * One rule of docs/task-browser.md, "Pictures for a small view" (outside
 * request #1382's approved plan, part 1: "one sharp still once the page
 * rests"), over every case up to a bound, on the real feed and the real still
 * with a stand-in for the browser. INF-20325: a phone got one still twice,
 * both when the still was taken before the stream showed a page that loaded
 * slowly and when the stream caught the still's own drawing as the page's.
 *
 * INF-23653: a page that navigated as Chrome took its still got no sharp
 * picture until it closed.
 */

const SIZE = { width: 1280, height: 800 };
/** The two frames a still waits for once it was taken. */
const FRAMES_MS = 30;
/** The shortest time between two pictures the phone asks for. */
const EVERY_MS = 100;
/** Between the browser having a frame and its picture being sent, stream stopped or not. */
const ENCODE_MS = 10;

type Timing = {
  /** Between a change of the page and its drawing. */
  drawMs: number;
  /** How long a screenshot takes. */
  shotMs: number;
  /** Between the stream's start and the first drawing it catches. */
  streamMs: number;
  /** Between a drawing the stream catches and the browser having the frame. */
  frameMs: number;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * How a screenshot ends that the browser was taking as the page's document was
 * replaced: Chrome 159 did all three, refusing some up to a millisecond before
 * the page heard of the new document and most after. It also answered a few
 * after all, which no case here does.
 */
const LOST_ENDS = ["never answered", "refused before", "refused after"] as const;

type Browser = {
  lostEnd?: (typeof LOST_ENDS)[number];
  /** Never answers the first screenshot, though the page stays. */
  losing?: boolean;
  /** Refuses every screenshot. */
  refusing?: boolean;
};

const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A page watched by a phone, in a browser that answers as the ones recorded
 * for INF-20325 did: a screenshot draws whatever the page holds by then at its
 * own scale, a stream running meanwhile catches that drawing, and each frame
 * is sized as the page is once the browser has it, not as it was drawn. As
 * Chrome 159 did for INF-23653, it leaves a screenshot it was taking as the
 * page's document was replaced unanswered, or refuses it (`LOST_ENDS`), and
 * keeps the still's scale until the page is laid out again.
 */
function watchedPage(
  { drawMs, shotMs, streamMs, frameMs }: Timing,
  { lostEnd = "never answered", losing = false, refusing = false }: Browser = {},
) {
  let holds = "first";
  let drawn = "first";
  let stream = 0;
  let running = false;
  let shots = 0;
  let document = 0;
  let lost = 0;
  let asked = 0;
  let refuse = (): void => undefined;
  let leftAtScale = false;
  const pressed: number[] = [];
  const loseShots = (): void => {
    document += 1;
    lost += shots;
    leftAtScale ||= shots > 0;
    shots = 0;
    if (lostEnd === "refused before") refuse();
    if (lostEnd === "refused after") setTimeout(refuse, 2);
  };
  const caught = async (): Promise<void> => {
    const atScale = shots > 0 || leftAtScale;
    const [data, by] = [atScale ? `${drawn} at the still's scale` : drawn, stream];
    if (!running) return;
    await after(frameMs);
    if (!running || by !== stream) return;
    const scale = shots > 0 || leftAtScale ? 2 : 1;
    await after(ENCODE_MS);
    protocolMessage(shared, state, "Page.screencastFrame", {
      data,
      sessionId: stream,
      metadata: { deviceWidth: SIZE.width * scale, deviceHeight: SIZE.height * scale },
    });
  };
  const answer = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (method === "Page.startScreencast") {
      running = true;
      const started = stream;
      void after(streamMs).then(() => {
        if (started === stream) void caught();
      });
    }
    if (method === "Page.stopScreencast") {
      running = false;
      stream += 1;
    }
    if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0 } };
    if (method === "Emulation.setDeviceMetricsOverride") leftAtScale = false;
    if (method === "Input.dispatchMouseEvent") pressed.push(Date.now());
    if (method === "Page.captureScreenshot") {
      const of = document;
      const refused = new Promise<never>((_resolve, reject) => {
        refuse = () => reject(new Error("Unable to capture screenshot"));
      });
      const half = async (): Promise<void> => {
        await Promise.race([after(shotMs / 2), refused]);
        if (of !== document) await refused;
      };
      asked += 1;
      if (refusing) refuse();
      shots += refusing ? 0 : 1;
      if (losing && lost === 0) loseShots();
      await half();
      drawn = holds;
      void caught();
      const data = `sharp ${drawn}`;
      await half();
      shots -= 1;
      void after(FRAMES_MS / 2).then(caught);
      return { data };
    }
    if (String(params.expression).includes("requestAnimationFrame")) await after(FRAMES_MS);
    return {};
  };
  const shared: ProtocolPage = {
    sendTo: async <T>(method: string, params: Record<string, unknown> = {}) =>
      (await answer(method, params)) as T,
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(async () => undefined),
    alive: () => true,
    url: () => "https://shop.example/",
    clipboard: {
      readText: () => "",
      keep: () => undefined,
      clear: () => undefined,
      empty: () => true,
    },
  };
  const state = protocolState(shared, SIZE);
  const send = <T>(method: string, params?: Record<string, unknown>) =>
    shared.sendTo<T>(method, params);
  const got: string[] = [];
  const at: number[] = [];
  const input = inputsBesideStill(shared.sendTo, state);
  const feed = new PageFeed(
    {
      watch: (onFrame) => {
        state.watcher = onFrame;
        screencast(send, state);
        return () => {
          state.watcher = undefined;
        };
      },
      still: protocolCommands(shared, state).still,
      field: async () => null,
    },
    () => ({ plain: false, paced: { everyMs: EVERY_MS, still: true } }),
    (picture) => {
      got.push(picture.still ?? picture.data);
      at.push(Date.now());
    },
    (ms, fn) => {
      const handle = setTimeout(fn, ms);
      return () => clearTimeout(handle);
    },
  );
  return {
    got,
    at,
    pressed,
    lost: () => lost,
    asked: () => asked,
    end: () => feed.end(),
    press: () => input("Input.dispatchMouseEvent", { type: "mousePressed" }),
    /** A crewmate's picture, which puts back the layout it found. */
    picture: (ms: number) =>
      besideStill(state, async () => {
        const atScale = shots > 0 || leftAtScale;
        await after(ms);
        leftAtScale = atScale;
      }),
    /** Replaces the document, with the events and the stream Chrome's page gives (`./chrome/chromePage.ts`). */
    navigate: (to: string) => {
      loseShots();
      holds = to;
      setTimeout(
        () => {
          protocolMessage(shared, state, "Page.frameNavigated", { frame: { id: "page" } });
          screencast(send, state);
        },
        lostEnd === "refused before" ? 1 : 0,
      );
      setTimeout(() => {
        drawn = to;
        void caught();
      }, drawMs);
    },
    change: (to: string) => {
      holds = to;
      setTimeout(() => {
        if (holds !== to || drawn === to) return;
        drawn = to;
        void caught();
      }, drawMs);
    },
  };
}

// The rule: a page gets its sharp still once, after its own ordinary picture,
// whenever it changed around the still of the page before it.
it("sends each page's still once and after that page's picture, for every moment a page changes twice", async () => {
  let cases = 0;
  for (const drawMs of [16, 120, 300])
    for (const shotMs of [40, 160])
      for (const streamMs of [4, 100, 600])
        for (let first = 0; first <= 600; first += 20)
          for (const gap of [40, 200, 360, 520, 5_000])
            for (const frameMs of [4, 60]) {
              cases += 1;
              const timing = { drawMs, shotMs, streamMs, frameMs };
              const page = watchedPage(timing);
              await vi.advanceTimersByTimeAsync(streamMs + first);
              page.change("second");
              await vi.advanceTimersByTimeAsync(gap);
              page.change("third");
              await vi.advanceTimersByTimeAsync(5_000);
              page.end();
              const said = JSON.stringify({ ...timing, first, gap, got: page.got });
              expect(page.got.slice(-2), said).toEqual(["third", "sharp third"]);
              expect(new Set(page.got).size, said).toBe(page.got.length);
              for (const [at, picture] of page.got.entries()) {
                expect(picture, said).not.toContain("still's scale");
                if (picture.startsWith("sharp "))
                  expect(`sharp ${page.got[at - 1]}`, said).toBe(picture);
              }
            }
  expect(cases).toBe(3 * 2 * 3 * 31 * 5 * 2);
}, 60_000);

// The rule: a page that navigates at any moment of its still, to one that
// looks new or the same, gets its next sharp still, and neither its live
// pictures nor an input waits for the lost one.
it("sends the next sharp still, live picture and press at once, for every moment a page navigates", async () => {
  const lost = { "never answered": 0, "refused before": 0, "refused after": 0 };
  for (const drawMs of [16, 300])
    for (const shotMs of [40, 160])
      for (const streamMs of [4, 600])
        for (let moment = 0; moment <= 600; moment += 10)
          for (const to of ["second", "first"])
            for (const lostEnd of LOST_ENDS) {
              const timing = { drawMs, shotMs, streamMs, frameMs: 4 };
              const page = watchedPage(timing, { lostEnd });
              await vi.advanceTimersByTimeAsync(streamMs + moment);
              const navigated = Date.now();
              page.navigate(to);
              await vi.advanceTimersByTimeAsync(1);
              void page.press();
              await vi.advanceTimersByTimeAsync(5_000);
              page.end();
              lost[lostEnd] += page.lost();
              const said = JSON.stringify({ ...timing, moment, to, lostEnd, got: page.got });
              expect(page.got.at(-1), said).toBe(`sharp ${to}`);
              for (const picture of page.got) expect(picture, said).not.toContain("still's scale");
              expect((page.pressed[0] ?? Number.NaN) - navigated, said).toBe(1);
              if (to === "first") continue;
              // One more still may begin before the new page draws, and holds its picture as any still does.
              const live = (page.at[page.got.indexOf(to)] ?? Number.NaN) - navigated;
              expect(live, said).toBeLessThanOrEqual(
                drawMs + shotMs + FRAMES_MS + streamMs + timing.frameMs + ENCODE_MS + EVERY_MS,
              );
            }
  for (const lostEnd of LOST_ENDS) expect(lost[lostEnd], lostEnd).toBeGreaterThan(0);
}, 60_000);

// INF-23653's goal: a still ends "or is given up within a named time".
it("lets a press go after five seconds and takes another still after a minute, when no answer comes and no page does", async () => {
  const page = watchedPage({ drawMs: 16, shotMs: 40, streamMs: 4, frameMs: 4 }, { losing: true });
  await vi.advanceTimersByTimeAsync(5_500);
  expect(page.lost()).toBe(1);
  const began = Date.now();
  void page.press();
  await vi.advanceTimersByTimeAsync(0);
  expect(page.pressed).toEqual([began]);
  expect(page.got).not.toContain("sharp first");
  await vi.advanceTimersByTimeAsync(60_000);
  page.end();
  expect(page.got.at(-1)).toBe("sharp first");
});

// docs/task-browser.md: a still "Chrome refuses on a page that stayed is not
// asked for again until the page's picture changes".
it("asks once for each picture's still when the browser refuses every one", async () => {
  const page = watchedPage({ drawMs: 16, shotMs: 40, streamMs: 4, frameMs: 4 }, { refusing: true });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(page.asked()).toBe(1);
  page.change("second");
  await vi.advanceTimersByTimeAsync(30_000);
  page.end();
  expect(page.asked()).toBe(2);
  expect(page.got).toEqual(["first", "second"]);
});

// INF-23653: what runs beside a still that never ends puts the page back at the still's scale after it.
it("shows a page at its own size after a crewmate's picture outlives a still the browser never answers", async () => {
  const page = watchedPage({ drawMs: 16, shotMs: 40, streamMs: 4, frameMs: 4 }, { losing: true });
  await vi.advanceTimersByTimeAsync(500);
  void page.picture(2_000);
  await vi.advanceTimersByTimeAsync(2_000);
  page.navigate("second");
  await vi.advanceTimersByTimeAsync(5_000);
  page.end();
  expect(page.got).toEqual(["first", "second", "sharp second"]);
});
