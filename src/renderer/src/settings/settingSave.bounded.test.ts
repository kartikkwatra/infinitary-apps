import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChangeDoor } from "../../../preload/changeDoor";
import { PRESS_WAIT_MS } from "../app/pressLedger";
import { linkNow, noteChange, noteLink } from "../app/sentChanges";
import { settle } from "../app/storeTestKit";
import { rowAt, SettingSave } from "./settingSave";

// Intent: the ask "when i use my macbook to control my first mate on mac mini and i'm on a slow
// network, almost every action i take has a delay ... many other interactions throughout the app as
// well", and its approved plan's rules for a saved view (primitives/predicted-changes.md), with the
// ask's own answer on a drop: "Nothing lands late. Each press made during a drop must be made again."
//
// 1. A press that says what it changes is drawn as it is made; one only the home can judge changes
//    nothing on screen, and its place reads as working until its answer.
// 2. With no press under way, the window shows what the home last said, exactly.
// 3. A refused press never stays drawn, and one the home has not refused stays drawn until the
//    home's word shows it.
// 4. A press is sent at most once, in the order made, and never once the link has dropped since it
//    was made.
// 5. Every press ends, and the window then shows what the home holds.
// 6. Once all has landed, a press that was not made says why at its own place, and one that was
//    made says nothing, as does a lost one whose setting the home holds as asked anyway. Its row
//    says it too, whatever another control of that row was answered.
// 7. A press that means nothing without an earlier one is never sent when that one was not made,
//    unless that one's answer was lost and the home holds what it asked for anyway.
//
// Bounded check: every order of the steps below, on the real SettingSave, its real press ledger and
// change door, for every script of two moves over one saved view, with at most one drop of the link:
// told to the window at once with the answers it took, or both only once the link is back, or the
// answers lost at once and the drop told at any time after, with the link open again meanwhile, as a
// short drop goes on a computer's link (batch #3500 sent a waiting press after one). The home
// and the link are a stand-in that keeps what the real ones promise (docs/connection.md): it takes
// requests in the order sent, may refuse any change, and its answers land in any order; a drop
// loses the answers under way, whether the home had made the change or not.
// Not reached: three presses under way, two drops, the real socket and a home that makes half of a
// change before it refuses (settingSave.test.ts has that one).
// Every control here is in one row. Rules 3 and 6 are not read for a press made again on the same
// control or whose setting the home changes by itself, since what shows may then be the other's.

const MOVES = ["a on", "a off", "b on", "add", "c on after a", "home turns b on", "poll"] as const;
type Move = (typeof MOVES)[number];

type View = { a: boolean; b: boolean; c: boolean; list: number };

const ROW = "account";
/** The control each press is made on; a script's two presses on one may stand over each other. */
const CONTROL: Partial<Record<Move, string>> = {
  "a on": "a",
  "a off": "a",
  "b on": "b",
  add: "list",
  "c on after a": "c",
};
const placeOf = (move: Move): string | undefined => {
  const control = CONTROL[move];
  return control === undefined ? undefined : rowAt(ROW, control);
};
const ADD = rowAt(ROW, "list");
const FIRST: View = { a: false, b: false, c: false, list: 0 };
/** As the home says a view: nothing chosen yet is nothing at all, as `getFirstmateModel` answers. */
type Said = View | null;
const says = (view: View): Said =>
  Object.entries(FIRST).every(([key, was]) => view[key as keyof View] === was) ? null : view;
const REFUSAL = "This setting is locked.";
const OUT_OF_REACH = "The other computer is out of reach.";
const GONE = "The connection went mid-request.";

type Step = {
  do:
    | "move"
    | "take"
    | "refuse"
    | "answer lands"
    | "drop"
    | "short drop"
    | "untold drop"
    | "drop told"
    | "link back";
  ask?: number;
};

type Pressed = {
  move: Move;
  /** The link's own drops as it was made, whether the window was told of them or not. */
  drops: number;
  sent: number;
  /** As it was sent, the home held what the press it follows asks for. */
  followed?: boolean;
  made?: true;
  heard?: "accepted" | "refused" | "lost";
  /** What the window's own promise said. */
  ended?: boolean;
  /** The home's word, as the window has it, has shown it. */
  held?: true;
};

type Ask = {
  id: number;
  change?: { of: Pressed; make: (view: View) => View };
  answer: (view: Said) => unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const does: Partial<Record<Move, (view: View) => View>> = {
  "a on": (view) => ({ ...view, a: true }),
  "a off": (view) => ({ ...view, a: false }),
  "b on": (view) => ({ ...view, b: true }),
  add: (view) => ({ ...view, list: view.list + 1 }),
  "c on after a": (view) => ({ ...view, c: true }),
  "home turns b on": (view) => ({ ...view, b: true }),
};

/** This window as one that controls another computer, whose link has come back `linkBack` times. */
const view = (contact: "in-reach" | "lost", linkBack: number): ThisMac => ({
  role: "view",
  name: "Studio",
  address: "studio.local",
  joinedAt: 1_000,
  contact,
  readOnly: null,
  heardAt: 2_000,
  caughtUp: 0,
  linkBack,
});

let backs = 0;
let mac: ThisMac = view("in-reach", 0);
function tell(next: ThisMac): void {
  const before = mac;
  mac = next;
  noteLink(before, next);
}

class Home {
  has: View = FIRST;
  linked = true;
  drops = 0;
  /** The link dropped and is open again, and the window has not been told. */
  untold = false;
  readonly pressed: Pressed[] = [];
  /** The presses whose request left after a drop they were made before. */
  readonly late: Pressed[] = [];
  /** The presses in the order their requests left. */
  readonly left: Pressed[] = [];
  readonly writer: SettingSave<Said>;
  /** What the window says of a press once the part of Settings it was made in is gone. */
  readonly elsewhere: string[] = [];
  private asks = 0;
  private readonly going: Ask[] = [];
  private readonly answers: { ask: Ask; no: boolean; value: unknown }[] = [];
  /** What a drop took, until the window hears that no answer comes. */
  private readonly cut: Ask[] = [];
  private readonly door = createChangeDoor();
  private readonly unfollow = this.door.follow(noteChange);
  private readonly stop: () => void;

  constructor() {
    this.writer = new SettingSave<Said>(
      () => this.request((has) => has) as Promise<Said>,
      () => {},
      undefined,
      (words) => this.elsewhere.push(words),
    );
    this.stop = this.writer.follow();
    this.writer.apply(says(FIRST));
  }

  private request(answer: Ask["answer"], change?: Ask["change"]): Promise<unknown> {
    // The link refuses a request made while it is down (docs/connection.md).
    if (!this.linked) return Promise.reject(new Error(OUT_OF_REACH));
    if (change) {
      if (change.of.drops !== this.drops) this.late.push(change.of);
      change.of.sent += 1;
      this.left.push(change.of);
    }
    return new Promise((resolve, reject) => {
      this.going.push({ id: ++this.asks, answer, resolve, reject, ...(change ? { change } : {}) });
    });
  }

  press(move: Move): void {
    if (move === "home turns b on") {
      this.has = (does[move] as (view: View) => View)(this.has);
      return;
    }
    if (move === "poll") {
      void this.writer.refresh();
      return;
    }
    const make = does[move] as (view: View) => View;
    const at = placeOf(move) as string;
    const led = move === "c on after a" ? this.first : undefined;
    const of: Pressed = { move, drops: this.drops, sent: 0 };
    this.pressed.push(of);
    const send = (answer: Ask["answer"]) =>
      this.door.send("inf:settings:cost-limit:set", [], () => {
        if (led)
          of.followed =
            led.of.made || (led.of.heard === "lost" && shows(led.of.move, this.has)) || false;
        return this.request(answer, { of, make }).catch((error: Error) => {
          of.heard = error.name === LOST_ANSWER ? "lost" : "refused";
          throw error;
        });
      });
    const whole = () => send((has) => has) as Promise<Said>;
    const draw = (said: Said) => says(make(said ?? FIRST));
    const made =
      move === "b on"
        ? this.writer.send(() => send(() => undefined), draw, at)
        : move === "add"
          ? this.writer.save(whole, undefined, at)
          : this.writer.save(whole, draw, at, led?.made);
    if (CONTROL[move] === "a") this.first = { of, made };
    void made.then((ended) => {
      of.ended = ended;
    });
  }
  /** The last press on `a`, which the one on `c` follows. */
  private first: { of: Pressed; made: Promise<boolean> } | undefined;

  steps(): Step[] {
    if (!this.linked) return [{ do: "link back" }];
    const [first] = this.going;
    const changing =
      this.going.some((ask) => ask.change) ||
      this.answers.some(({ ask }) => ask.change) ||
      // One still waits behind the reading a refusal asked for.
      (this.going.length + this.answers.length > 0 &&
        this.pressed.some(({ sent, ended }) => sent === 0 && ended === undefined));
    return [
      ...(first ? [{ do: "take" as const }] : []),
      ...(first?.change ? [{ do: "refuse" as const }] : []),
      ...this.answers.map(({ ask }) => ({ do: "answer lands" as const, ask: ask.id })),
      ...(this.drops === 0 && changing
        ? [{ do: "drop" as const }, { do: "short drop" as const }, { do: "untold drop" as const }]
        : []),
      ...(this.untold ? [{ do: "drop told" as const }] : []),
    ];
  }

  async step(step: Step): Promise<void> {
    if (step.do === "take" || step.do === "refuse") {
      const ask = this.going.shift() as Ask;
      if (step.do === "take" && ask.change) {
        this.has = ask.change.make(this.has);
        ask.change.of.made = true;
      }
      this.answers.push({ ask, no: step.do === "refuse", value: ask.answer(says(this.has)) });
    } else if (step.do === "answer lands") {
      const at = this.answers.findIndex(({ ask }) => ask.id === step.ask);
      const [landed] = this.answers.splice(at, 1);
      if (landed?.no) landed.ask.reject(new Error(REFUSAL));
      else if (landed) {
        if (landed.ask.change) landed.ask.change.of.heard = "accepted";
        landed.ask.resolve(landed.value);
      }
    } else if (step.do === "drop" || step.do === "short drop" || step.do === "untold drop") {
      this.linked = step.do === "untold drop";
      this.untold = this.linked;
      this.drops += 1;
      this.cut.push(...this.answers.splice(0).map(({ ask }) => ask), ...this.going.splice(0));
      if (step.do === "drop") {
        tell(view("lost", backs));
        this.loseCut();
      } else if (step.do === "untold drop") this.loseCut();
    } else {
      this.linked = true;
      this.untold = false;
      tell(view("in-reach", ++backs));
      this.loseCut();
    }
    await settle();
  }

  private loseCut(): void {
    for (const ask of this.cut.splice(0)) {
      const lost = new Error(GONE);
      lost.name = LOST_ANSWER;
      ask.reject(lost);
    }
  }

  /** The person opens another part of Settings, or closes it. */
  leave(): void {
    this.stop();
  }

  async close(): Promise<void> {
    this.stop();
    if (this.linked) await this.step({ do: "short drop" });
    await settle();
    this.unfollow();
    tell(view("in-reach", ++backs));
    vi.clearAllTimers();
  }
}

const field: Partial<Record<Move, "a" | "b" | "c">> = {
  "a on": "a",
  "a off": "a",
  "b on": "b",
  "c on after a": "c",
};
function shows(move: Move, shown: Said): boolean {
  const key = field[move];
  return key !== undefined && (shown ?? FIRST)[key] === (move !== "a off");
}

const said = (step: Step) => (step.ask === undefined ? step.do : `answer ${step.ask} lands`);

async function run(script: readonly Move[], path: readonly Step[], reached: Set<string>) {
  const home = new Home();
  const { writer } = home;
  let moved = 0;
  const wrong = (what: string) =>
    expect.fail(`${what}\n${script.join(" + ")}: ${path.map(said).join(", ")}`);
  const alone = (one: Pressed) =>
    home.pressed.filter(({ move }) => CONTROL[move] === CONTROL[one.move]).length === 1 &&
    !(one.move === "b on" && script.includes("home turns b on"));
  const wordsAt = (one: Pressed) => writer.state.errors?.[placeOf(one.move) as string];
  const check = () => {
    const { value, saved, saving, working } = writer.state;
    const going = home.pressed.filter(({ ended }) => ended === undefined);
    if (going.length === 0 && (saving || value !== saved)) wrong("Drawn over with none under way");
    if (
      home.left.some(
        (one, at) =>
          at > 0 && home.pressed.indexOf(one) <= home.pressed.indexOf(home.left[at - 1] as Pressed),
      )
    )
      wrong("Sent out of order");
    if (home.late[0]) wrong(`${home.late[0].move} was sent after a drop`);
    for (const one of home.pressed) {
      if (one.sent > 1) wrong(`${one.move} was sent ${one.sent} times`);
      if (one.move === "add") {
        const reads = working?.includes(ADD) ?? false;
        if (alone(one) && reads !== (one.ended === undefined)) wrong(`add reads working: ${reads}`);
        continue;
      }
      if (!alone(one) || shows(one.move, FIRST)) continue;
      if (shows(one.move, saved)) one.held = true;
      const drawn = shows(one.move, value);
      if (one.ended === false && drawn && !one.made) wrong(`${one.move} stays drawn, not made`);
      if (one.heard === "refused" && drawn) wrong(`${one.move} stays drawn, refused`);
      if (one.ended === undefined && one.heard !== "refused" && !one.held && !drawn)
        wrong(`${one.move} was taken back early`);
    }
  };
  for (const step of path) {
    if (step.do !== "move") await home.step(step);
    else {
      const move = script[moved++] as Move;
      const before = writer.state.value;
      const drops = linkNow().drops;
      home.press(move);
      const { value, errors } = writer.state;
      if (move === "add") {
        expect(value).toEqual(before);
        if (!writer.state.working?.includes(ADD)) wrong("add does not read as working");
      } else if (field[move] && !shows(move, value)) wrong(`${move} was not drawn at the press`);
      if (placeOf(move) && errors?.[placeOf(move) as string])
        wrong(`${move} still says the last words`);
      expect(linkNow().drops).toBe(drops);
      await settle();
    }
    check();
  }
  const steps = home.steps();
  const next = script[moved];
  if (home.linked && next) steps.push({ do: "move" });
  if (steps.length > 0) return { steps, home };

  // Everything has landed: a lost press that no reading answered is asked about again by itself.
  for (let round = 0; round < 3 && home.pressed.some(({ ended }) => ended === undefined); round++) {
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS);
    while (home.steps().length > 0) await home.step(home.steps()[0] as Step);
  }
  check();
  const never = home.pressed.find(({ ended }) => ended === undefined);
  if (never) wrong(`${never.move} never ended`);
  // The home's own change reaches the window with the next reading.
  if (script.includes("home turns b on")) {
    void writer.refresh();
    await settle();
    while (home.steps().length > 0) await home.step(home.steps()[0] as Step);
  }
  expect(writer.state.value, `${script.join(" + ")}: ${path.map(said).join(", ")}`).toEqual(
    says(home.has),
  );
  for (const [at, one] of home.pressed.entries()) {
    const words = wordsAt(one);
    if (words !== undefined && !writer.state.errors?.[ROW]?.includes(words))
      wrong(`The row says ${writer.state.errors?.[ROW]}, without ${one.move}'s ${words}`);
    const failed = !one.made;
    if (
      failed !== (one.ended === false) &&
      one.move !== "add" &&
      alone(one) &&
      one.heard !== "lost"
    )
      wrong(`${one.move} answered ${one.ended}`);
    const led = home.pressed.slice(0, at).findLast(({ move }) => CONTROL[move] === "a");
    if (one.sent > 0 && one.followed === false) wrong("Sent after one that was not made");
    if (!alone(one)) continue;
    if (one.move === "add" && one.heard === "lost") {
      if (!words?.includes(GONE)) wrong(`add says ${words}, lost`);
    } else if (!failed) {
      if (words !== undefined) wrong(`${one.move} was made, and says ${words}`);
    } else if (one.sent > 0 && one.heard === "refused") {
      if (!words?.includes(REFUSAL)) wrong(`${one.move} says ${words}, refused`);
    } else if (one.heard === "lost") {
      const asked = shows(one.move, home.has);
      if (words !== (asked ? undefined : m.phoneJoinUnconfirmed()))
        wrong(`${one.move} says ${words}, never made`);
    } else if (one.move === "c on after a" && led?.ended === false) {
      // The one it follows says it, at its own place.
      if (words !== undefined) wrong(`${one.move} says ${words} beside the one it follows`);
    } else if (words !== m.settingsSaveNotSent() && !words?.includes(OUT_OF_REACH))
      wrong(`${one.move} says ${words}, never sent`);
  }
  if (writer.state.errors?.[ROW] && home.pressed.every((one) => wordsAt(one) === undefined))
    wrong(`The row says ${writer.state.errors[ROW]}, and none of its controls does`);
  for (const one of home.pressed)
    reached.add(`${one.move}: ${one.sent === 0 ? "never sent" : one.heard}`);
  return { steps: [], home };
}

async function everyOrder(script: readonly Move[], reached: Set<string>): Promise<void> {
  const explore = async (path: Step[]): Promise<void> => {
    const { steps, home } = await run(script, path, reached);
    await home.close();
    for (const step of steps) await explore([...path, step]);
  };
  await explore([]);
}

beforeEach(() => {
  vi.useFakeTimers();
  tell(view("in-reach", ++backs));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a saved view's presses, in every order of their writes, answers and a drop", () => {
  it.each(MOVES)("keeps its rules from %s and any move after it", async (first) => {
    const reached = new Set<string>();
    for (const second of MOVES) await everyOrder([first, second], reached);
    if (!CONTROL[first]) return;
    for (const heard of ["accepted", "refused", "lost"])
      expect(reached).toContain(`${first}: ${heard}`);
  });

  it.each(["before", "after"] as const)(
    "says a lost press is not confirmed when its section is left %s the drop",
    async (when) => {
      const home = new Home();
      home.press("a on");
      await settle();
      if (when === "before") home.leave();
      await home.step({ do: "drop" });
      if (when === "after") home.leave();
      await settle();
      expect(home.elsewhere).toEqual([m.phoneJoinUnconfirmed()]);
      expect(home.pressed.map(({ ended }) => ended)).toEqual([false]);
      await home.close();
    },
  );
});
