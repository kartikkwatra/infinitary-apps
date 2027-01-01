import type { TaskBoard } from "@shared/tasks";
import { afterEach, expect, test, vi } from "vitest";
import { presentBoard } from "../../src/shared/taskWaiting";
import { mountBoard, unmountBoard } from "./boardCard";
import { seededHome } from "./freshHome";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// `mountBoard` lays the page out from the same file.
vi.mock("../../src/panels/now/board.css", () => ({ default: "" }));

/**
 * A board tile's wait stands apart from the words before it by the space that
 * sets facts apart (INF-17677, candidate 3), the same on every tile (INF-10130:
 * a tile the captain asked for lost its space beside a crew filing's tile that
 * kept it).
 *
 * Layer: the Tasks panel's board card in one page with its own stylesheet,
 * drawing the board a real core read from a seeded home, as the window
 * presents it to the panel.
 */

const TITLES = {
  origin: "Tidy the search results page",
  asked: "Chart the harbour",
  filed: "Retry the export when the disk is full",
};

afterEach(unmountBoard);

/** The space drawn before a tile's wait, in widths of its letter size. */
function gapBefore(host: HTMLElement, key: string): number {
  const status = host.querySelector(
    `[data-board-tile][data-board-key="${key}"] [data-board-status]`,
  );
  const names = status?.querySelector(".fm-board-wait-names");
  if (!status || !names) throw new Error(`${key} drew no wait`);
  const glyphs: { inNames: boolean; box: DOMRect }[] = [];
  const walker = document.createTreeWalker(status, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let at = 0; at < (node.textContent ?? "").length; at++) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      if (range.toString().trim() === "") continue;
      glyphs.push({ inNames: names.contains(node), box: range.getBoundingClientRect() });
    }
  }
  const first = glyphs.findIndex((glyph) => glyph.inNames);
  const previous = glyphs[first - 1];
  const next = glyphs[first];
  if (!previous || !next)
    throw new Error(`${key}'s wait has no words before it: ${status.textContent}`);
  return (next.box.left - previous.box.right) / Number.parseFloat(getComputedStyle(names).fontSize);
}

test("a board tile's wait stands one wide space from the words before it", async () => {
  const home = await seededHome(TITLES);
  const board = presentBoard(home["inf:tasks:board"] as TaskBoard, []);
  const keyOf = (title: string) => {
    const key = board.tasks.find((task) => task.title === title)?.key;
    if (!key) throw new Error(`The seeded board lists no "${title}"`);
    return key;
  };
  const host = mountBoard(board);
  for (const title of [TITLES.asked, TITLES.filed]) {
    const key = keyOf(title);
    await expect
      .poll(() =>
        host.querySelector(`[data-board-tile][data-board-key="${key}"] [data-board-wait]`),
      )
      .not.toBeNull();
    const gap = gapBefore(host, key);
    expect(gap, `${title}: the space before its wait`).toBeGreaterThan(0.9);
    expect(gap, `${title}: the space before its wait`).toBeLessThan(1.3);
  }
});
