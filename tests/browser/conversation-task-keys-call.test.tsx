import type { TaskBoard } from "@shared/tasks";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { find, follow, shared, turnOf, words } from "./callTurnLine";
import { seededHome, subscribed } from "./freshHome";
import { answerStack } from "./stack";
import { openSize } from "./window";

/**
 * Intent: docs/composer.md, "The conversation": a recorded task's key links
 * "in every round's words, a call's live ones once they settle". Fixture: a
 * call's turn whose first words were sent and whose next ones are still being
 * said, both naming the seeded task. Failure: a settled key stays text while
 * the call goes on, or a key links in words that may still change.
 */

test("a key said on a call stays text while its words may change, and links once they settle", async () => {
  const home = subscribed(await seededHome());
  const [task] = (home["inf:tasks:board"] as TaskBoard).tasks;
  if (!task) throw new Error("The seeded home's board lists no task");
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:conversation:thread", { rounds: [], more: false });
  await openSize();
  await follow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openConversation();
  const bubble = () => find("[data-conversation-you]");
  const links = () => [...(bubble()?.querySelectorAll(`[data-task-key="${task.key}"]`) ?? [])];

  // The first words were sent, so they are settled; the ones said after them may still change.
  const asked = `Where does ${task.key} stand?`;
  const added = `Then pause ${task.key}`;
  const sent = words(asked, { sent: true });
  const requests = [{ id: "r1", ask: "ask-1", text: asked, open: true }];
  bridge.push(
    "inf:call:shared",
    shared(turnOf({ words: [sent, words(added, { id: "i2" })], requests, working: true })),
  );
  await expect.poll(() => bubble()?.textContent).toBe(`${asked} ${added}`);
  await expect.poll(() => links().length, { message: "the settled words' key" }).toBe(1);
  expect(bubble()?.querySelector("[data-dim]")?.textContent).toBe(` ${added}`);
  expect(links()[0]?.closest("[data-dim]")).toBeNull();

  bridge.push(
    "inf:call:shared",
    shared(
      turnOf({
        words: [sent, words(added, { id: "i2", sent: true })],
        requests: [...requests, { id: "r2", ask: "ask-2", text: added, open: true }],
        working: true,
      }),
    ),
  );
  await expect.poll(() => links().length, { message: "both keys, once settled" }).toBe(2);
  expect(bubble()?.textContent).toBe(`${asked} ${added}`);
});
