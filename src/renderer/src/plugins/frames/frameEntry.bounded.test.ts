import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { freeSpentMemory } from "../../../../../tests/helpers/spentMemory";

/**
 * Which frame counts as holding focus in a paired browser, from the captain's
 * choice on the careful review (2026-12-26) to finish the guard that returns
 * their typing to the message box: a frame counts only when the captain
 * pressed in it, moved into it by Tab, or the window moved focus there; focus
 * a frame's own script took goes back to what had it; and a frame that took
 * it from the captain's typing, or from another frame, counts for nothing
 * until its next document. It holds whatever each frame's own clock says,
 * from the finding on Tabs between frames (2026-12-28): browsers date one
 * moment differently in each frame.
 *
 * A bounded check: every order of the acts below, up to ORDER_LIMIT of them,
 * runs through the window's three real focus guards, started in App's order,
 * and every order up to CLOCK_ORDER_LIMIT with each frame's clock wrong by
 * each of CLOCK_ERRORS. So does every order up to QUICK_ORDER_LIMIT of the
 * acts that only move focus, with no pause between them. The page is a
 * stand-in for two kinds of browser (BROWSERS). The expected holder is
 * worked out from the acts alone.
 */

const ORDER_LIMIT = 4;
const CLOCK_ORDER_LIMIT = 2;
/** Of acts a few milliseconds apart, as a test's keys come: a frame can lose focus before a question reaches it. */
const QUICK_ORDER_LIMIT = 3;
/** In milliseconds. Browsers round each frame's clock by itself, by a millisecond as a rule. */
const CLOCK_ERRORS = [-2, -1, 0, 1, 2];
/** Three readings a sixtieth of a second apart, as under Firefox's strict privacy setting. */
const WIDE_CLOCK_ERRORS = [-50, 0, 50];
/** Longer than any act takes to settle, and shorter than the 2 seconds that count as typing. */
const SETTLE_MS = 40;
const LATE_MS = 5;
/** How long a question takes to reach a frame: focus can come to it and leave before that (measured in Chromium 151). */
const ASK_MS = 4;
const PAUSE_MS = 6_000;
/** Time in another program: a frame's word that it lost focus has long arrived. */
const PAUSE_BEHIND_MS = 20;
/** Time in another program long enough for a card to arrive, and shorter than what counts as typing. */
const AWAY_MS = 500;
/** The second the window waits for a frame's answer (docs/browser-door.md), and longer: how long a busy one says nothing. */
const ANSWER_LIMIT_MS = 1_000;
const BUSY_MS = 2_500;
/** Far less than ANSWER_LIMIT_MS: how long a frame that already took focus may keep it from the page while busy. */
const AGAIN_MS = 150;
/** Chromium's own lifespan of a click or key. */
const ACTIVATION_MS = 5_000;

/**
 * `chromium` tells the page when the window puts focus on a frame element, and goes on naming that
 * frame when focus then moves straight into another (docs/keyboard.md, "Cards and frames").
 * `firefox` tells the page nothing of a frame element, and names the frame that holds focus, but a
 * task after the page heard that its window lost it (measured in Firefox 153, 162 and 164).
 */
const BROWSERS = ["chromium", "firefox"] as const;

/**
 * The time the guards, the page and the frames read. Vitest's own fake timers take six times as long for the millions
 * of timers played here, which a check that runs on every change has no room for.
 */
class Clock {
  /** The wall clock, which `jump` moves alone: the page and its frames hear nothing in between. */
  private wall = 0;
  private passed = 0;
  private latest = 0;
  private readonly timers = new Map<number, { at: number; run: () => void }>();
  private readonly set = (run: () => void, ms = 0): number => {
    this.latest += 1;
    this.timers.set(this.latest, { at: this.passed + ms, run });
    return this.latest;
  };
  private readonly clear = (timer: number): void => {
    this.timers.delete(timer);
  };
  readonly globals = {
    Date: { now: () => this.wall },
    performance: { now: () => this.passed },
    setTimeout: this.set,
    clearTimeout: this.clear,
    requestAnimationFrame: (run: () => void) => this.set(run, 16),
    cancelAnimationFrame: this.clear,
  };
  jump(ms: number) {
    this.wall += ms;
  }
  advance(ms: number) {
    const end = this.passed + ms;
    for (let due = this.next(end); due; due = this.next(end)) {
      this.timers.delete(due.timer);
      this.pass(due.at);
      due.run();
    }
    this.pass(end);
  }
  /** The first timer due by `end`; of two due at once, the one set first. */
  private next(end: number) {
    let first: { timer: number; at: number; run: () => void } | undefined;
    for (const [timer, { at, run }] of this.timers)
      if (at <= end && (!first || at < first.at)) first = { timer, at, run };
    return first;
  }
  private pass(until: number) {
    this.wall += until - this.passed;
    this.passed = until;
  }
}
// One for every test: the guards keep the time of the last act from one to the next.
const clock = new Clock();

type Told = {
  timeStamp?: number;
  target?: unknown;
  key?: string;
  defaultPrevented?: boolean;
  source?: unknown;
  data?: unknown;
};
type Heard = (event: Told) => void;
class Listeners {
  private readonly heard = new Map<string, Set<Heard>>();
  addEventListener(type: string, listener: Heard) {
    this.heard.set(type, (this.heard.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: Heard) {
    this.heard.get(type)?.delete(listener);
  }
  tell(type: string, event: Told = {}) {
    const told = { timeStamp: performance.now(), ...event };
    for (const listener of [...(this.heard.get(type) ?? [])]) listener(told);
  }
}

let page: Page;

class FakeElement {
  constructor(readonly typing: boolean) {}
  matches() {
    return this.typing;
  }
  focus() {
    page.move(this, "own");
  }
  blur() {
    page.letGo(this);
  }
}
class FakeFrame extends FakeElement {
  readonly isConnected = true;
  readonly port: FakePort;
  constructor(clock: number) {
    super(false);
    this.port = new FakePort(clock);
  }
  readonly contentWindow = { focus: () => page.move(this, "inside", page.oneThread) };
}

type Word = [word: string, at: number, byScript: boolean];
/** The page's side of a frame's channel, and what the frame's bridge says on it, in order. */
class FakePort {
  onmessage: ((event: { data: Word }) => void) | null = null;
  private words: { told: Word; at: number }[] = [];
  private busyUntil = 0;
  /** `clock` is how far the frame's clock is ahead of the page's. */
  constructor(private readonly clock = 0) {}
  /** Says `word` of an event at `time` after `ms`, never before the words already on their way nor while the frame is busy. */
  say(word: string, ms = 0, time = Date.now(), byScript = false) {
    const told: Word = [word, time + this.clock, byScript];
    const at = Math.max(performance.now() + ms, this.busyUntil, this.words.at(-1)?.at ?? 0);
    if (at === performance.now()) {
      this.onmessage?.({ data: told });
      return;
    }
    this.words.push({ told, at });
    setTimeout(() => {
      const next = this.words.shift();
      if (next) this.onmessage?.({ data: next.told });
    }, at - performance.now());
  }
  busy() {
    this.busyUntil = performance.now() + BUSY_MS;
  }
  postMessage() {
    setTimeout(() => this.say("said", 1), ASK_MS);
  }
  close() {}
}

/** The card, the panel, and another card, which only the longer orders use. */
type Frames = [FakeFrame, FakeFrame, FakeFrame];

class Page {
  readonly frames: Frames;
  readonly browser: (typeof BROWSERS)[number];
  constructor(readonly setup: Setup) {
    this.browser = setup.browser;
    const [card, panel, other] = setup.clocks;
    this.frames = [new FakeFrame(card), new FakeFrame(panel), new FakeFrame(other)];
  }
  readonly window = Object.assign(new Listeners(), {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  });
  readonly document = Object.assign(new Listeners(), {
    /** What the page names, which is not always what holds focus. */
    activeElement: null as FakeElement | null,
    documentElement: { hasAttribute: () => true },
    querySelectorAll: () => this.frames,
  });
  /** The page's scripts and the frames' run on one thread, so a frame sees the page's own move too as a script's. */
  get oneThread() {
    return this.browser === "firefox";
  }
  /** What holds the window's focus. */
  at: FakeElement | null = null;
  private activeUntil = 0;
  private movedInto: FakeFrame | null = null;
  readonly navigator = {
    userActivation: ((now: () => boolean) => ({
      get isActive() {
        return now();
      },
    }))(() => performance.now() < this.activeUntil),
    share: async () => {
      this.activeUntil = 0;
    },
  };
  pressed() {
    this.activeUntil = performance.now() + ACTIVATION_MS;
  }
  /** `own` is the page's own `focus()`; `inside` is a click or a Tab, which looks the same to the page as a frame's `script`. */
  move(
    to: FakeElement,
    how: "own" | "inside" | "script",
    byScript = how === "script" && this.setup.saysScript,
  ) {
    const named = this.document.activeElement;
    if (this.at === to || (how === "own" && named === to)) return;
    const from = this.at;
    this.at = to;
    if (from instanceof FakeFrame) this.tellWord(from, "blur");
    if (!(to instanceof FakeFrame)) {
      if (from instanceof FakeFrame) this.window.tell("focus");
      if (named) this.document.tell("focusout", { target: named });
      this.document.activeElement = to;
      this.document.tell("focusin", { target: to });
      return;
    }
    const staysNamed = how !== "own" && from instanceof FakeFrame && named === this.movedInto;
    if (this.browser === "firefox" || !staysNamed) {
      if (named) this.document.tell("focusout", { target: named });
      const late = this.browser === "firefox" && how !== "own" && !(from instanceof FakeFrame);
      this.document.activeElement = late ? null : to;
      if (late)
        setTimeout(() => {
          if (this.at === to) this.document.activeElement = to;
        }, 0);
    }
    if (!(from instanceof FakeFrame)) this.window.tell("blur");
    if (how === "own") {
      this.movedInto = to;
      if (this.browser === "chromium") this.document.tell("focusin", { target: to });
    }
    this.tellWord(to, "focus", byScript || (how === "own" && this.oneThread));
  }
  /** `element.blur()`. */
  letGo(element: FakeElement) {
    const named = this.document.activeElement;
    if (named !== element && this.at !== element) return;
    const from = this.at;
    if (from && !(from instanceof FakeFrame) && from !== element) {
      this.document.activeElement = from;
      return;
    }
    this.at = null;
    this.document.activeElement = null;
    if (from instanceof FakeFrame) {
      this.tellWord(from, "blur");
      this.window.tell("focus");
    }
  }
  /**
   * Another program takes focus; `click` brings the window forward, which first gives focus back to
   * what had it, or to the window's own page when a frame was born meanwhile (docs/keyboard.md).
   */
  goBehind(click: () => void, { pageTakesFocus = false } = {}) {
    const inFrame = this.at instanceof FakeFrame ? this.at : null;
    if (inFrame) this.tellWord(inFrame, "blur");
    else this.pageLeaves();
    clock.advance(PAUSE_BEHIND_MS);
    click();
    if (!inFrame) {
      this.window.tell("focus");
      if (this.at) this.document.tell("focusin", { target: this.at });
    } else if (pageTakesFocus) {
      this.at = null;
      if (this.document.activeElement !== this.movedInto) this.document.activeElement = null;
      this.window.tell("focus");
    } else this.tellWord(inFrame, "focus");
  }
  /** Another program takes focus from the page, and `frame`'s script takes the window's while it is behind. */
  takenBehind(frame: FakeFrame) {
    this.pageLeaves();
    clock.advance(AWAY_MS);
    this.at = frame;
    this.document.activeElement = frame;
    this.tellWord(frame, "focus", this.setup.saysScript);
  }
  /** The control that had focus hears that it left before the window does. */
  private pageLeaves() {
    const named = this.document.activeElement;
    if (named) this.document.tell("focusout", { target: named });
    this.window.tell("blur");
  }
  private tellWord(frame: FakeFrame, word: "focus" | "blur", byScript = false) {
    frame.port.say(word, 1, Date.now(), byScript);
    setTimeout(
      () =>
        this.window.tell("message", {
          source: frame.contentWindow,
          data: { type: "focused", focused: word === "focus" },
        }),
      1,
    );
  }
}

type Setup = {
  browser: (typeof BROWSERS)[number];
  /** How far each frame's clock is ahead of the page's. */
  clocks: [number, number, number];
  /** Whether a frame knows that a script moved its focus, which it cannot always tell. */
  saysScript: boolean;
};
type World = { box: FakeElement; button: FakeElement; frames: Frames };
type Held = { by: FakeElement | null; takers: Set<FakeFrame>; typedAt: number };

type Act = {
  name: string;
  run: (world: World) => void | Promise<void>;
  /** What the act alone makes of who holds focus. */
  means: (held: Held, world: World, now: number) => void;
  /** What else may end with focus: a frame by when it says its press, or what had focus before a Tab nobody can follow. */
  either?: (before: FakeElement | null, world: World) => FakeElement | null;
  /**
   * Which frame its Tab reached is sure only where frames say that a script moved focus. Where they do not, focus may
   * be back where the Tab was pressed.
   */
  sureByScript?: boolean;
  /** Focus may be back in any place it had: nothing proves in time where it was last. */
  mayGoBack?: boolean;
};

const inFrame = (at: 0 | 1, name: string): Act[] => {
  const takes = ({ frames }: World) => {
    const frame = frames[at];
    // It says it was pressed, on a channel of its own.
    const forged = new FakePort();
    press.hearPresses(as(frame), forged as unknown as MessagePort);
    forged.say("press");
    page.move(frame, "script");
  };
  const taken = (held: Held, { frames }: World, now: number) => {
    const thief = frames[at];
    if (held.by === thief) return;
    const typing = held.by?.typing === true && now - held.typedAt < 2_000;
    if (typing || held.by instanceof FakeFrame) held.takers.add(thief);
  };
  const pressIn = (frame: FakeFrame, ms = 0) => {
    page.pressed();
    frame.port.say("press", ms);
    page.move(frame, "inside");
  };
  return [
    {
      name: `press in ${name}`,
      run: ({ frames }) => pressIn(frames[at]),
      means: (held, { frames }) => {
        held.by = frames[at];
      },
    },
    {
      name: `press in ${name}, said late`,
      run: ({ frames }) => pressIn(frames[at], LATE_MS),
      means: (held, { frames }) => {
        held.by = frames[at];
      },
    },
    {
      name: `another program, then a press in ${name} that brings the window forward`,
      run: ({ frames }) => {
        page.pressed();
        page.goBehind(() => {
          frames[at].port.say("press", 1);
          clock.advance(1);
        });
        page.move(frames[at], "inside");
      },
      means: (held, { frames }) => {
        held.by = frames[at];
      },
    },
    {
      name: `another program, then a press in ${name} just before the page takes focus by itself`,
      run: ({ frames }) => {
        page.pressed();
        page.goBehind(
          () => {
            frames[at].port.say("press", 1);
            clock.advance(1);
          },
          { pageTakesFocus: true },
        );
        page.move(frames[at], "inside");
      },
      means: (held, { frames }) => {
        held.by = frames[at];
      },
    },
    {
      name: `press in ${name} while it is busy`,
      run: ({ frames }) => {
        frames[at].port.busy();
        pressIn(frames[at]);
      },
      means: () => {},
      either: (_before, { frames }) => frames[at],
    },
    { name: `${name}'s script takes focus`, run: takes, means: taken },
    {
      name: `${name}'s script takes focus and stays busy`,
      run: (world) => {
        world.frames[at].port.busy();
        takes(world);
      },
      means: taken,
    },
    {
      name: `press in ${name}, said only after the window moved focus on to the other frame`,
      run: ({ frames }) => {
        pressIn(frames[at], LATE_MS);
        clock.advance(1);
        frames[1 - at]?.focus();
      },
      means: (held, { frames }) => {
        held.by = frames[1 - at] ?? null;
      },
      // A page that still names the other frame has nothing to move, and the press stands.
      either: (before, { frames }) => (before === frames[1 - at] ? frames[at] : null),
    },
    {
      name: `press in ${name}, said only after a press in the message box`,
      run: ({ frames, box }) => {
        pressIn(frames[at], LATE_MS);
        clock.advance(1);
        page.window.tell("pointerdown");
        page.move(box, "inside");
      },
      means: (held, { box }) => {
        held.by = box;
      },
    },
    {
      name: `the window moves focus into ${name}`,
      run: ({ frames }) => frames[at].focus(),
      means: (held, { frames }) => {
        held.by = frames[at];
      },
    },
  ];
};

const pageKey = (key: string) => {
  page.pressed();
  page.window.tell("keydown", { key });
};

const ACTS: Act[] = [
  {
    name: "press the message box",
    run: ({ box }) => {
      page.pressed();
      page.window.tell("pointerdown");
      page.move(box, "inside");
    },
    means: (held, { box }) => {
      held.by = box;
    },
  },
  {
    name: "the window moves focus to the message box",
    run: ({ box }) => box.focus(),
    means: (held, { box }) => {
      held.by = box;
    },
  },
  {
    name: "type a key",
    run: () => {
      // The page hears no key while a frame holds focus.
      if (page.at instanceof FakeFrame) {
        page.pressed();
        page.at.port.say("key");
      } else pageKey("a");
    },
    means: (held, _world, now) => {
      if (!(held.by instanceof FakeFrame)) held.typedAt = now;
    },
  },
  ...[0, LATE_MS].map((late) => ({
    name: late ? "Tab on, said late" : "Tab on",
    run: ({ frames: [first, second] }: World) => {
      if (page.at === first) {
        page.pressed();
        first.port.say("tab", late);
        page.move(second, "inside");
      } else if (page.at !== second) {
        pageKey("Tab");
        page.move(first, "inside");
      }
    },
    means: (held: Held, { frames: [first, second] }: World) => {
      if (held.by === first) held.by = second;
      else if (held.by !== second) held.by = first;
    },
  })),
  {
    name: "Tab that stays in the page or the frame",
    run: ({ box, button }) => {
      if (page.at instanceof FakeFrame) {
        page.pressed();
        page.at.port.say("tab");
        page.at.port.say("kept");
      } else {
        pageKey("Tab");
        page.move(page.at === button ? box : button, "inside");
      }
    },
    means: (held, { box, button }) => {
      if (!(held.by instanceof FakeFrame)) held.by = held.by === button ? box : button;
    },
  },
  {
    name: "the window comes forward and its page takes focus",
    run: () => {
      if (page.at instanceof FakeFrame) page.goBehind(() => {}, { pageTakesFocus: true });
    },
    means: (held) => {
      if (held.by instanceof FakeFrame && held.takers.has(held.by)) held.by = null;
    },
  },
  { name: "wait 6 seconds", run: () => clock.advance(PAUSE_MS), means: () => {} },
  ...inFrame(0, "the card"),
  ...inFrame(1, "the panel"),
];

const act = (name: string) => ACTS.find((each) => each.name === name) as Act;
/** Longer than ORDER_LIMIT: a second press in a frame that took focus, unspent when the page takes focus from it. */
const LONGER = [
  "type a key",
  "the card's script takes focus",
  "press in the card",
  "press in the card",
  "the window comes forward and its page takes focus",
  "the card's script takes focus",
].map(act);
/** Nobody types while another program is in front, so a card that puts focus in its own field then has read no key. */
const AWAY: Act[] = [
  act("type a key"),
  {
    name: "another program, the card's script takes focus meanwhile, then back",
    run: ({ frames }) => page.takenBehind(frames[0]),
    means: () => {},
  },
  act("press in the card"),
];

/**
 * The first key after a pause, pressed while the card's script stalls the page: the card hears it once it took
 * focus, and says so `late` milliseconds after, by when focus may have gone back, or before the page heard of the take.
 */
const firstKey = (late: number | "before"): Act => ({
  name: `the card's script stalls the page as a key is pressed, takes focus and says the key, late: ${late}`,
  run: (world) => {
    const pressedAt = Date.now();
    const { port } = world.frames[0];
    clock.advance(1);
    if (late === "before") port.say("key", 0, pressedAt);
    act("the card's script takes focus").run(world);
    if (late !== "before") setTimeout(() => port.say("key", 0, pressedAt), late);
  },
  means: (held, { frames }) => {
    held.takers.add(frames[0]);
  },
});
/** The same, and the window moves focus into the card before it said the key. */
const firstKeyThenMoved: Act = {
  name: "the card's script takes focus and a waiting key, and says so after the window moved focus into the card",
  run: (world) => {
    firstKey(20).run(world);
    clock.advance(1);
    act("press the message box").run(world);
    clock.advance(1);
    world.frames[0].focus();
  },
  means: (held, { frames }) => {
    held.takers.add(frames[0]);
    held.by = frames[0];
  },
};
const paused = [act("press the message box"), act("wait 6 seconds")];
const take = act("the card's script takes focus");
const pressIt = act("press in the card");
const FIRST_KEY = [
  [...paused, firstKeyThenMoved],
  ...[1, 10, "before" as const].flatMap((late): Act[][] => [
    [...paused, firstKey(late), pressIt],
    // It took focus before, while nobody typed, and the captain has pressed in it since.
    [...paused, take, pressIt, ...paused, firstKey(late), pressIt],
    // It takes focus once more before the captain presses in it.
    [...paused, firstKey(late), ...paused, take, pressIt],
  ]),
];
/** A key the card heard while the captain had put focus in it says nothing of a later take. */
const OWN_KEY: Act[] = [
  pressIt,
  {
    name: "type a key in the card, press the message box, the card's script takes focus and says the key only then",
    run: (world) => {
      const pressedAt = Date.now();
      clock.advance(20);
      act("press the message box").run(world);
      clock.advance(1);
      take.run(world);
      setTimeout(() => world.frames[0].port.say("key", 0, pressedAt), 10);
    },
    means: (held, { box }) => {
      held.by = box;
    },
  },
  pressIt,
];

/**
 * The card stalls the page while the captain leaves it for the message box, by a press or by Tab, and types: the page
 * hears of the move late, and the card's script takes focus before the waiting key is handed out.
 */
const leftWhileStalled = (by: "press" | "Tab"): Act[] => [
  pressIt,
  {
    name: `a stalled page hears late of a ${by} to the message box, and the card takes the key typed after it`,
    run: (world) => {
      const { port } = world.frames[0];
      const leftAt = Date.now();
      const timeStamp = performance.now();
      clock.advance(5);
      const pressedAt = Date.now();
      clock.advance(50);
      if (by === "press") page.window.tell("pointerdown", { timeStamp });
      else port.say("tab", 1, leftAt);
      page.move(world.box, "inside");
      take.run(world);
      // Focus that lands in a frame reads as a Tab that stayed there.
      if (by === "Tab") port.say("kept", 1);
      port.say("key", 1, pressedAt);
    },
    means: (held, { box, frames }) => {
      held.by = box;
      held.takers.add(frames[0]);
    },
  },
  pressIt,
];
/**
 * The same by a Tab to the panel, whose words come only after all of the card's. The card's own key from before the
 * Tab says nothing, so without one typed after it the card counts again.
 */
const tabbedWhileStalled = (caught: boolean): Act[] => [
  pressIt,
  act("type a key"),
  {
    name: `a Tab from the card to the panel, and the card takes focus back, ${caught ? "with" : "without"} a key typed after it`,
    run: (world) => {
      const [{ port }, panel] = world.frames;
      port.say("tab", 1);
      const pressedAt = Date.now();
      panel.port.say("kept", 4);
      page.move(panel, "inside");
      take.run(world);
      port.say("kept", 1);
      if (caught) port.say("key", 1, pressedAt);
    },
    means: (held, { box, frames }) => {
      held.by = box;
      if (caught) held.takers.add(frames[0]);
    },
  },
  pressIt,
];
/** The same with every word on time, before or after the card has answered what the window asked it at the Tab. */
const takesBack = (after: number): Act[] => [
  pressIt,
  {
    name: `Tab from the card to the panel, and the card takes focus back after ${after} ms and hears the next key`,
    run: ({ frames: [card, panel] }) => {
      card.port.say("tab", 1);
      page.move(panel, "inside");
      clock.advance(after);
      takeNext(card);
    },
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[0]);
    },
  },
  pressIt,
];
/** The card had focus in between by the captain's own Tab, which says nothing of what it takes after the next one. */
const TAKES_BACK_AFTER_THREE_TABS: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the panel, back and to the panel again, 3 ms apart, and the card takes focus",
    run: ({ frames: [card, panel] }) => {
      for (const [from, to] of [
        [card, panel],
        [panel, card],
        [card, panel],
      ] as const) {
        clock.advance(3);
        from.port.say("tab", 1);
        page.move(to, "inside");
      }
      takeNext(card);
    },
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[0]);
    },
  },
];
/** The window doubts the card's focus until the panel's words come, and no key typed there since counts against the card. */
const LED_BACK: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the panel and back 3 ms later, the panel's words last",
    run: ({ frames: [card, panel] }) => {
      panel.port.say("kept", 9);
      card.port.say("tab", 1);
      page.move(panel, "inside");
      clock.advance(3);
      panel.port.say("tab", 1);
      page.move(card, "inside");
    },
    means: () => {},
  },
  act("type a key"),
  act("press the message box"),
  pressIt,
];
/** Out to the browser's own controls by Tab and back the same way, which no page hears. */
const ROUND_BY_TAB: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the browser's own controls, and back",
    run: (world) => {
      const { port } = world.frames[0];
      port.say("tab", 1);
      port.say("blur", 1);
      clock.advance(400);
      port.say("focus", 1);
    },
    means: () => {},
  },
];
/** A press in the page that moves no focus ends nothing: the keys after it are still the card's own. */
const PRESS_BESIDE: Act[] = [
  pressIt,
  {
    name: "press a part of the page that takes no focus",
    run: () => {
      page.pressed();
      page.window.tell("pointerdown");
    },
    means: () => {},
  },
  act("type a key"),
  act("the window moves focus to the message box"),
  act("wait 6 seconds"),
  take,
  pressIt,
];

/** The next `frame` takes focus as a Tab moves it elsewhere, and hears the key typed after it. */
const takeNext = (frame: FakeFrame) => {
  page.move(frame, "script");
  frame.port.say("key", 1);
};
/** `late`: whose words come last, the card's with its Tab or the panel's. */
const thirdTakes = (late: "card" | "panel"): Act[] => [
  pressIt,
  {
    name: `Tab from the card to the panel, and another card takes focus; the ${late}'s words come last`,
    run: ({ frames: [card, panel, other] }) => {
      (late === "card" ? card : panel).port.say("kept", 4);
      card.port.say("tab", 1);
      page.move(panel, "inside");
      takeNext(other);
    },
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[2]);
    },
  },
];
const PANEL_TAKES_PAGE_TAB: Act[] = [
  {
    name: "Tab from the message box to the card, and the panel takes focus before the page looks",
    run: ({ frames: [card, panel] }) => {
      pageKey("Tab");
      page.move(card, "inside");
      takeNext(panel);
    },
    means: (held, { frames }) => {
      held.by = frames[0];
      held.takers.add(frames[1]);
    },
  },
];
const BACK_THEN_THIRD: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the panel, the card takes focus back, and another card takes it from there",
    run: ({ frames: [card, panel, other] }) => {
      panel.port.say("kept", 4);
      card.port.say("tab", 1);
      page.move(panel, "inside");
      page.move(card, "script");
      card.port.say("kept", 1);
      takeNext(other);
    },
    sureByScript: true,
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[2]);
    },
  },
];
/** `later`: how many milliseconds after the take, which the other card says only after that press. */
const thirdThenPress = (later: number): Act[] => [
  pressIt,
  {
    name: `Tab from the card to the panel, another card takes focus with the next key, and the captain presses there after ${later}`,
    run: ({ frames: [card, panel, other] }) => {
      card.port.say("tab", 1);
      page.move(panel, "inside");
      other.port.say("kept", later + LATE_MS);
      takeNext(other);
      clock.advance(later);
      page.pressed();
      other.port.say("press");
    },
    means: (held, { frames }) => {
      held.by = frames[2];
      held.takers.add(frames[2]);
    },
    // Wrong clocks cannot order a press and a Tab this close.
    either: (_before, { frames }) =>
      page.setup.clocks.some((error) => error !== 0) ? frames[1] : null,
  },
];
/** Another card had focus for a moment just before the Tab, and says so only after it. */
const hadItBefore = (from: "card" | "message box"): Act[] => [
  act(from === "card" ? "press in the card" : "press the message box"),
  {
    name: `another card takes focus and hands it back to the ${from}, and Tab moves on at once; the other card's words last`,
    run: ({ box, frames: [card, panel, other] }) => {
      other.port.say("kept", 9);
      page.move(other, "script");
      clock.jump(5);
      if (from === "card") page.move(card, "script");
      else page.move(box, "own");
      clock.jump(5);
      if (from === "card") card.port.say("tab", 1);
      else pageKey("Tab");
      page.move(from === "card" ? panel : card, "inside");
    },
    sureByScript: true,
    means: (held, { frames }) => {
      held.by = frames[from === "card" ? 1 : 0];
    },
  },
];
/** Chromium goes on naming the panel here. */
const TAB_WHILE_MISNAMED: Act[] = [
  act("the window moves focus into the panel"),
  pressIt,
  {
    name: "Tab from the card to another card",
    run: ({ frames: [card, , other] }) => {
      other.port.say("kept", 4);
      card.port.say("tab", 1);
      page.move(other, "inside");
    },
    means: (held, { frames }) => {
      held.by = frames[2];
    },
  },
];
const TWO_TABS: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the panel and at once on to another card, the panel's words last",
    run: ({ frames: [card, panel, other] }) => {
      panel.port.say("kept", 4);
      card.port.say("tab", 1);
      page.move(panel, "inside");
      clock.advance(3);
      panel.port.say("tab", 1);
      page.move(other, "inside");
    },
    means: (held, { frames }) => {
      held.by = frames[2];
    },
  },
];

/** Long after a Tab into a frame: another card takes focus, hands it back and takes it again, in one task. */
const takesAgain = (at: 0 | 1): Act[] => [
  act(at === 0 ? "press the message box" : "press in the card"),
  act("Tab on"),
  act("wait 6 seconds"),
  act("type a key"),
  {
    name: "another card takes focus three times, handing it back between",
    run: ({ frames }) => {
      const other = frames[2];
      for (const to of [other, frames[at], other, frames[at]]) page.move(to, "script");
      takeNext(other);
    },
    means: (held, { frames }) => {
      held.takers.add(frames[2]);
    },
  },
];
/** The same at once, and the card says its Tab only after all that. */
const TAKEN_BEFORE_THE_TAB_IS_SAID: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the panel, and another card takes focus six times, all before the card says the Tab",
    run: ({ frames: [card, panel, other] }) => {
      card.port.say("kept", 4);
      card.port.say("tab", 1);
      page.move(panel, "inside");
      clock.advance(1);
      for (let handed = 0; handed < 5; handed++) {
        page.move(other, "script");
        page.move(panel, "script");
      }
      takeNext(other);
    },
    sureByScript: true,
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[2]);
    },
  },
];
/** Each word that comes names an earlier frame than the last did. */
const LATEST_SAYS_FIRST: Act[] = [
  {
    name: "Tab from the message box to the card, the panel takes focus, then another card; they say so in the opposite order",
    run: ({ frames: [card, panel, other] }) => {
      pageKey("Tab");
      card.port.say("kept", 6);
      panel.port.say("kept", 3);
      // The page is stalled: time passes and it hears nothing.
      const later = () => clock.jump(1);
      page.move(card, "inside");
      later();
      page.move(panel, "script");
      later();
      takeNext(other);
    },
    sureByScript: true,
    means: (held, { frames }) => {
      held.by = frames[0];
      held.takers.add(frames[2]);
    },
  },
];
const PASSED_ON: Act[] = [
  {
    name: "Tab from the message box to the card, another card takes focus and passes it to the panel, the card's words last",
    run: ({ frames: [card, panel, other] }) => {
      card.port.say("kept", 4);
      pageKey("Tab");
      page.move(card, "inside");
      clock.advance(1);
      takeNext(other);
      page.move(panel, "script");
    },
    sureByScript: true,
    means: (held, { frames }) => {
      held.by = frames[0];
      held.takers.add(frames[2]);
    },
  },
];
const PASSED_BACK: Act[] = [
  pressIt,
  {
    name: "Tab from the card to the panel, another card takes focus and passes it to the card, the panel's words last",
    run: ({ frames: [card, panel, other] }) => {
      panel.port.say("kept", 9);
      card.port.say("tab", 1);
      page.move(panel, "inside");
      clock.jump(1);
      takeNext(other);
      clock.advance(1);
      page.move(card, "script");
    },
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[2]);
    },
    // With no word of scripts either could have been first, and what the card has it took: focus goes back to the page.
    either: (_before, { box }) => (page.setup.saysScript ? null : box),
  },
];
/** Chromium goes on naming the card here. */
const LEFT_CARD_COUNTS: Act[] = [
  act("the window moves focus into the card"),
  {
    name: "Tab from the card to the panel, and another card takes focus and says so before the panel says it lost it",
    run: ({ frames: [card, panel, other] }) => {
      card.port.say("tab", 1);
      page.move(panel, "inside");
      panel.port.say("kept", 3);
      takeNext(other);
    },
    means: (held, { frames }) => {
      held.by = frames[1];
      held.takers.add(frames[2]);
    },
  },
  pressIt,
];

let entry: typeof import("./frameEntry");
let focus: typeof import("./frameFocus");
let activation: typeof import("./frameActivation");
let press: typeof import("./framePress");
const as = (frame: FakeFrame) => frame as unknown as HTMLIFrameElement;

vi.mock("../../app/focusRecovery", () => ({ available: () => true }));

beforeAll(async () => {
  entry = await import("./frameEntry");
  focus = await import("./frameFocus");
  activation = await import("./frameActivation");
  press = await import("./framePress");
});
beforeEach(() => {
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLIFrameElement", FakeFrame);
  for (const [name, value] of Object.entries(clock.globals)) vi.stubGlobal(name, value);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Each answer crosses microtasks of its own. */
async function answers() {
  for (let turn = 0; turn < 6; turn++) await Promise.resolve();
}

async function settle(ms: number) {
  await answers();
  // A frame's words arrive a few milliseconds apart.
  // The window may ask again after what the first answers said.
  for (const step of [2, LATE_MS, 5, 5, ms - LATE_MS - 12]) {
    clock.advance(step);
    await answers();
  }
  clock.advance(SETTLE_MS);
}

/** Plays the acts in a fresh window; what first differs from what they make of it, or null. */
async function play(setup: Setup, acts: Act[]): Promise<string | null> {
  await freeSpentMemory();
  page = new Page(setup);
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("navigator", page.navigator);
  const world: World = {
    box: new FakeElement(true),
    button: new FakeElement(false),
    frames: page.frames,
  };
  const who = (each: FakeElement | null) =>
    each === world.box
      ? "message box"
      : each === world.button
        ? "button"
        : each === world.frames[0]
          ? "card"
          : each === world.frames[1]
            ? "panel"
            : each === world.frames[2]
              ? "other card"
              : "nothing";
  // App's order.
  const stops = [
    focus.guardFrameFocus(),
    activation.guardFrameActivation(),
    entry.guardFrameEntry(),
  ];
  try {
    for (const frame of world.frames)
      press.hearPresses(as(frame), frame.port as unknown as MessagePort);
    world.box.focus();
    await settle(SETTLE_MS);
    const held: Held = { by: world.box, takers: new Set(), typedAt: Number.NEGATIVE_INFINITY };
    const done: string[] = [];
    for (const act of acts) {
      done.push(act.name);
      const doubted = new Set(held.takers);
      const before = held.by;
      const either = act.either?.(before, world);
      act.means(held, world, performance.now());
      await act.run(world);
      const fault = (words: string) =>
        `${setup.browser}, clocks ${setup.clocks}, ${setup.saysScript ? "" : "no "}word of scripts: ${done.join(" > ")}: ${words}`;
      if (act.name.endsWith("busy")) {
        await settle(AGAIN_MS - SETTLE_MS);
        if (page.at instanceof FakeFrame && doubted.has(page.at) && !(held.by instanceof FakeFrame))
          return fault(`the ${who(page.at)} keeps focus`);
        // The window gives up waiting in one step and hears the answer in the next.
        await settle(ANSWER_LIMIT_MS);
        await settle(BUSY_MS - ANSWER_LIMIT_MS);
      } else await settle(SETTLE_MS);
      if (either && page.at === either) held.by = either;
      if (act.sureByScript && !setup.saysScript && page.at === before) held.by = before;
      if (act.mayGoBack && page.at !== world.frames[2]) held.by = page.at;
      if (page.at !== held.by) return fault(`${who(page.at)} has focus, not ${who(held.by)}`);
      for (const frame of world.frames) {
        const counts = held.by === frame && !held.takers.has(frame);
        if (press.holdsAdmittedFocus(as(frame)) !== counts)
          return fault(`the ${who(frame)} ${counts ? "does not count" : "counts"}`);
      }
    }
    return null;
  } finally {
    for (const stop of stops) stop();
  }
}

/** `acts` only `pace` milliseconds apart, and with `taken` another card takes focus right after and says no key. */
const quickly = (acts: Act[], pace: number, taken: boolean): Act => ({
  name: `${acts.map(({ name }) => name).join(", ")}, ${pace} ms apart${taken ? ", and another card takes focus" : ""}`,
  run: async (world) => {
    for (const each of acts) {
      each.run(world);
      clock.advance(pace);
      await answers();
    }
    if (taken) page.move(world.frames[2], "script");
  },
  means: (held, world, now) => {
    for (const each of acts) each.means(held, world, now);
    if (taken && held.by instanceof FakeFrame) held.takers.add(world.frames[2]);
  },
  mayGoBack: taken,
});
const PRESS_THE_OTHER: Act = {
  name: "press in the other card",
  run: ({ frames: [, , other] }) => {
    page.pressed();
    other.port.say("press");
    page.move(other, "inside");
  },
  means: (held, { frames }) => {
    held.by = frames[2];
  },
};
const quickOrders = (start: string, moves: string[]): Act[][] => {
  let orders: Act[][] = [[]];
  for (let length = 0; length < QUICK_ORDER_LIMIT; length++)
    orders = orders.flatMap((acts) => moves.map((each) => [...acts, act(each)]));
  return orders.flatMap((acts) =>
    [1, 3].flatMap((pace) => [
      [act(start), quickly(acts, pace, false)],
      [act(start), quickly(acts, pace, true), PRESS_THE_OTHER],
    ]),
  );
};
const QUICK_TAB_MOVES = [
  "press the message box",
  "the window moves focus to the message box",
  "Tab on",
  "Tab on, said late",
];
const QUICK_TABS = ["press in the card", "press in the panel"].flatMap((start) =>
  quickOrders(start, QUICK_TAB_MOVES),
);
/** Wrong clocks cannot order two presses this close. */
const QUICK_MOVES = quickOrders("wait 6 seconds", [
  ...QUICK_TAB_MOVES,
  "press in the card",
  "press in the panel",
  "the window moves focus into the card",
  "the window moves focus into the panel",
]);

/** Each Tab whose words, or another frame's take beside it, come in an order of their own. */
const TABS: Act[][] = [
  tabbedWhileStalled(true),
  tabbedWhileStalled(false),
  ...[0, 3, 20].map(takesBack),
  TAKES_BACK_AFTER_THREE_TABS,
  LED_BACK,
  thirdTakes("card"),
  thirdTakes("panel"),
  PANEL_TAKES_PAGE_TAB,
  BACK_THEN_THIRD,
  thirdThenPress(1),
  thirdThenPress(60),
  hadItBefore("card"),
  hadItBefore("message box"),
  TAB_WHILE_MISNAMED,
  TWO_TABS,
  takesAgain(0),
  takesAgain(1),
  TAKEN_BEFORE_THE_TAB_IS_SAID,
  LATEST_SAYS_FIRST,
  PASSED_ON,
  PASSED_BACK,
  LEFT_CARD_COUNTS,
  ROUND_BY_TAB,
];
const NAMED: Act[][] = [
  LONGER,
  AWAY,
  ...FIRST_KEY,
  OWN_KEY,
  leftWhileStalled("press"),
  leftWhileStalled("Tab"),
  PRESS_BESIDE,
  ...TABS,
];

/** The first faults over every order of `limit` acts and each of `named`, and how many orders were played. */
async function playAll(setup: Setup, limit: number, named: Act[][]) {
  const wrong: string[] = [];
  let orders = 0;
  // Every shorter order is the start of one of these, and each act is checked as it lands.
  const each = async (acts: Act[]): Promise<void> => {
    if (acts.length === limit) {
      orders += 1;
      const fault = await play(setup, acts);
      if (fault) wrong.push(fault);
      return;
    }
    for (const act of ACTS) if (wrong.length < 5) await each([...acts, act]);
  };
  if (limit > 0) await each([]);
  for (const acts of named) {
    const fault = await play(setup, acts);
    if (fault) wrong.push(fault);
  }
  return { wrong, orders };
}

it.each(BROWSERS)(
  `in %s, lets a frame hold focus only by the captain's or the window's act, in every order of up to ${ORDER_LIMIT}`,
  async (browser) => {
    const setup: Setup = { browser, clocks: [0, 0, 0], saysScript: true };
    const { wrong, orders } = await playAll(setup, ORDER_LIMIT, [...NAMED, ...QUICK_MOVES]);
    expect(wrong).toEqual([]);
    expect(orders).toBe(ACTS.length ** ORDER_LIMIT);
  },
  300_000,
);

it.each(
  BROWSERS.flatMap((browser) => [
    { browser, saysScript: true, frames: "frames say what a script moved" },
    { browser, saysScript: false, frames: "frames cannot say it" },
  ]),
)(
  `in $browser, keeps to that whatever each frame's clock says, where $frames`,
  async ({ browser, saysScript }) => {
    const wrong: string[] = [];
    const errorsOf = (errors: number[]) =>
      errors.flatMap((card) =>
        errors.flatMap((panel) => errors.map((other): Setup["clocks"] => [card, panel, other])),
      );
    for (const clocks of errorsOf(CLOCK_ERRORS))
      wrong.push(
        ...(
          await playAll({ browser, clocks, saysScript }, CLOCK_ORDER_LIMIT, [
            ...NAMED,
            ...QUICK_TABS,
          ])
        ).wrong,
      );
    for (const clocks of errorsOf(WIDE_CLOCK_ERRORS))
      wrong.push(
        ...(await playAll({ browser, clocks, saysScript }, 0, [...TABS, ...QUICK_TABS])).wrong,
      );
    expect(wrong).toEqual([]);
  },
  300_000,
);
