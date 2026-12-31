import type { FmEvent } from "@shared/events";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageQueue } from "../cards/markedPictures";
import { useShellStore } from "./store";
import { card, DECIDE, picture, resetShell, settle, throughDoor } from "./storeTestKit";
import { followUnsentWords, holdsUnsentWords } from "./unsentWords";

/**
 * What a window tells its program about words an update would lose
 * (docs/alpha.md, "Words not yet sent"), for #3530: an update the person
 * started never restarts the app while their words are not yet safe. What a
 * dictation and a card's field hold are ./store.voice.test.ts and
 * ./cardDrafts.test.ts.
 */

const state = () => useShellStore.getState();

type Answer = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/** A window over one card, whose sends wait to be answered, and what it told its program. */
function shown() {
  const answers: Answer[] = [];
  const held = () =>
    new Promise<never>((resolve, reject) => answers.push({ resolve: resolve as never, reject }));
  const first = card({
    id: "first",
    status: "ready",
    lifecycleId: "life-first",
    offerId: "offer-first",
    actions: DECIDE,
  });
  const told: boolean[] = [];
  vi.stubGlobal("window", {
    infinitary: throughDoor({
      conversation: { send: held, lastTurn: async () => null },
      cards: {
        act: held,
        reply: held,
        list: async () => [first],
        thread: async () => ({ cardId: "first", messages: [] }),
      },
      app: { firstRun: async () => null },
      update: { unsent: async (holds: boolean) => void told.push(holds) },
    }),
  });
  state().applyCards([first]);
  const stop = followUnsentWords();
  return { answers, first, told, stop };
}

let at: ReturnType<typeof shown>;
beforeEach(() => {
  resetShell();
  at = shown();
});
afterEach(() => {
  at.stop();
  state().forgetCards();
  vi.unstubAllGlobals();
  resetShell();
});

const lostAnswer = () => Object.assign(new Error("The connection went."), { name: LOST_ANSWER });

describe("words on their way", () => {
  it("hold an update from the message's send until it is answered", async () => {
    state().setInputText("fix the reply row");
    state().submit();
    expect(state().inputText).toBe("");
    expect(holdsUnsentWords(state())).toBe(true);
    at.answers[0]?.resolve(undefined);
    await settle();
    expect(at.told).toEqual([false, true, false]);
  });

  it("hold an update through a refused message, whose words come back to the box", async () => {
    state().setInputText("fix the reply row");
    state().submit();
    at.answers[0]?.reject(new Error("refused"));
    await settle();
    expect(state().inputText).toBe("fix the reply row");
    expect(at.told).toEqual([false, true]);
    state().setInputText("");
    await settle();
    expect(at.told).toEqual([false, true, false]);
  });

  it("hold an update from a reply's send until it is answered, though its card leaves meanwhile", async () => {
    state().setReplyDraft("first", "Use the second workspace");
    const sending = state().sendReply("first");
    expect(state().replyDrafts.first).toBeUndefined();
    state().applyCards([]);
    expect(holdsUnsentWords(state())).toBe(true);
    await settle();
    at.answers[0]?.resolve({ cardId: "first", messages: [] });
    await sending;
    await settle();
    expect(at.told).toEqual([false, true, false]);
  });

  it("hold an update for a reply whose answer was lost, until its words are back in the field", async () => {
    const { thread } = window.infinitary.cards;
    window.infinitary.cards.thread = async () => {
      throw new Error("out of reach");
    };
    state().applyThread("first", []);
    state().setReplyDraft("first", "Use the second workspace");
    void state().sendReply("first");
    await settle();
    at.answers[0]?.reject(lostAnswer());
    await settle();
    expect(state().sendingReplies.first).toBeUndefined();
    expect(holdsUnsentWords(state())).toBe(true);

    window.infinitary.cards.thread = thread;
    state().confirmLost();
    await settle();
    expect(state().replyDrafts.first).toBe("Use the second workspace");
    // Never told in between that nothing is held, which would let an update go on.
    expect(at.told).toEqual([false, true]);
  });

  it("hold an update while a card's choice takes the pictures of its field along, until it is answered", async () => {
    state().attachReplyImages("first", [picture("screen")]);
    const pressed = state().actOnCard("first", "go", "chrome", undefined, async () => undefined);
    expect(state().replyImages.first).toBeUndefined();
    expect(holdsUnsentWords(state())).toBe(true);
    await settle();
    at.answers[0]?.resolve({ refusal: "This card changed while you pressed." });
    await pressed;
    expect(state().replyImages.first).toHaveLength(1);
    expect(at.told).toEqual([false, true]);
  });

  it("hold no update for a press that carries nothing", async () => {
    const pressed = state().actOnCard("first", "go");
    expect(state().pendingCardActions.first).toEqual({ actionId: "go" });
    expect(holdsUnsentWords(state())).toBe(false);
    at.answers[0]?.resolve({});
    await pressed;
  });
});

describe("a crewmate's message box", () => {
  type Changed = Extract<FmEvent, { type: "task_changed" }>;
  const changed = (
    status: Changed["status"],
    closedReason: Changed["closedReason"] = null,
  ): Changed => ({
    type: "task_changed",
    taskId: "task-1",
    key: "NIA-1",
    kind: "work",
    status,
    from: null,
    activity: null,
    closedReason,
    seq: 1,
  });

  // A closed task draws no message box, so words left in it could be neither sent nor cleared,
  // and the person's own update would wait for them for good.
  it.each([
    ["done", "landed"],
    ["dropped", "cancelled"],
  ] as const)(
    "holds an update only while its task is open, not once it is %s",
    async (closed, reason) => {
      const box = pageQueue("task-1");
      state().setReplyDraft(box, "Start after the tide");
      // The board is not read yet: words of a task nobody knows closed are kept.
      expect(state().openTaskIds).toBeNull();
      expect(holdsUnsentWords(state())).toBe(true);
      useShellStore.setState({ openTaskIds: new Set() });
      expect(holdsUnsentWords(state())).toBe(false);
      state().applyEvent(changed("active"));
      expect(holdsUnsentWords(state())).toBe(true);
      state().attachReplyImages(box, [picture("screen")]);
      state().applyEvent(changed(closed, reason));
      expect(state().replyDrafts[box]).toBe("Start after the tide");
      expect(holdsUnsentWords(state())).toBe(false);
      await settle();
      expect(at.told.at(-1)).toBe(false);
    },
  );
});
