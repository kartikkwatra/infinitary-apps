import type { FirstmateTurnView } from "@shared/firstmateTurn";
import type { LastTurn } from "@shared/lastTurn";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { messageBox, messageBoxLocator } from "./prompt";
import { openSize, openWindow } from "./window";

/**
 * Intent: "give user an explicit control to interrupt first mate's turn so it
 * can unstuck. probably a button in the chat input", and the approved plan's
 * picks: the button stands in the message box just before Call or Submit, and
 * the message waits marked Interrupted with Try again beside it
 * (docs/composer.md, "Interrupting your first mate"). Fixture: the turn as
 * the first mate's computer tells it, from its start to its interrupt.
 * Failure: no control, one that covers Call or Submit or moves the hint, a
 * press that names another turn or loses the draft, or a line that stays.
 */

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const interrupt = () => find("[data-interrupt-firstmate]");
const quiet = () => find("[data-firstmate-quiet]");
const named = (name: string) => page.getByRole("button", { name, exact: true }).element();
const box = (element: Element | null) => {
  if (!element) throw new Error("Nothing is drawn there");
  return element.getBoundingClientRect();
};
const DRAFT = "Then check the release notes";

test("the message box interrupts the turn the first mate runs, keeps the draft, and offers the message again", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  const sentAt = Date.now() - 200_000;
  let reply: LastTurn["reply"] = null;
  // The message as the core keeps it, for the strip's line and for its page of the conversation.
  const lastTurn = (): LastTurn => ({
    askId: "ask-1",
    sentAt,
    you: "Check the release branch",
    reply,
    previous: null,
  });
  bridge.answer("inf:conversation:thread", () => ({
    rounds: [{ kind: "message", id: "ask-1", at: sentAt, you: "Check the release branch", reply }],
    more: false,
  }));
  bridge.answer("inf:call:shown", { shown: true });
  bridge.answer("inf:conversation:last-turn", lastTurn);
  bridge.answer("inf:conversation:state", { busy: true });
  bridge.answer("inf:firstmate:interrupt", { outcome: "interrupted" });
  bridge.answer("inf:firstmate:try-again", { outcome: "trying" });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  await expect.poll(() => find("[data-call-start]")).not.toBeNull();
  const field = messageBox() as HTMLTextAreaElement;
  const tell = (turn: FirstmateTurnView | null) => bridge.push("inf:firstmate:turn", { turn });

  // Section: a home too old to name its turn, and a turn too young to offer, draw no button.
  expect(interrupt()).toBeNull();
  tell({ id: "turn-1", offered: false });
  await new Promise(requestAnimationFrame);
  expect(interrupt()).toBeNull();

  // Section: offered, it stands just before Call, and the empty field keeps its place.
  const before = box(field);
  tell({ id: "turn-1", offered: true });
  await expect.poll(interrupt).not.toBeNull();
  const call = find("[data-call-start]");
  expect(box(interrupt()).right).toBeLessThanOrEqual(box(call).left);
  expect(box(call).left - box(interrupt()).right).toBeLessThan(16);
  expect([box(field).left, box(field).width]).toEqual([before.left, before.width]);
  expect(interrupt()?.getAttribute("aria-label")).toBe("Interrupt your first mate");
  expect(interrupt()?.getAttribute("aria-keyshortcuts")).toBe("Control+C");

  // Section: a draft puts it before Submit, on one line and in a long draft's foot row.
  await userEvent.fill(messageBoxLocator(), DRAFT);
  await expect.poll(() => box(interrupt()).right <= box(named("Submit")).left).toBe(true);
  await userEvent.fill(messageBoxLocator(), `${DRAFT}\nand the migration\nand the docs`);
  await expect.poll(() => interrupt()?.closest("[data-voice-input-foot]")).not.toBeNull();
  expect(box(interrupt()).right).toBeLessThanOrEqual(box(named("Submit")).left);
  await userEvent.fill(messageBoxLocator(), DRAFT);

  // Section: after three quiet minutes a line says so, and its Interrupt is the same press.
  tell({ id: "turn-1", offered: true, quietMinutes: 3 });
  await expect
    .poll(() => quiet()?.textContent)
    .toContain("Your first mate has said nothing for 3 minutes.");
  await userEvent.click(
    page.elementLocator(quiet() as HTMLElement).getByRole("button", { name: "Interrupt" }),
  );
  await expect
    .poll(() => bridge.requests("inf:firstmate:interrupt"))
    .toEqual([[{ turnId: "turn-1" }]]);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe(DRAFT);

  // Section: while it ends, the line goes, the button rests and the strip says so.
  tell({ id: "turn-1", offered: true, stopping: true });
  await expect.poll(() => interrupt()?.getAttribute("aria-disabled")).toBe("true");
  await expect.poll(quiet).toBeNull();
  await expect
    .poll(() => find('[data-last-turn-bubble="firstmate"]')?.textContent)
    .toContain("Interrupting…");
  await userEvent.keyboard("{Control>}c{/Control}");
  expect(bridge.requests("inf:firstmate:interrupt")).toHaveLength(1);

  // Section: once over, the message says Interrupted, and Try again puts it back.
  reply = { text: "Interrupted", interrupted: true };
  bridge.answer("inf:conversation:state", { busy: false, turn: null });
  tell(null);
  bridge.push("inf:event", { type: "firstmate_state", busy: false });
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  await useShellStore.getState().loadLastTurn();
  await expect.poll(interrupt).toBeNull();
  await expect.poll(() => find("[data-try-again]")?.textContent).toBe("Try again");

  // Section: pressed in another window, Try again leaves this one as the message's new turn starts.
  reply = null;
  tell({ id: "turn-1-again", offered: true });
  await expect.poll(() => find("[data-try-again]")).toBeNull();
  reply = { text: "Interrupted", interrupted: true };
  tell(null);
  await useShellStore.getState().loadTriedAgain();
  await expect.poll(() => find("[data-try-again]")?.textContent).toBe("Try again");
  await userEvent.click(page.getByRole("button", { name: "Try again", exact: true }));
  await expect
    .poll(() => bridge.requests("inf:firstmate:try-again"))
    .toEqual([[{ askId: "ask-1" }]]);

  // Section: ⌃C in the message box interrupts the next turn, the draft still there.
  tell({ id: "turn-2", offered: true });
  await userEvent.click(messageBoxLocator());
  await userEvent.keyboard("{Control>}c{/Control}");
  await expect
    .poll(() => bridge.requests("inf:firstmate:interrupt").at(-1))
    .toEqual([{ turnId: "turn-2" }]);
  expect(field.value).toBe(DRAFT);
});
