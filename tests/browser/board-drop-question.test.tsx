import type { TaskBoard, TaskDetail } from "@shared/tasks";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { presentBoard } from "../../src/shared/taskWaiting";
import { mountBoard, unmountBoard } from "./boardCard";
import { shown } from "./devicesTab";
import { seededHome } from "./freshHome";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// `mountBoard` lays the page out from the same file.
vi.mock("../../src/panels/now/board.css", () => ({ default: "" }));

/**
 * The ask: the question before a task is dropped names a few and opens the rest
 * (docs/named-lists.md). It is still a question then, so Cancel and Drop task stay
 * in view, at the height the Tasks card has in an ordinary window.
 */

const DROPPED = "Rebuild the checkout";
const WAITING = [
  "Fix the footer on narrow screens",
  "Add the pricing page",
  "Keep the cart after a sign-in",
  "Show the total with tax",
  "Send the receipt by email",
  "Let a shopper change the size",
  "Load the catalog in pages",
  "Write the return policy",
  "Check addresses before payment",
];

afterEach(unmountBoard);

/** Whether a press at the element's middle reaches it: neither scrolled away nor covered. */
function inView(selector: string): boolean {
  const element = document.querySelector(selector);
  if (!element) return false;
  const { left, top, width, height } = element.getBoundingClientRect();
  const at = document.elementFromPoint(left + width / 2, top + height / 2);
  return at !== null && element.contains(at);
}

test("opening the tasks a drop leaves waiting keeps Cancel and Drop task in view", async () => {
  const home = await seededHome({ dropped: DROPPED, waiting: WAITING });
  const board = presentBoard(home["inf:tasks:board"] as TaskBoard, []);
  const detailOf = home["inf:tasks:detail"] as (id: string) => TaskDetail;
  mountBoard(board, { height: 560, detailOf });
  await userEvent.click(await shown('[data-board-more="dropped"] button'));
  await userEvent.click(await shown('[data-menu-item="drop"]'));
  await userEvent.click(await shown("[data-board-confirm] [data-names-more]"));
  await expect
    .poll(() => document.querySelectorAll("[data-board-confirm] [data-name-rows] li").length)
    .toBe(WAITING.length);
  await expect.poll(() => inView('[data-board-confirm-act="cancel"] button')).toBe(true);
  expect(inView('[data-board-confirm-act="go"] button')).toBe(true);
  expect(inView("[data-board-confirm] [data-name-rows] li")).toBe(true);
});
