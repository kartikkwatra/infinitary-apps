import { agoStep } from "./ago";
import { HERE, PLACE_SAID } from "./deviceNames";
import { formatList } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";
import { englishOf, type Said, type SaidPart, said, saidPart, wordedLine } from "./i18n/said.ts";
import type { RoomStart } from "./placement";
import type { RecordBarNext } from "./recordBarRule.ts";
import { ITS_SANDBOX } from "./runsIn";
import type { ComputerMoveView } from "./tasks";

/** The next slot's words, in the process's language. */
export const RECORD_NEXT_LABELS: Readonly<Record<RecordBarNext, string>> = {
  get start() {
    return m.recordStart();
  },
  get "reopen-plan"() {
    return m.recordReopenPlan();
  },
  get "try-again"() {
    return m.recordTryAgain();
  },
  get starting() {
    return m.recordStarting();
  },
  get "start-anyway"() {
    return m.recordStartNow();
  },
  get "start-again"() {
    return m.recordStartAgain();
  },
  get continue() {
    return m.recordContinue();
  },
  get "show-card"() {
    return m.recordShowCard();
  },
  get "answer-done"() {
    return m.cardAnswerDone();
  },
};

const START_ANYWAY_ASK: Readonly<Record<RoomStart["short"], (at: { computer: string }) => string>> =
  {
    critical: m.taskStartAnywayCritical,
    warning: m.taskStartAnywayWarning,
    memory: m.taskStartAnywayMemory,
    processor: m.taskStartAnywayProcessor,
  };

/**
 * What Start says on a plan the captain saved, in the process's language:
 * the button, what it does, the board's ask before it and its line after, and
 * why such a plan is not queued.
 */
export const REOPEN_PLAN_WORDS = {
  get label() {
    return m.recordReopenPlan();
  },
  get detail() {
    return m.taskReopenPlanDetail();
  },
  ask: (key: string) => m.taskReopenPlanAsk({ key }),
  done: (key: string) => m.taskReopenPlanDone({ key }),
  get first() {
    return m.taskReopenPlanFirst();
  },
};

/** What Start now asks once on a task that waits for room: the computer it starts on, and what that computer is short of. */
export function startAnywayAsk({ computer, short }: RoomStart): string {
  return START_ANYWAY_ASK[short]({ computer });
}

/**
 * The record's Move to a computer (docs/helper.md, "Moving a started task"),
 * in the process's language: the button that opens its picker, the picker's
 * own words and buttons, and the buttons a waiting move offers.
 */
export const MOVE_LABELS = {
  get open() {
    return m.recordMoveOpen();
  },
  get to() {
    return m.recordMoveTo();
  },
  get move() {
    return m.recordMoveConfirm();
  },
  get cancel() {
    return m.recordDropCancel();
  },
  get cancelMove() {
    return m.recordMoveCancel();
  },
  /** Moves a task off a computer out of reach, leaving what only that computer holds behind. */
  get moveWithout() {
    return m.recordMoveWithout();
  },
};

/** Why a computer out of reach cannot take or give up a task now. */
export function moveOutOfReachSaid(computer: string): SaidPart {
  return saidPart("recordMoveOutOfReach", { computer });
}

/** `moveOutOfReachSaid` in English, for the words the first mate reads. */
export function moveOutOfReach(computer: string): string {
  return englishOf(moveOutOfReachSaid(computer));
}

/** How long ago `at` was, in words that need no time zone: "3 hours ago". */
function agoSaid(at: number, now: number): SaidPart {
  const step = agoStep(at, now);
  return "count" in step ? saidPart(step.name, { count: step.count }) : saidPart(step.name);
}

/** `agoSaid` in English, for the words the first mate reads. */
export function agoWords(at: number, now: number): string {
  return englishOf(agoSaid(at, now));
}

/**
 * What stays behind on a computer out of reach when a task moves off it now
 * (docs/helper.md, "Moving a task off a computer that is out of reach"):
 * everything after the commit the first mate's computer holds, said before
 * the move.
 */
export function leftBehindSaid(
  computer: string,
  head: string,
  brought: { at: number; now: number } | undefined,
): Said {
  const commit = head.slice(0, 7);
  return brought
    ? said("recordMoveLeavesBehindSince", {
        commit,
        computer,
        home: PLACE_SAID.this,
        ago: agoSaid(brought.at, brought.now),
      })
    : said("recordMoveLeavesBehind", { commit, computer });
}

/**
 * A destination's name on its button in the picker. `home` is the first
 * mate's computer's name in a window that controls it from another one, and
 * null in that computer's own window, which says this computer.
 */
export function moveDestinationName(name: string, home: string | null): string {
  return name === HERE.this ? (home ?? m.recordMoveThisComputer()) : name;
}

/**
 * Where a move stands, beside its buttons, as the first mate's computer says
 * it of itself; a window that controls it names it instead (`hereAs`).
 */
export function computerMoveLine(move: ComputerMoveView): string {
  if (move.cancelling)
    return move.from === HERE.this
      ? m.recordMoveCancellingHere()
      : m.recordMoveCancelling({ computer: move.from });
  const computer = (name: string) =>
    name === HERE.this ? m.placeThisComputer() : m.recordMoveNamedComputer({ computer: name });
  const to = computer(move.to);
  const line =
    move.state === "retiring"
      ? move.from === ITS_SANDBOX
        ? m.recordMoveRetiringSandbox({ to })
        : m.recordMoveRetiring({ to, from: computer(move.from) })
      : move.state === "moving"
        ? m.recordMoveCrossing({ to })
        : move.waitingFor.length
          ? m.recordMoveWaits({ to, waits: formatList(waitingWords(move)) })
          : m.recordMoveStarts({ to });
  const messages =
    move.messages === "wait"
      ? m.recordMoveMessagesWait()
      : move.messages === "reach" && move.state === "waiting" && move.waitingFor.length
        ? m.recordMoveKeepsWorking()
        : undefined;
  const problem = move.problem && wordedLine({ text: move.problem, said: move.problemSaid });
  return [line, messages, problem && m.recordMoveLastTry({ problem })].filter(Boolean).join(" ");
}

/** What the move waits for, each by its fact; a home from before the facts sends English alone. */
function waitingWords(move: ComputerMoveView): string[] {
  return move.waitingFor.map((text, at) => wordedLine({ text, said: move.waitingForSaid?.[at] }));
}
