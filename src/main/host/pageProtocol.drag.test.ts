import type { HostPageEvents } from "@core/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskGrants, type ProtocolPage, protocolCommands, protocolState } from "./pageProtocol";

/**
 * A drag on a page the browser holds between frames. Intent: on a busy
 * hosted Linux machine a drag took 13 seconds, one for each of its twelve
 * moves. Chromium slows a page that is never shown to a frame a second, and
 * once such a page falls a frame behind, its script stands still from each
 * frame until just before the next, and no input is answered meanwhile. The
 * rule: whatever moment of a frame a drag begins at, its press is answered
 * before any move is sent, or Chromium loses a native drag's start; the item
 * is moved at least twice; a frame is drawn at the destination before the
 * release; and all of it takes at most the three frames the journey allows
 * (`tests/e2e/task-browser-actions.spec.ts`).
 *
 * The page is a stand-in with that timing, measured on Electron 43.10.1 with
 * little processor time: it takes what came only in the last moments before
 * a frame, and moves that waited together arrive as one, the last.
 */

const FRAME_MS = 1_000;
/** How long before each frame the page's script runs. */
const FREE_MS = 10;

const SOURCE = 1;
const LEFT: Record<number, number> = { [SOURCE]: 20, 2: 220 };
const DESTINATION = 270;

/** `early` marks an input sent while a press had no answer yet. */
type Heard = { type: string; x: number; frame: number; early: boolean };

/** A drag begun `offset` ms after a frame: what the page heard, and at which of its frames. */
async function drag(offset: number): Promise<Heard[]> {
  const began = Date.now() - offset;
  const now = () => Date.now() - began;
  const frame = () => Math.floor(now() / FRAME_MS);
  const until = (at: number) => new Promise<void>((resolve) => setTimeout(resolve, at - now()));
  /** The moment the page's script next runs: now when it is free, else just before the next frame. */
  const free = () => Math.max(now(), (frame() + 1) * FRAME_MS - FREE_MS);
  const heard: Heard[] = [];
  let waiting: (Omit<Heard, "frame"> & { taken: () => void })[] = [];
  const take = () => {
    const came = waiting;
    waiting = [];
    for (const [index, { type, x, early, taken }] of came.entries()) {
      const joined = type === "mouseMoved" && came[index + 1]?.type === "mouseMoved";
      if (!joined) heard.push({ type, x, early, frame: frame() });
      taken();
    }
  };
  const shared: ProtocolPage = {
    sendTo: async <T>(method: string, params: Record<string, unknown> = {}) => {
      const answer = async (): Promise<unknown> => {
        if (method === "Input.dispatchMouseEvent") {
          await new Promise<void>((taken) => {
            const early = waiting.some(({ type }) => type === "mousePressed");
            waiting.push({ type: String(params.type), x: Number(params.x), early, taken });
            setTimeout(take, free() - now());
          });
          return {};
        }
        if (method === "Runtime.evaluate") {
          // The script asks for two frames, counted from when it runs.
          await until(free());
          await until((frame() + 2) * FRAME_MS);
          return {};
        }
        const x = LEFT[Number(params.backendNodeId)] ?? 0;
        return { quads: [[x, 100, x + 100, 100, x + 100, 140, x, 140]] };
      };
      return (await answer()) as T;
    },
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(),
    alive: () => true,
    url: () => "https://shop.example/",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
  };
  const state = protocolState(shared, { width: 800, height: 600 });
  const ref = (node: number) => state.frames.targetOf(node, undefined);
  let done: boolean | undefined;
  void protocolCommands(shared, state)
    .drag(ref(SOURCE), ref(2))
    .then((answer) => {
      done = answer;
    });
  await vi.advanceTimersByTimeAsync(30 * FRAME_MS);
  expect(done).toBe(true);
  // What comes before the press only aims it.
  return heard.slice(heard.findIndex(({ type }) => type === "mousePressed"));
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a drag on a page held between frames a second apart", () => {
  it("lands within three frames, whatever millisecond of a frame it begins at", async () => {
    for (let offset = 0; offset < FRAME_MS; offset += 1) {
      const heard = await drag(offset);
      const moves = heard.slice(1, -1);
      const case_ = `begun ${offset} ms after a frame: ${JSON.stringify(heard)}`;
      expect(heard[0]?.type, case_).toBe("mousePressed");
      expect(heard.at(-1), case_).toMatchObject({ type: "mouseReleased", x: DESTINATION });
      expect(new Set(moves.map(({ type }) => type)), case_).toEqual(new Set(["mouseMoved"]));
      expect(
        heard.filter(({ early }) => early),
        case_,
      ).toEqual([]);
      expect(moves.length, case_).toBeGreaterThanOrEqual(2);
      expect(moves.at(-1)?.x, case_).toBe(DESTINATION);
      const [pressed, placed, released] = [heard[0], moves.at(-1), heard.at(-1)].map(
        (input) => input?.frame ?? Number.NaN,
      ) as [number, number, number];
      expect(released, case_).toBeGreaterThan(placed);
      expect(released - pressed, case_).toBeLessThanOrEqual(3);
    }
  });
});
