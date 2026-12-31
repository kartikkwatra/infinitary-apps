import type { ConversationRound } from "@shared/conversation";
import type { TaskBoard } from "@shared/tasks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Intent: the design skill's core rule "Task keys" (TaskKey.prompt.md): a
 * task key is a link "wherever a person reads it", the conversation's words
 * included. Failure: a recorded key in those words stays text, a word shaped
 * like a key that names no task links, the summary covers the conversation, or
 * a click opens no record or leaves the keyboard in the conversation's column.
 */

test("a recorded task's key in the conversation links, rests open its summary and a click opens its record", async () => {
  const home = subscribed(await seededHome());
  const [task] = (home["inf:tasks:board"] as TaskBoard).tasks;
  if (!task) throw new Error("The seeded home's board lists no task");
  const bridge = fakeBridge(home);
  const rounds: ConversationRound[] = [
    {
      id: "r1",
      at: Date.UTC(2026, 10, 1),
      kind: "message",
      you: "Look into the harbour gauge.",
      reply: {
        text: `I started ${task.key}, which reads it. Not ZZQ-9999.`,
        eligibility: "completed",
      },
    },
  ];
  answerStack(bridge, home);
  bridge.answer("inf:conversation:thread", async () => ({ rounds, more: false }));
  await openSize();
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openConversation();
  const words = () => document.querySelector<HTMLElement>("[data-conversation-words]");
  await expect.poll(() => words()?.textContent).toContain(task.key);
  await stageAtRest();

  // The recorded key links as two parts; the key-shaped word naming no task stays text.
  expect(words()?.querySelectorAll(`[data-task-key="${task.key}"]`)).toHaveLength(1);
  expect(words()?.querySelector('[data-task-key="ZZQ-9999"]')).toBeNull();
  expect(words()?.textContent).toBe(`I started ${task.key}, which reads it. Not ZZQ-9999.`);

  // Resting on the number opens the summary outside the conversation, level with the key.
  const number = () => words()?.querySelector<HTMLElement>('[data-task-key-part="number"]') ?? null;
  const summary = () => document.querySelector(`[data-key-summary="${task.id}"]`);
  // The stage's own gap lets a summary's edge meet its card's by a pixel or two.
  const EDGE = 4;
  const clear = (a: DOMRect, b: DOMRect) =>
    a.left >= b.right - EDGE ||
    a.right <= b.left + EDGE ||
    a.top >= b.bottom - EDGE ||
    a.bottom <= b.top + EDGE;
  const rested = async (surface: () => Element | null) => {
    const key = number();
    if (!key) throw new Error("The linked key draws no number part");
    // The conversation's column slides in; the pointer rests on the key only once it holds still.
    let held = 0;
    let at = key.getBoundingClientRect().left;
    while (held < 5) {
      await new Promise((frame) => requestAnimationFrame(frame));
      const now = key.getBoundingClientRect().left;
      held = now === at ? held + 1 : 0;
      at = now;
    }
    await userEvent.hover(key);
    await expect.poll(summary, { timeout: 5000, message: "summary" }).not.toBeNull();
    // The layer spans the window; its last child is the summary panel, placed a frame after it opens.
    const outside = () => {
      const around = surface();
      const panel = summary()?.lastElementChild;
      if (!around || !panel) return false;
      const box = (panel.firstElementChild ?? panel).getBoundingClientRect();
      return box.width > 0 && clear(box, around.getBoundingClientRect());
    };
    await expect.poll(outside).toBe(true);
  };
  await rested(
    () =>
      document.querySelector("[data-conversation]")?.closest("[data-card-presentation]") ?? null,
  );
  await userEvent.unhover(number() as HTMLElement);
  await expect.poll(summary).toBeNull();

  // Side by side, the summary sits outside the conversation's column.
  await page.viewport(1920, 1040);
  await expect
    .poll(() => document.querySelector('[data-view-column="stack"]'), { message: "stack" })
    .not.toBeNull();
  await stageAtRest();
  useShellStore.getState().openConversation();
  await expect
    .poll(() => document.querySelector('[data-view-column="conversation"]'), { message: "column" })
    .not.toBeNull();
  await stageAtRest();
  await rested(() => document.querySelector('[data-view-column="conversation"]'));

  // A click opens the task's record in front of the conversation and hands the keyboard to the card's
  // column: left in the conversation's, Esc would close the conversation instead of the record.
  expect(useShellStore.getState().columnFocus.view).toBe("conversation");
  await userEvent.click(number() as HTMLElement);
  await expect
    .poll(() =>
      useShellStore
        .getState()
        .records.some((record) => "taskId" in record && record.taskId === task.id),
    )
    .toBe(true);
  expect(useShellStore.getState().columnFocus.view).toBe("stack");
  // The keyboard is meant for the record, not the card beneath it; this page leaves the record's frame
  // empty, so nothing takes it here and the request stands.
  expect(useShellStore.getState().cardFocusTarget).toBe(`record:${task.id}`);
});
