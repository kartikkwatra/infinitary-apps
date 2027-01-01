import type { Card, CardMessage } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusMode } from "./focusMode";
import { followFocusMode } from "./focusModeHold";
import { noteNativeFocusPress } from "./presses";
import { PRESS_WAIT_MS } from "./pressLedger";
import { stackOf } from "./stack";
import { useShellStore } from "./store";
import { card, DECIDE, resetShell, settle, throughDoor } from "./storeTestKit";

/**
 * The approved plan for "almost every action i take has a delay": where a
 * press that was not made leaves its card and its words, and what a press the
 * home took but never showed does (primitives/predicted-changes.md). The rules
 * that hold in every order are ./pressLedger.bounded.test.ts.
 */

const state = () => useShellStore.getState();
const stackIds = () => stackOf(state()).map((entry) => entry.id);
const shownId = () => stackIds()[state().cardIndex];
const merge = (id: string): Card =>
  card({
    id,
    status: "ready",
    title: `Merge ${id}`,
    lifecycleId: `life-${id}`,
    offerId: `offer-${id}`,
    corner: { icon: "minus", label: "Put aside", restWords: "Put aside", operation: "aside" },
    actions: DECIDE,
  });
const lostAnswer = () => Object.assign(new Error("The connection went."), { name: LOST_ANSWER });
/** This window on a computer that controls a first mate elsewhere. */
const VIEW = {
  role: "view",
  name: "MacBook Pro",
  address: "192.168.1.20",
  joinedAt: 0,
  contact: "in-reach",
  readOnly: null,
  heardAt: 0,
  caughtUp: 0,
} as const;

const REFUSAL = "This card changed while you pressed.";

/** A window over three cards whose requests wait to be answered by name. */
function shown(home: { list?: Card[]; thread?: CardMessage[] } = {}) {
  const answers: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
  const held = vi.fn(
    () =>
      new Promise<never>((resolve, reject) => answers.push({ resolve: resolve as never, reject })),
  );
  const cards = [merge("first"), merge("second"), merge("third")];
  vi.stubGlobal("window", {
    infinitary: throughDoor({
      cards: {
        act: held,
        close: held,
        minimize: held,
        noteDone: held,
        reply: held,
        list: async () => home.list ?? cards,
        thread: async () => ({ cardId: "first", messages: home.thread ?? [] }),
      },
      app: { firstRun: async () => null },
    }),
  });
  state().applyCards(cards);
  useShellStore.setState({ cardsSnapshotLoaded: true });
  return { answers, cards, sent: held };
}

beforeEach(resetShell);
afterEach(() => {
  state().forgetCards();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetShell();
});

describe("a press the home refuses", () => {
  it("brings its card back to its place and in front, saying the home's words", async () => {
    const { answers } = shown();
    const pressed = state().actOnCard("first", "go");
    expect(stackIds()).toEqual(["second", "third"]);
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(shownId()).toBe("first");
    expect(state().cardActionErrors.first).toBe(REFUSAL);
  });

  it("leaves the card behind and new once another press was made, so nothing moves under it", async () => {
    const { answers } = shown();
    const pressed = state().actOnCard("first", "go");
    noteNativeFocusPress();
    const reading = shownId();
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(shownId()).toBe(reading);
    expect(state().unreadCardIds).toContain("first");
    expect(state().cardActionErrors.first).toBe(REFUSAL);
  });

  it("says a refused bring back in the notice, since its card is off the stage", async () => {
    const { answers, cards } = shown();
    state().applyCards([{ ...(cards[0] as Card), minimized: true }]);
    state().bringBackEveryCard();
    expect(stackIds()).toEqual(["first"]);
    answers[0]?.reject(new Error(REFUSAL));
    await settle();
    expect(stackIds()).toEqual([]);
    expect(state().pressNotice).toEqual({ card: "first", words: REFUSAL });
    // The words are of that press: the next one on the card takes them down as it is made.
    state().bringBackEveryCard();
    expect(stackIds()).toEqual(["first"]);
    expect(state().pressNotice).toBeNull();
    expect(state().cardActionErrors.first).toBeUndefined();
  });

  it("brings a note back in focus mode until its refusal is read", async () => {
    const { answers, cards } = shown();
    const note = { ...merge("note"), actions: [] };
    state().applyCards([note, ...cards]);
    vi.spyOn(focusMode, "isOn").mockReturnValue(true);
    void state().pressNote("note");
    await settle();
    expect(stackIds()).not.toContain("note");
    answers[0]?.reject(new Error(REFUSAL));
    await settle();
    expect(stackIds()).toContain("note");
    expect(state().focusHeldCardIds).toEqual([]);
    expect(state().cardActionErrors.note).toBe(REFUSAL);
  });

  it("lets a note go in focus mode once the captain pages off it", () => {
    vi.spyOn(focusMode, "isOn").mockReturnValue(true);
    vi.spyOn(focusMode, "subscribe").mockReturnValue(() => {});
    let stop = () => {};
    followFocusMode(useShellStore.getState, (listener) => {
      stop = useShellStore.subscribe(listener);
    });
    const note = { ...merge("note"), actions: [] };
    state().applyCards([merge("first"), note, merge("second")]);
    expect(stackIds()).toEqual(["first", "second"]);
    state().focusCard("note");
    expect(stackIds()).toEqual(["first", "note", "second"]);
    state().nextCard();
    expect([shownId(), stackIds()]).toEqual(["second", ["first", "second"]]);
    expect(state().focusHeldCardIds).toEqual(["note"]);
    stop();
  });

  it("does not name a returned decision as one that just arrived in focus mode", async () => {
    const { answers, cards } = shown();
    vi.spyOn(focusMode, "isOn").mockReturnValue(true);
    const pressed = state().actOnCard("first", "go");
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(stackIds()).toContain("first");
    expect(state().focusAskedCardIds).toEqual([]);
    state().applyCards([...cards, merge("fourth")]);
    expect(state().focusAskedCardIds).toEqual(["fourth"]);
  });
});

// The plan's "one key both ways" on a slow link: the second press finds the first still under way.
it("brings back cards whose put aside is still unanswered, in the order they stood", async () => {
  const { sent } = shown();
  state().putEveryCardAside();
  expect(stackIds()).toEqual([]);
  state().bringBackEveryCard();
  expect(stackIds()).toEqual(["first", "second", "third"]);
  await settle();
  expect(sent).toHaveBeenCalledTimes(6);
});

describe("a press whose answer the connection lost", () => {
  it("stays drawn until a list read since says it was not made, then comes back unconfirmed", async () => {
    const { answers, sent } = shown();
    state().closeCard("first");
    // No list can be read while the link is down.
    const { list } = window.infinitary.cards;
    window.infinitary.cards.list = async () => {
      throw new Error("out of reach");
    };
    answers[0]?.reject(lostAnswer());
    await settle();
    expect(stackIds()).toEqual(["second", "third"]);
    expect(state().cardActionErrors.first).toBeUndefined();

    window.infinitary.cards.list = list;
    state().confirmLost();
    await settle();
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(state().cardActionErrors.first).toBe(m.phoneJoinUnconfirmed());
    expect(sent).toHaveBeenCalledTimes(1);
  });

  // INF-20505: the body that asked still stands behind its press, so it hears yes only for a press a list shows made.
  it.each([
    { said: "not made", list: ["first", "second"], hears: m.phoneJoinUnconfirmed() },
    { said: "made", list: ["second"], hears: "made" },
    {
      said: "on a card revised since",
      list: ["first", "second"],
      revised: true,
      hears: m.phoneJoinUnconfirmed(),
    },
    { said: "on a card this window no longer keeps", list: null, hears: m.phoneJoinUnconfirmed() },
  ])("tells the card's own body once a lost press is $said", async ({ list, revised, hears }) => {
    const { answers, cards } = shown();
    window.infinitary.cards.list = async () => {
      throw new Error("out of reach");
    };
    const heard = vi.fn();
    void state()
      .actOnCard("first", "go", "frame")
      .then(
        () => heard("made"),
        (error: Error) => heard(error.message),
      );
    answers[0]?.reject(lostAnswer());
    await settle();
    expect(heard).not.toHaveBeenCalled();

    if (list) {
      const now = revised
        ? [{ ...merge("first"), offerId: "offer-revised" }, ...cards.slice(1)]
        : cards;
      window.infinitary.cards.list = async () => now.filter(({ id }) => list.includes(id));
      state().confirmLost();
    } else state().forgetCards();
    await settle();
    expect(heard.mock.calls).toEqual([[hears]]);
  });

  // The link asks about each press once it is back, so their answers are lost one after another.
  it("brings back every press one drop lost, though the second is lost while the first is read about", async () => {
    vi.useFakeTimers();
    const { answers, cards } = shown();
    const reads: ((cards: Card[]) => void)[] = [];
    window.infinitary.cards.list = () => new Promise((resolve) => reads.push(resolve));
    void state().pressNote("first");
    void state().pressNote("second");
    expect(stackIds()).toEqual(["third"]);
    answers[0]?.reject(lostAnswer());
    await settle();
    answers[1]?.reject(lostAnswer());
    await settle();
    expect(reads).toHaveLength(1);
    reads[0]?.(cards);
    await settle();
    expect(stackIds()).toEqual(["first", "third"]);
    reads[1]?.(cards);
    await settle();
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(state().cardActionErrors.second).toBe(m.phoneJoinUnconfirmed());
  });

  it("puts a lost reply's words back ahead of what was typed since, and takes its line away", async () => {
    const { answers } = shown({ thread: [] });
    state().applyThread("first", []);
    state().setReplyDraft("first", "Use the second workspace");
    void state().sendReply("first");
    await settle();
    expect(state().threads.first?.map(({ text }) => text)).toEqual(["Use the second workspace"]);
    expect(state().replyDrafts.first).toBeUndefined();
    state().setReplyDraft("first", "And tell me when");
    answers[0]?.reject(lostAnswer());
    await settle();
    expect(state().threads.first).toEqual([]);
    expect(state().replyDrafts.first).toBe("Use the second workspace\n\nAnd tell me when");
    expect(state().replyErrors.first).toBe(m.phoneJoinUnconfirmed());
  });

  it("says nothing of a press a list showed before its answer was lost", async () => {
    const { answers, cards } = shown();
    state().applyThread("first", []);
    state().setReplyDraft("first", "Use the second workspace");
    void state().sendReply("first");
    await settle();
    const line = { id: 1, cardId: "first", who: "captain" as const, at: 1 };
    state().applyThread("first", [{ ...line, text: "Use the second workspace" }]);
    answers[0]?.reject(lostAnswer());
    await settle();
    expect(state().replyDrafts.first).toBeUndefined();
    expect(state().replyErrors.first).toBeUndefined();

    const aside: Card = { ...(cards[0] as Card), minimized: true };
    state().applyCards([aside]);
    state().bringBackEveryCard();
    state().applyCards([{ ...aside, minimized: undefined }]);
    answers[1]?.reject(lostAnswer());
    await settle();
    expect(stackIds()).toEqual(["first"]);
    expect(state().pressNotice).toBeNull();
    expect(state().cardActionErrors.first).toBeUndefined();
  });
});

describe("a press the home took and no list shows", () => {
  it("goes quietly after the wait, and the card stands as the home has it", async () => {
    vi.useFakeTimers();
    const { answers } = shown();
    state().closeCard("first");
    answers[0]?.resolve({ ok: true });
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS - 1);
    expect(stackIds()).toEqual(["second", "third"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(state().cardActionErrors.first).toBeUndefined();
  });

  // INF-23991: on a slow link the answer passes the very list that shows the press, which takes over a minute to come.
  it("stays drawn past the wait while that list is still on its way, until it comes", async () => {
    vi.useFakeTimers();
    const { answers, cards } = shown();
    const mac = { ...VIEW, behind: true as const };
    state().applyThisMac(VIEW);
    void state().actOnCard("first", "go");
    state().applyThisMac(mac);
    answers[0]?.resolve({});
    await vi.advanceTimersByTimeAsync(81_350);
    expect(stackIds()).toEqual(["second", "third"]);
    state().applyCards(cards.slice(1));
    state().applyThisMac(VIEW);
    expect(state().presses).toEqual([]);
    expect(stackIds()).toEqual(["second", "third"]);
  });

  // INF-23991's review: a drop that ends with no replay takes the link's word that a list is coming with it.
  it.each([
    { end: "lands without it", fails: false, stack: ["second", "third"] },
    { end: "fails", fails: true, stack: ["first", "second", "third"] },
  ])("stays drawn while the window reads its cards again, until that read $end", async (read) => {
    vi.useFakeTimers();
    const { answers, cards } = shown();
    void state().actOnCard("first", "go");
    state().applyThisMac({ ...VIEW, behind: true });
    answers[0]?.resolve({});
    await vi.advanceTimersByTimeAsync(0);
    // As `resync` leaves it while the read is out (store.reconnect.test.ts).
    state().applyThisMac(VIEW);
    useShellStore.setState({ cardsSnapshotLoaded: false });
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS * 3);
    expect(stackIds()).toEqual(["second", "third"]);
    if (read.fails) useShellStore.setState({ cardsReadFailed: true });
    else {
      state().applyCards(cards.slice(1));
      useShellStore.setState({ cardsSnapshotLoaded: true });
    }
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS);
    expect(stackIds()).toEqual(read.stack);
  });

  it("goes after one more wait at most once every update has come and none shows it", async () => {
    vi.useFakeTimers();
    const { answers } = shown();
    void state().actOnCard("first", "go");
    state().applyThisMac({ ...VIEW, behind: true });
    answers[0]?.resolve({});
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS * 3);
    expect(stackIds()).toEqual(["second", "third"]);
    state().applyThisMac(VIEW);
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS);
    expect(stackIds()).toEqual(["first", "second", "third"]);
  });

  it("no longer counts toward the next reply, which settles on its own line", async () => {
    vi.useFakeTimers();
    const { answers } = shown();
    state().applyThread("first", []);
    const reply = async (words: string) => {
      state().setReplyDraft("first", words);
      void state().sendReply("first");
      await vi.advanceTimersByTimeAsync(0);
    };
    const lines = () => state().threads.first?.map(({ text, sending }) => [text, sending === true]);
    await reply("Use the second workspace");
    answers[0]?.resolve({ ok: true });
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS / 2);
    await reply("And tell me when");
    expect(lines()).toEqual([
      ["Use the second workspace", true],
      ["And tell me when", true],
    ]);
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS / 2);
    expect(lines()).toEqual([["And tell me when", true]]);
    state().applyThread("first", [
      { id: 1, cardId: "first", who: "captain", text: "And tell me when", at: 1 },
    ]);
    expect(lines()).toEqual([["And tell me when", false]]);
  });
});

// docs/task-browser.md, "The request beside the page": the choice answers nothing by itself.
it("keeps a card up while the home alone can say what its open-browser choice does", () => {
  shown();
  const handOff = {
    ...merge("sign-in"),
    actions: [{ ...DECIDE[0], effect: { kind: "open", target: "browser" } }],
  } as Card;
  state().applyCards([handOff]);
  void state().actOnCard("sign-in", "go");
  expect(stackIds()).toEqual(["sign-in"]);
  expect(state().pendingCardActions["sign-in"]).toEqual({ actionId: "go" });
});
