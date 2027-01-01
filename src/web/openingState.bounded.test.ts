import { describe, expect, it } from "vitest";
import {
  afterEvent,
  type OpeningHappening,
  type OpeningState,
  openingAt,
  openingView,
} from "./openingState";
import { openingWords } from "./openingWords";

/**
 * The opening screen of a paired browser, from the captain's ask for a proper
 * loading state in place of a black screen and its approved plan: until the
 * window can be read the screen always says something, and once it can be,
 * nothing covers it but the page's last words.
 *
 * A bounded check: every order of up to five of the events below runs through
 * the real `afterEvent`, `openingView` and `openingWords`. What is expected is
 * kept beside each order from the events alone.
 */

const FILES = new Map([
  ["/web/bridge.js", 400_000],
  ["/assets/index.js", 1_300_000],
  ["/assets/index.css", 300_000],
]);

type Step = OpeningHappening | { t: "wait" } | { t: "sleep" };
const STEPS: readonly Step[] = [
  { t: "arrived", path: "/web/bridge.js" },
  { t: "arrived", path: "/assets/index.js" },
  { t: "arrived", path: "/assets/index.css" },
  { t: "failed" },
  { t: "contact", contact: "reaching" },
  { t: "contact", contact: "in-reach" },
  { t: "control-off" },
  { t: "offline" },
  { t: "online" },
  { t: "heard" },
  { t: "missed" },
  { t: "pressed" },
  { t: "says", words: "Pairing this browser…" },
  { t: "asks" },
  { t: "ends", words: "This browser is not paired." },
  { t: "readable" },
  /** Four seconds pass with the page awake. */
  { t: "wait" },
  /** The page sleeps for a minute, as a phone's does behind another app. */
  { t: "sleep" },
];
const LONGEST = 5;

type Expected = {
  readable: boolean;
  ended: boolean;
  asks: boolean;
  /** The bridge works on the link. */
  says: boolean;
  /** The bridge ran, so the page needs no fresh start unless a part failed. */
  spoke: boolean;
  controlOff: boolean;
  styled: boolean;
  arrived: number;
  failed: boolean;
  /** Awake ms with nothing but waiting, a press or a missed answer. */
  quiet: number;
};

function run(state: OpeningState, step: Step): OpeningState {
  if (step.t === "sleep") return afterEvent(state, { t: "tick", at: state.now + 60_000 });
  if (step.t !== "wait") return afterEvent(state, { ...step, at: state.now + 1 });
  let next = state;
  for (let second = 0; second < 4; second++)
    next = afterEvent(next, { t: "tick", at: next.now + 1_000 });
  return next;
}

function expectedAfter(before: Expected, step: Step, path: readonly Step[]): Expected {
  const quietly = ["wait", "sleep", "pressed", "missed"].includes(step.t);
  return {
    readable: before.readable || step.t === "readable",
    ended: before.ended || step.t === "ends",
    asks: step.t === "asks" || (before.asks && step.t !== "says"),
    says:
      step.t === "says" || (before.says && !["asks", "contact", "control-off"].includes(step.t)),
    spoke: before.spoke || ["says", "asks", "contact", "control-off"].includes(step.t),
    styled: before.styled || (step.t === "arrived" && step.path === "/assets/index.css"),
    controlOff:
      step.t === "control-off" ||
      (before.controlOff && !(step.t === "contact" && step.contact === "in-reach")),
    arrived: [...FILES]
      .filter(([file]) =>
        [...path, step].some((past) => past.t === "arrived" && past.path === file),
      )
      .reduce((sum, [, bytes]) => sum + bytes, 0),
    failed: before.failed || step.t === "failed",
    quiet: quietly ? before.quiet + (step.t === "wait" ? 4_000 : 0) : 0,
  };
}

const isLost = (state: OpeningState) =>
  ["away", "part-missing"].includes(openingView(state)?.say ?? "");

/** What is wrong with the screen here, or null. */
function wrong(state: OpeningState, is: Expected, last: Step, wasLost: boolean): string | null {
  const view = openingView(state);
  const stands = is.readable && is.styled;
  if (state.startsOver !== "no") {
    if (stands || is.ended) return "a fresh page would take away what can be read";
    if (is.says || is.asks) return "a fresh page would lose the link's code";
    if (is.spoke && !is.failed) return "a page that runs would start over";
  }
  if (is.ended)
    return view?.say === "words" && view.words === "This browser is not paired."
      ? null
      : "the last words went";
  if (stands) return view === null ? null : "the screen covers a window that can be read";
  if (view === null) return "the screen left before the window can be read";
  if ((view.say === "form") !== is.asks) return "the form is there exactly while it is asked for";
  if (view.say === "form") return null;
  if (openingWords(view, null, false).line.trim() === "") return "the screen says nothing";
  if (view.say === "downloading" && (view.bytes !== is.arrived || view.of !== 2_000_000))
    return "the count is not what arrived";
  const lost = isLost(state);
  if (last.t === "pressed" && "trying" in view && !view.trying) return "a press goes unanswered";
  if (is.quiet >= 10_000 && !is.controlOff && !lost) return "ten silent seconds go unsaid";
  if (is.failed && !lost) return "a part that did not arrive goes unsaid";
  if (last.t === "contact" && last.contact === "in-reach" && !is.failed && lost)
    return "a computer that answered is still out of reach";
  if (last.t === "sleep" && lost && !wasLost)
    return "a page that slept calls the computer out of reach";
  return null;
}

describe("the opening screen", () => {
  it("says something in every order of events until the window can be read, and covers it never after", () => {
    const start = openingAt(0, FILES);
    let orders = 0;
    const found: string[] = [];
    const walk = (state: OpeningState, is: Expected, path: readonly Step[]) => {
      if (path.length === LONGEST || found.length > 0) return;
      for (const step of STEPS) {
        const next = run(state, step);
        const expected = expectedAfter(is, step, path);
        orders++;
        const problem = wrong(next, expected, step, isLost(state));
        if (problem) found.push(`${problem}: ${JSON.stringify([...path, step])}`);
        walk(next, expected, [...path, step]);
      }
    };
    const nothing: Expected = {
      readable: false,
      ended: false,
      asks: false,
      says: false,
      spoke: false,
      styled: false,
      controlOff: false,
      arrived: 0,
      failed: false,
      quiet: 0,
    };
    expect(openingView(start)).toEqual({ say: "reaching" });
    walk(start, nothing, []);
    expect(found).toEqual([]);
    // 18 + 18² + 18³ + 18⁴ + 18⁵
    expect(orders).toBe(2_000_718);
  });

  it("starts the page over only for a failed part or a page that never ran, once the computer answers", () => {
    const startsOver = (...steps: Step[]) => steps.reduce(run, openingAt(0, FILES)).startsOver;
    expect(startsOver({ t: "failed" }, { t: "heard" })).toBe("no");
    expect(startsOver({ t: "failed" }, { t: "pressed" }, { t: "heard" })).toBe("now");
    expect(startsOver({ t: "failed" }, { t: "missed" }, { t: "heard" })).toBe("now");
    expect(startsOver({ t: "pressed" }, { t: "heard" })).toBe("now");
  });
});
