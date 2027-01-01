import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cardSchema } from "@shared/cards";
import { afterEach, expect, it, vi } from "vitest";
import { home, stopHomeLinks, stops } from "../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { slowLink } from "../../tests/helpers/slowLink";
import { HomeLink } from "../core/devices/homeLink";
import { WAIT_LINES_MAX, WindowWaits } from "./windowWaits";

/**
 * A window's record of its own slow waits, through the real link, connection
 * and watcher thread. Intent: INF-23947's approved plan, part
 * window-slow-wait-record ("a click delayed behind a long card list on a
 * throttled link leaves one line that names the wait and the frame ahead of
 * it"), after a window froze for over a minute and kept nothing to say why.
 */

afterEach(stopHomeLinks);

function lines(path: string): Record<string, unknown>[] {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function recording(path = join(scratchDir("infinitary-window-waits-"), "window-waits.jsonl")) {
  const link = new WindowWaits(path, "0.8.24").follow(true);
  stops.push(link.close);
  return { path, link };
}

const PRIVATE = "Sounded the next mile of the channel and noted the depth at each buoy.";
/** 300 KB of open cards: three seconds at the rate below. */
const LIST = cardSchema.array().parse(
  Array.from({ length: 12 }, (_, n) => ({
    id: `card-soundings-${n}`,
    title: `Soundings ${n}`,
    author: "firstmate",
    priority: 15,
    meta: "First mate",
    body: `<p>${PRIVATE}</p>`.repeat(Math.ceil(25_000 / (PRIVATE.length + 7))),
    actions: [],
    status: "ready",
    createdAt: 1000,
    lifecycleId: `soundings-life-${n}`,
    offerId: `soundings-offer-${n}`,
    seen: true,
  })),
);

it("names a click's long wait and the card list ahead of it in one line, and leaves none for a quick one", async () => {
  const { path, link: waits } = recording();
  const at = await home();
  const between = await slowLink(at.at, 256 * 1024 * 1024);
  stops.push(between.close);
  let lists = 0;
  const link = new HomeLink({
    grant: { ...(await at.join()), at: between.at, also: [] },
    slowAnswers: waits.answers,
    onPush: (channel) => {
      if (channel === "inf:cards") lists += 1;
    },
  });
  stops.push(() => link.close());
  link.start();
  await expect.poll(() => link.state().contact).toBe("in-reach");
  const click = () => link.invoke("inf:cards:close", ["card-soundings-1"]);
  await click();

  const heard = vi.spyOn(waits.answers, "heard");
  between.slowTo(100_000);
  at.events.emit("inf:cards", LIST);
  // The click comes once the list's first part is here, so the list is ahead of its answer.
  await expect.poll(() => heard.mock.calls.length).toBeGreaterThan(0);
  await click();
  expect(lists).toBe(1);

  const size = Buffer.byteLength(JSON.stringify(LIST));
  await expect.poll(() => lines(path).at(-1)?.ended).toBe("answered");
  const [line, ...more] = lines(path) as {
    ms: number;
    bytes: number;
    frame: { bytes: number };
  }[];
  expect(more).toEqual([]);
  expect(line).toMatchObject({
    wait: "answer",
    channel: "inf:cards:close",
    frame: { kind: "push", channel: "inf:cards" },
    version: "0.8.24",
  });
  expect(line?.ms).toBeGreaterThan(2_000);
  // The list's frame adds its number and channel to the cards.
  expect((line?.frame.bytes ?? 0) - size).toBeGreaterThan(0);
  expect((line?.frame.bytes ?? 0) - size).toBeLessThan(100);
  expect(line?.bytes).toBeGreaterThan(200_000);
  expect(line?.bytes).toBeLessThan(size + 1_000);
  const text = readFileSync(path, "utf8");
  for (const kept of [PRIVATE, "Soundings", "card-soundings", between.at])
    expect(text).not.toContain(kept);
}, 20_000);

it("writes that the main process is held while it still is, and keeps only the newest lines", async () => {
  const path = join(scratchDir("infinitary-window-waits-"), "window-waits.jsonl");
  const old = Array.from({ length: WAIT_LINES_MAX }, (_, n) =>
    JSON.stringify({ wait: "page", at: "2026-12-29T19:44:29.100Z", ms: 3_000 + n }),
  );
  writeFileSync(path, `${old.join("\n")}\n`);
  const { link } = recording(path);
  // Answered as the hold ends, before the next beat: the hold's own time, not the home's.
  const request = link.answers.asked("inf:cards:close", 1);
  // The watcher has the record read once it runs; the hold below lets nothing else run here.
  const from = performance.now();
  while (lines(path).at(-1)?.wait !== "main" && performance.now() - from < 15_000);
  request?.ended("answered");
  const during = lines(path).at(-1);
  expect(during).toMatchObject({ wait: "main" });
  expect(during).not.toHaveProperty("ended");

  await expect.poll(() => lines(path).at(-1)?.ended).toBe("answered");
  const kept = lines(path);
  expect(kept).toHaveLength(WAIT_LINES_MAX);
  expect(kept.filter((line) => line.wait === "answer")).toEqual([]);
  expect(kept[0]).toMatchObject({ ms: 3_001 });
  expect(kept.filter((line) => line.wait === "main")).toHaveLength(1);
  expect(kept.at(-1)?.ms).toBeGreaterThan(2_000);
}, 30_000);

it("leaves the window as it is when its thread cannot start", () => {
  // A value no thread can be handed makes the start itself throw, as a refused thread does.
  const unsent = (() => {}) as unknown as string;
  const path = join(scratchDir("infinitary-window-waits-"), "window-waits.jsonl");
  const link = new WindowWaits(path, unsent).follow(true);
  stops.push(link.close);
  link.showing(false);
  link.showing(true);
  expect(link.answers.asked("inf:cards:close", 1)).toBeDefined();
});

it("takes no hold from the time its first mate was not shown", async () => {
  const { path, link } = recording();
  const request = link.answers.asked("inf:cards:close", 1);
  link.showing(false);
  await new Promise((resolve) => setTimeout(resolve, 2_200));
  request?.ended("answered");
  await expect.poll(() => lines(path)).toMatchObject([{ wait: "answer" }]);
});
