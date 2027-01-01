import type { Card, CardMessage, CardThread } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeCardsOf, homeThreadOf } from "./predictedCards";
import { PRESS_WAIT_MS } from "./pressLedger";
import { useShellStore } from "./store";
import { card, resetShell, settle, throughDoor } from "./storeTestKit";

// Intent: the ask "when i use my macbook to control my first mate on mac mini and i'm on a slow
// network, almost every action i take has a delay", and its approved plan's rules for the press
// ledger (primitives/predicted-changes.md):
//
// 1. A press is drawn as it is made.
// 2. With no press pending, the window draws the home's own list exactly.
// 3. A refused press never stays drawn, and one the home has not refused stays drawn until a list
//    that reached the window has shown it.
// 4. A press is sent at most once.
// 5. Every press ends, and the window then draws what the home holds.
// 6. Once all has landed, a press that was not made says why where it was made, until its card is
//    pressed or replied to again, and one that was made says nothing.
// 7. A lost press the home never made ends with a list read once the link is back, never by
//    waiting out the timer.
//
// Bounded check: every order of the steps below, on the window's real store, card actions, change
// door and ledger, for every script of one or two moves over two cards, with at most one drop of
// the link. The first mate's computer and the link are a stand-in that keeps what the real ones
// promise (docs/connection.md): it takes requests in the order they were sent and may refuse any
// change; its lists arrive in the order it sent them, a drop's included, since the link replays
// them, and two that wait together may arrive as the newer one alone; an answer arrives before or
// after any list. A drop loses the answers under way, except those of a reply, a button and a Got
// it: the link asks about each once it is back, and the window then hears the home's own answer,
// or that the press never arrived, before or after each other and any list.
// Not reached: three presses under way, two drops, the real socket, and an older list that a
// reading overtook, which shows the card as it was until the lists behind it land, as before.
// Rule 3 is not read while two presses share a place or the home revises the card, since what the
// window shows may then be the other's; rule 6 is not read for a card that went, whose words go
// with it, for the earlier of two presses on one place, nor for a lost press the home never made
// when another shares its place or the home revises the card, which may end without words. A
// refused press that shares its place is only held to say something, its reason or that it could
// not be confirmed. Rule 7 is not read behind an accepted press on the same place that no list has
// shown, which waits out its own time first.

const MOVES = [
  "put a aside",
  "bring a back",
  "got it on a",
  "choose on a",
  "reply on a",
  "see a",
  "put b aside",
  "home revises a",
] as const;
type Move = (typeof MOVES)[number];

/** Which part of the window a move draws on; two presses there may stand over each other. */
const PLACE: Record<Move, string> = {
  "put a aside": "a's place",
  "bring a back": "a's place",
  "got it on a": "a's place",
  "choose on a": "a's place",
  "reply on a": "a's thread",
  "see a": "a's update",
  "put b aside": "b's place",
  "home revises a": "nowhere",
};
/** The moves whose request the link asks about after a drop (docs/connection.md, "A message whose answer was lost"). */
const ASKED_ABOUT: readonly Move[] = ["got it on a", "choose on a", "reply on a"];
const REFUSAL = "This card changed while you pressed.";
const UNCONFIRMED = m.phoneJoinUnconfirmed();
const WORDS = "Use the second workspace";

type Step =
  | { do: "move" | "take" | "refuse" | "list lands" | "newest list lands" | "drop" | "link back" }
  | { do: "answer lands"; ask: number };

type Snapshot = { cards: Card[]; threads: Record<string, CardMessage[]> };
type List = { of: "cards"; cards: Card[] } | { of: "thread"; thread: CardThread };

type Ask = {
  id: number;
  /** The change it makes there, or nothing for a read. */
  change?: { of: Pressed; make: () => void };
  answer: () => unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/** The home's answer to a request, or that the request never reached it. */
type Answer = { ask: Ask; no: boolean; value: unknown } | { ask: Ask; never: true };

type Pressed = {
  move: Move;
  /** The ledger's number for it. */
  id?: number | undefined;
  sent: number;
  /** What came of it, as the window has heard. */
  heard?: "accepted" | "refused" | "lost";
  /** A list that reached the window has shown it. */
  held?: true;
  /** The home did it. */
  made?: true;
  /** Refused before a later press on its place, or a reply on its card, which takes its words down. */
  past?: true;
};

const state = () => useShellStore.getState();
const copy = <T>(value: T): T => structuredClone(value);

function firstCards(aside: boolean): Card[] {
  const on = (id: string) =>
    card({
      id,
      status: "ready",
      title: `Card ${id}`,
      body: "Ready.",
      lifecycleId: `life-${id}`,
      offerId: `offer-${id}-1`,
      currentUpdateId: `update-${id}-1`,
      corner: { icon: "minus", label: "Put aside", restWords: "Put aside", operation: "aside" },
      actions: [{ id: "go", label: "Go", default: true }],
    });
  return [aside ? { ...on("a"), minimized: true } : on("a"), on("b")];
}

class Home {
  readonly has: Snapshot;
  linked = true;
  dropped = false;
  readonly pressed: Pressed[] = [];
  private pressing: Pressed | undefined;
  private asks = 0;
  private readonly going: Ask[] = [];
  private readonly answers: Answer[] = [];
  /** Answers to what the link asks once it is back. */
  private unsure: Answer[] = [];
  private readonly lists: List[] = [];

  constructor(aside: boolean) {
    this.has = {
      cards: firstCards(aside),
      threads: { a: [{ id: 1, cardId: "a", who: "crewmate", text: "Ready to go.", at: 1 }] },
    };
  }

  /** The window's request, on its way there. */
  request(answer: () => unknown, make?: () => void): Promise<never> {
    if (!this.linked) {
      if (make) expect.fail("A change was sent while the link was down");
      return Promise.reject(new Error("out of reach"));
    }
    const of = this.pressing;
    if (make && of) of.sent += 1;
    return new Promise((resolve, reject) => {
      this.going.push({
        id: ++this.asks,
        answer,
        resolve: resolve as (value: unknown) => void,
        reject,
        ...(make && of ? { change: { of, make } } : {}),
      });
    });
  }
  async press(move: Move): Promise<void> {
    const pressed: Pressed = { move, sent: 0 };
    for (const one of this.pressed)
      if (one.heard === "refused" && PLACE[one.move] === PLACE[move]) one.past = true;
      // A reply takes down what its card says, never the line above the message box.
      else if (
        move === "reply on a" &&
        PLACE[one.move] === "a's place" &&
        one.move !== "bring a back" &&
        wordsAt(one.move) !== undefined
      )
        one.past = true;
    this.pressed.push(pressed);
    this.pressing = pressed;
    const before = state().presses.map(({ id }) => id);
    press(move);
    await settle();
    // Read once it has settled: a reply is sent only after the pictures in its words are.
    pressed.id = state().presses.find(({ id }) => !before.includes(id))?.id;
    if (pressed.id === undefined) expect.fail(`${move} joined no ledger`);
    this.pressing = undefined;
  }
  change(cardId: string, next: (card: Card) => Card | undefined): void {
    this.has.cards = this.has.cards.flatMap((entry) =>
      entry.id === cardId ? (next(entry) ?? []) : [entry],
    );
    this.lists.push({ of: "cards", cards: copy(this.has.cards) });
  }
  write(text: string): void {
    const thread = this.has.threads.a ?? [];
    thread.push({ id: thread.length + 1, cardId: "a", who: "captain", text, at: 1 });
    this.lists.push({ of: "thread", thread: { cardId: "a", messages: copy(thread) } });
  }
  steps(): Step[] {
    if (!this.linked) return [{ do: "link back" }];
    const [first] = this.going;
    return [
      ...(first ? [{ do: "take" as const }] : []),
      ...(first?.change ? [{ do: "refuse" as const }] : []),
      ...(this.lists.length > 0 ? [{ do: "list lands" as const }] : []),
      ...(this.lists.filter((list) => list.of === "cards").length > 1
        ? [{ do: "newest list lands" as const }]
        : []),
      ...this.answers.map(({ ask }) => ({ do: "answer lands" as const, ask: ask.id })),
      ...(!this.dropped &&
      (this.going.some((ask) => ask.change) || this.answers.some(({ ask }) => ask.change))
        ? [{ do: "drop" as const }]
        : []),
    ];
  }
  private hear(ask: Ask, heard: NonNullable<Pressed["heard"]>): void {
    if (ask.change) ask.change.of.heard = heard;
  }
  private lose(ask: Ask): void {
    const lost = new Error("The connection went mid-request.");
    lost.name = LOST_ANSWER;
    this.hear(ask, "lost");
    ask.reject(lost);
  }
  /** Leaves nothing under way. */
  async end(): Promise<void> {
    await this.step({ do: "drop" });
    for (const { ask } of this.unsure.splice(0)) this.lose(ask);
    await settle();
  }
  async step(step: Step): Promise<void> {
    if (step.do === "take" || step.do === "refuse") {
      const ask = this.going.shift();
      if (!ask) return;
      if (step.do === "take" && ask.change) {
        ask.change.make();
        ask.change.of.made = true;
      }
      this.answers.push({ ask, no: step.do === "refuse", value: copy(ask.answer()) });
    } else if (step.do === "list lands") {
      const list = this.lists.shift();
      if (list?.of === "cards") state().applyCards(list.cards);
      else if (list) state().applyThread(list.thread.cardId, list.thread.messages);
    } else if (step.do === "newest list lands") {
      const rest = this.lists.splice(0);
      this.lists.push(...rest.filter((list) => list.of === "thread"));
      const newest = rest.findLast((list) => list.of === "cards");
      if (newest?.of === "cards") state().applyCards(newest.cards);
    } else if (step.do === "answer lands") {
      const at = this.answers.findIndex(({ ask }) => ask.id === step.ask);
      const [landed] = this.answers.splice(at, 1);
      if (landed && "never" in landed) this.lose(landed.ask);
      else if (landed) {
        this.hear(landed.ask, landed.no ? "refused" : "accepted");
        if (!landed.no) landed.ask.resolve(landed.value);
        // The home words a refusal both ways: a choice's in its answer, any other's by an error.
        else if (landed.ask.change?.of.move === "choose on a")
          landed.ask.resolve({ refusal: REFUSAL });
        else landed.ask.reject(new Error(REFUSAL));
      }
    } else if (step.do === "drop") {
      this.linked = false;
      this.dropped = true;
      const waiting: Answer[] = [
        ...this.answers.splice(0),
        ...this.going.splice(0).map((ask) => ({ ask, never: true as const })),
      ];
      for (const one of waiting)
        if (one.ask.change && ASKED_ABOUT.includes(one.ask.change.of.move)) this.unsure.push(one);
        else this.lose(one.ask);
    } else if (step.do === "link back") {
      this.linked = true;
      this.answers.push(...this.unsure.splice(0));
      state().confirmLost();
    }
    await settle();
  }
}

function press(move: Move): void {
  if (move === "put a aside") state().closeCard("a");
  else if (move === "put b aside") state().closeCard("b");
  else if (move === "bring a back") state().focusCard("a");
  else if (move === "got it on a") void state().pressNote("a");
  else if (move === "choose on a") void state().actOnCard("a", "go");
  else if (move === "see a")
    void window.infinitary.cards
      .seenUpdate("a", "life-a", drawn("a")?.currentUpdateId ?? "")
      .catch(() => {});
  else {
    state().setReplyDraft("a", WORDS);
    void state().sendReply("a");
  }
}

function connect(startsAside: boolean): Home {
  const home = new Home(startsAside);
  const ok = () => ({ ok: true });
  const aside = (id: string, minimized: true | undefined) => () =>
    home.change(id, (entry) => ({ ...entry, minimized }));
  vi.stubGlobal("window", {
    infinitary: throughDoor({
      cards: {
        list: () => home.request(() => home.has.cards),
        thread: () => home.request(() => ({ cardId: "a", messages: home.has.threads.a })),
        close: (id: string) => home.request(ok, aside(id, true)),
        minimize: (id: string, minimized: boolean) =>
          home.request(ok, aside(id, minimized ? true : undefined)),
        noteDone: (id: string) => home.request(ok, () => home.change(id, () => undefined)),
        act: (id: string) =>
          home.request(
            () => ({}),
            () => home.change(id, () => undefined),
          ),
        seenUpdate: (id: string, _life: string, update: string) =>
          home.request(ok, () =>
            home.change(id, (entry) =>
              entry.currentUpdateId === update ? { ...entry, currentUpdateSeen: true } : entry,
            ),
          ),
        reply: (_id: string, text: string) =>
          home.request(
            () => ({ cardId: "a", messages: home.has.threads.a }),
            () => home.write(text),
          ),
      },
      app: { firstRun: async () => null },
    }),
  });
  state().applyCards(copy(home.has.cards));
  state().applyThread("a", copy(home.has.threads.a ?? []));
  // The window's first read of the cards has landed: an accepted press waits out one that has not.
  useShellStore.setState({ cardsSnapshotLoaded: true });
  return home;
}

type Shown = { cards: readonly Card[]; thread: readonly CardMessage[] };
const drawing = (): Shown => ({ cards: state().cards, thread: state().threads.a ?? [] });
/** The home's own lists, as they last reached the window. */
const landed = (): Shown => ({
  cards: homeCardsOf(state()),
  thread: homeThreadOf(state(), "a") ?? [],
});
const drawn = (id: string) => state().cards.find((entry) => entry.id === id);
const lines = (thread: readonly CardMessage[]) =>
  thread.filter((line) => line.text === WORDS).length;

/** Whether the captain could make this press now, on what the window draws. */
function canMake(move: Move): boolean {
  const a = drawn("a");
  if (move === "home revises a") return true;
  if (move === "put b aside") return drawn("b") !== undefined && !drawn("b")?.minimized;
  if (move === "bring a back") return a?.minimized === true;
  if (move === "see a") return a !== undefined && !a.minimized && !a.currentUpdateSeen;
  if (move === "reply on a") return a !== undefined && !a.minimized && !state().sendingReplies.a;
  return a !== undefined && !a.minimized && !state().pendingCardActions.a;
}

/** Whether these lists show what the press did, with `replies` lines of the captain's for a reply. */
function shows(move: Move, { cards, thread }: Shown, replies = 1): boolean {
  const a = cards.find((entry) => entry.id === "a");
  if (move === "put a aside") return a?.minimized === true;
  if (move === "put b aside") return cards.find((entry) => entry.id === "b")?.minimized === true;
  if (move === "bring a back") return a !== undefined && !a.minimized;
  if (move === "see a") return a?.currentUpdateSeen === true;
  if (move === "reply on a") return lines(thread) >= replies;
  return a === undefined;
}

/** What the window says of the presses at a move's place. */
function wordsAt(move: Move): string | undefined {
  const { cardActionErrors, pressNotice, replyErrors } = state();
  if (move === "reply on a") return replyErrors.a;
  // Its card is off the stage, so the line above the message box says it.
  if (move === "bring a back") return pressNotice?.words;
  return move === "put b aside" ? cardActionErrors.b : cardActionErrors.a;
}

type Reached = { orders: number; ends: Set<string> };

const said = (step: Step) => (step.do === "answer lands" ? `answer ${step.ask} lands` : step.do);

/** Runs these steps in a fresh window, checking the rules after each, and answers what can come next. */
async function run(script: readonly Move[], path: readonly Step[], reached: Reached) {
  const home = connect(script[0] === "bring a back");
  let made = 0;
  const wrong = (what: string) =>
    expect.fail(`${what}\n${script.join(" + ")}: ${path.map(said).join(", ")}`);
  const check = () => {
    const s = state();
    if (s.presses.length === 0 && s.cards !== homeCardsOf(s)) wrong("Drawn over with none pending");
    for (const one of home.pressed) {
      if (one.sent > 1) wrong(`${one.move} was sent ${one.sent} times`);
      const beside = home.pressed.filter((other) => PLACE[other.move] === PLACE[one.move]);
      // With another press on the same place, that one may be what the window shows.
      if (beside.length > 1 || script.includes("home revises a")) continue;
      if (shows(one.move, landed())) one.held = true;
      if (one.heard === "refused" && shows(one.move, drawing()))
        wrong(`${one.move} stays drawn, refused`);
      // A sighting is the window's own report, which goes again by itself: a lost one is let go.
      if (one.move === "see a" && one.heard === "lost") continue;
      if (one.heard === "lost" && home.linked) continue;
      if (one.heard === "refused" || one.held || outlived(one.move)) continue;
      if (!shows(one.move, drawing())) wrong(`${one.move} was taken back early`);
    }
  };
  /** Another press took the whole card away, this one's mark with it. */
  const outlived = (move: Move) =>
    home.pressed.some(
      (other) =>
        other.move !== move && (other.move === "got it on a" || other.move === "choose on a"),
    );
  /** Rule 6, for the last press on each place. */
  const checkWords = () => {
    const failed = (one: Pressed) => one.heard === "refused" || (one.heard === "lost" && !one.made);
    for (const one of home.pressed) {
      if (one.move === "see a" || outlived(one.move)) continue;
      const beside = home.pressed.filter((other) => PLACE[other.move] === PLACE[one.move]);
      if (one !== beside.at(-1)) continue;
      const words = wordsAt(one.move);
      if (!beside.some((other) => failed(other) && !other.past)) {
        if (words !== undefined) wrong(`${one.move} was made, and says ${words}`);
      } else if (one.heard === "refused") {
        const may = beside.length === 1 ? [REFUSAL] : [REFUSAL, UNCONFIRMED];
        if (!may.includes(words ?? "")) wrong(`${one.move} says ${words}, refused`);
      } else if (failed(one) && beside.length === 1 && !script.includes("home revises a")) {
        if (words !== UNCONFIRMED) wrong(`${one.move} says ${words}, never made`);
      }
    }
  };
  for (const step of path) {
    if (step.do === "move") {
      const move = script[made++] as Move;
      if (move === "home revises a")
        home.change("a", (entry) => ({ ...entry, offerId: "offer-a-2", title: "Card a again" }));
      else {
        const before = lines(drawing().thread);
        await home.press(move);
        if (!shows(move, drawing(), before + 1)) wrong(`${move} was not drawn at the press`);
      }
    } else await home.step(step);
    check();
  }
  const steps = home.steps();
  const move = script[made];
  if (home.linked && move && canMake(move)) steps.push({ do: "move" });
  if (steps.length > 0) return { steps, home };
  const { presses } = state();
  const late = home.pressed.find((one, at) => {
    if (one.heard !== "lost" || one.made || !presses.some(({ id }) => id === one.id)) return false;
    return !home.pressed
      .slice(0, at)
      .some(
        (ahead) =>
          PLACE[ahead.move] === PLACE[one.move] &&
          presses.some(({ id, state }) => id === ahead.id && state === "accepted"),
      );
  });
  if (late) wrong(`${late.move} was lost, and is left to the timer`);
  // Everything has landed: what still waits goes by itself, and the window then holds the home's own.
  for (let round = 0; round < 4 && state().presses.length > 0; round++) {
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS);
    while (home.steps().length > 0) await home.step(home.steps()[0] as Step);
  }
  if (state().presses.length > 0) wrong(`Never ended: ${JSON.stringify(state().presses)}`);
  expect(state().cards).toEqual(home.has.cards);
  expect(state().threads.a).toEqual(home.has.threads.a);
  checkWords();
  reached.orders += 1;
  for (const one of home.pressed) reached.ends.add(`${one.move}: ${one.heard}`);
  return { steps: [], home };
}

/** Ends what a cut-short run left under way, so the next one starts clean. */
async function finish(home: Home): Promise<void> {
  await home.end();
  state().forgetCards();
  await settle();
  vi.clearAllTimers();
  resetShell();
}

beforeEach(() => {
  vi.useFakeTimers();
  resetShell();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetShell();
});

async function everyOrder(script: readonly Move[], reached: Reached): Promise<void> {
  const explore = async (path: Step[]): Promise<void> => {
    const { steps, home } = await run(script, path, reached);
    await finish(home);
    for (const step of steps) await explore([...path, step]);
  };
  await explore([]);
}

describe("the press ledger, in every order of its presses, lists and answers", () => {
  it.each(MOVES)(
    "keeps its rules from %s and any press after it",
    async (first) => {
      const reached: Reached = { orders: 0, ends: new Set() };
      for (const second of MOVES)
        if (second !== first || second === "reply on a") await everyOrder([first, second], reached);
      if (first === "home revises a") return;
      for (const heard of ["accepted", "refused", "lost"])
        expect(reached.ends).toContain(`${first}: ${heard}`);
    },
    120_000,
  );
});
