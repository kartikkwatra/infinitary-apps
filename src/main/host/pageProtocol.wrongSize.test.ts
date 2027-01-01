import type { HostPageEvents } from "@core/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskGrants, type ProtocolPage, protocolMessage, protocolState } from "./pageProtocol";

/**
 * A watched page's picture ends at the page's own size. Intent: the bug behind
 * outside request #1382's phone browser check, where a page laid out for the
 * phone went on being shown at its old size. The order of the pictures is one
 * real Chrome sent on hosted Linux for a page resized while it loaded: the new
 * size, then 4 ms later the old one, and nothing more.
 */
const OLD = { width: 1280, height: 800 };
const ROOM = { width: 320, height: 372 };

type Size = typeof OLD;

/** A page just resized to `ROOM`, whose stream sends one picture of `drawnAt` each time it starts. */
function resizedPage(drawnAt: Size) {
  const watched: Size[] = [];
  let starts = 0;
  const frame = (size: Size): void => {
    protocolMessage(page, state, "Page.screencastFrame", {
      data: "/9j/4AAQSkZJRgABAQ",
      sessionId: 1,
      metadata: { deviceWidth: size.width, deviceHeight: size.height },
    });
  };
  const page: ProtocolPage = {
    sendTo: async <T>(method: string) => {
      if (method === "Page.startScreencast") {
        starts += 1;
        frame(drawnAt);
      }
      return {} as T;
    },
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(),
    alive: () => true,
    url: () => "https://shop.example/",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
  };
  const state = protocolState(page, ROOM);
  state.watcher = ({ width, height }) => watched.push({ width, height });
  return { frame, watched, starts: () => starts };
}

describe("a page's picture stream after a resize", () => {
  afterEach(() => vi.useRealTimers());

  it("ends at the page's size when a picture of the old size comes last", async () => {
    vi.useFakeTimers();
    const page = resizedPage(ROOM);
    page.frame(ROOM);
    page.frame(OLD);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.watched.at(-1)).toEqual(ROOM);
    // Once it is right, a page at rest is asked nothing more.
    expect(page.starts()).toBe(1);
  });

  it("stops asking a page that cannot draw, as one stopped on a dialog", async () => {
    vi.useFakeTimers();
    const page = resizedPage(OLD);
    page.frame(OLD);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.starts()).toBe(8);
  });
});
