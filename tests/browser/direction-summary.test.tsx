import type { KnowledgeDirectionRef } from "@shared/knowledge";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { PeekSummary } from "../../src/renderer/src/plugins/point/PeekSummary";
import { taskPeek } from "../../src/renderer/src/plugins/point/taskPeek";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { APP_WINDOW, openSize } from "./window";

/**
 * What resting on a direction's id shows (the captain: "hover would show the
 * full content as a 'tooltip' kind of UI ... this way we never need to render
 * the full content as text"; docs/knowledge.md, "Directions a card names"):
 * the direction's facts and its whole words beside the card, cut only past
 * the room the window leaves, and said whole to assistive technology.
 */

const SHORT =
  "Merge a change of mine by itself when its checks pass.\nAsk me first about a release.";
const LONG = Array.from(
  { length: 90 },
  (_, n) => `${n + 1}. A change that reaches other people asks me before it goes out.`,
).join("\n");

const direction = (patch: Partial<KnowledgeDirectionRef> = {}): KnowledgeDirectionRef => ({
  asked: { id: "d:d-k0ymxe" },
  id: "d-k0ymxe",
  scope: "everywhere",
  scopeName: "Everywhere",
  authority: "instruction",
  revision: 2,
  text: SHORT,
  revised: false,
  retired: false,
  ...patch,
});

const drawn = (hook: string) => document.querySelector<HTMLElement>(`[data-direction-${hook}]`);

test("a direction's summary shows its facts and whole words beside the card, cut only past the window's room", async () => {
  const api = Object.freeze(fakeBridge(await freshHome()).api);
  Object.defineProperty(window, "infinitary", { value: api, configurable: false });
  Object.defineProperty(window, "firstmate", { value: api, configurable: false });
  await openSize();
  // The window hears its new size at its next frame, and a resize lets a summary go.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const frame = document.createElement("iframe");
  const host = document.createElement("div");
  document.body.replaceChildren(frame, host);
  const root = createRoot(host);
  flushSync(() => root.render(<PeekSummary />));
  const card = { left: 200, top: 100, right: 700, bottom: 600 };
  const key = { left: 260, top: 300, right: 330, bottom: 318 };
  const rest = (named: KnowledgeDirectionRef) =>
    flushSync(() => taskPeek.set({ taskId: null, direction: named, frame, key, card }));

  // Section: a direction that fits is whole, beside the card, and out of the pointer's way.
  rest(direction());
  await expect.poll(() => drawn("words")?.textContent).toBe(SHORT);
  expect(drawn("facts")?.textContent).toBe("Everywhere\u2003Instruction\u2003Revision 2");
  expect(drawn("rest")).toBeNull();
  const box = drawn("id")?.getBoundingClientRect();
  expect(box?.left).toBeGreaterThanOrEqual(card.right);
  expect(getComputedStyle(drawn("summary") as HTMLElement).pointerEvents).toBe("none");
  expect(drawn("spoken")?.textContent).toContain(SHORT);

  // Section: one longer than the window is cut at a line, says where the rest is, and is still said whole.
  rest(direction({ text: LONG, scope: "repo-harbor", scopeName: "harbor", authority: "advice" }));
  await expect.poll(() => drawn("rest")?.textContent).toBe("The rest is in Knowledge");
  expect(drawn("facts")?.textContent).toBe("harbor\u2003Advice\u2003Revision 2");
  const words = drawn("words") as HTMLElement;
  expect(words.scrollHeight).toBeGreaterThan(words.clientHeight);
  const cut = drawn("id")?.getBoundingClientRect();
  expect(cut?.top).toBeGreaterThanOrEqual(0);
  expect(cut?.bottom).toBeLessThanOrEqual(APP_WINDOW.height);
  expect(drawn("spoken")?.textContent).toContain(LONG);

  // Section: an earlier revision of a retired direction says both.
  rest(direction({ revised: true, retired: true }));
  await expect
    .poll(() => drawn("facts")?.textContent)
    .toBe("Everywhere\u2003Instruction\u2003Revision 2\u2003Retired\u2003Revised since this card");
  expect(drawn("rest")).toBeNull();

  flushSync(() => taskPeek.set(null));
  await expect.poll(() => drawn("summary")).toBeNull();
  expect(drawn("spoken")?.textContent).toBe("");
  root.unmount();
});
