import { FRAME_BRIDGE_VERSION as V } from "@shared/plugins/bridge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageSettling } from "./pageSettling";

/**
 * INF-21957: a rail panel must never show empty for a moment while it refreshes.
 * A page is taken for current only once it has drawn what it first asked for.
 */
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const ask = (id: number, rest: object) => ({ fm: V, type: "request", id, ...rest });

/** Whether the page has settled, looked at after `ms` more. */
async function settledAfter(settled: () => boolean | undefined, ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  return settled();
}

function watched(heard: () => Promise<boolean> = async () => true) {
  const page = new PageSettling(heard);
  let done: boolean | undefined;
  void page.settled().then((value) => {
    done = value;
  });
  return { page, settled: () => done };
}

it("waits for a store's answer, a second ask made from it, and a followed read's first value", async () => {
  const { page, settled } = watched();
  page.fromPage(ask(1, { verb: "store", op: "get", key: "n" }));
  page.fromPage(ask(2, { verb: "subscribe", sub: 7, read: "tasks.board" }));
  page.toPage({ fm: V, type: "response", id: 2, ok: true });
  expect(await settledAfter(settled, 1_000)).toBeUndefined();
  page.toPage({ fm: V, type: "response", id: 1, ok: true, result: { value: "3" } });
  expect(await settledAfter(settled, 1_000)).toBeUndefined();
  page.fromPage(ask(3, { verb: "store", op: "get", key: "names" }));
  page.toPage({ fm: V, type: "data", sub: 7, value: {} });
  expect(await settledAfter(settled, 1_000)).toBeUndefined();
  page.toPage({ fm: V, type: "response", id: 3, ok: true });
  expect(await settledAfter(settled, 1_000)).toBe(true);
});

it("waits for no value from a read it was refused or stopped following", async () => {
  const { page, settled } = watched();
  page.fromPage(ask(1, { verb: "subscribe", sub: 1, read: "feed.recent" }));
  page.toPage({
    fm: V,
    type: "response",
    id: 1,
    ok: false,
    error: { code: "read_not_declared", message: "not declared" },
  });
  page.fromPage(ask(2, { verb: "subscribe", sub: 2, read: "tasks.board" }));
  page.toPage({ fm: V, type: "response", id: 2, ok: true });
  page.fromPage(ask(3, { verb: "unsubscribe", sub: 2 }));
  page.toPage({ fm: V, type: "response", id: 3, ok: true });
  expect(await settledAfter(settled, 1_000)).toBe(true);
});

it("is believed after ten seconds when a read never answers, and never once it has ended", async () => {
  const silent = watched();
  silent.page.fromPage(ask(1, { verb: "store", op: "get", key: "n" }));
  expect(await settledAfter(silent.settled, 9_900)).toBeUndefined();
  expect(await settledAfter(silent.settled, 200)).toBe(true);
  const ended = watched(async () => false);
  await vi.advanceTimersByTimeAsync(500);
  ended.page.end();
  expect(await settledAfter(ended.settled, 200)).toBe(false);
});
