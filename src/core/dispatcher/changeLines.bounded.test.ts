import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { SettingsStore } from "../storage/settingsStore";
import { CHANGE_LINE_LIMIT_MS, ChangeLines } from "./changeLines";

// Intent: outside issue #2549, "a setting change or a request to another computer that never
// answers no longer blocks every later setting change", and the rules its fix must hold:
// 1. No single change blocks the others for good: once every change ahead of one has ended,
//    was given up or had two minutes, that one has started.
// 2. A late answer never overwrites a newer choice, and one with no newer choice is saved.
// 3. A change whose call was given up before its turn never runs, and says nothing changed.
// 4. Otherwise changes start in the order asked, never beside one with time left.
//
// Bounded check: every order of 6 of the events below, on the real lines and the real
// settings store, with each rule checked after every event.

type Event = "ask" | "answer-first" | "answer-last" | "wait" | "give-up-first" | "give-up-last";
const EVENTS: readonly Event[] = [
  "ask",
  "answer-first",
  "answer-last",
  "wait",
  "give-up-first",
  "give-up-last",
];
const BOUND = 6;

type Change = {
  choice: number;
  call: AbortController;
  startedAt?: number;
  answer?: () => void;
  answered: boolean;
  /** Its call was given up while it waited. */
  dropped: boolean;
  outcome?: "saved" | "refused" | "dropped";
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const flush = async () => {
  for (let hop = 0; hop < 20; hop++) await Promise.resolve();
};

const store = new SettingsStore(freshDatabase());

async function play(events: readonly Event[], setting: string): Promise<string[]> {
  const faults: string[] = [];
  const lines = new ChangeLines(() => undefined);
  const changes: Change[] = [];
  let newest = 0;
  const started = () => changes.filter((change) => change.startedAt !== undefined);
  const running = () => started().filter((change) => !change.answered);
  const waiting = () =>
    changes.filter((change) => change.startedAt === undefined && !change.dropped);
  const outOfTime = (change: Change) =>
    change.startedAt !== undefined && Date.now() - change.startedAt >= CHANGE_LINE_LIMIT_MS;

  const ask = () => {
    const change: Change = {
      choice: changes.length + 1,
      call: new AbortController(),
      answered: false,
      dropped: false,
    };
    changes.push(change);
    lines
      .run("own", { action: "sound", signal: change.call.signal }, async () => {
        if (change.dropped) faults.push(`change ${change.choice} ran after its call was given up`);
        if (started().some((earlier) => earlier.choice > change.choice))
          faults.push(`change ${change.choice} started after a later one`);
        if (running().some((other) => !outOfTime(other)))
          faults.push(`change ${change.choice} started beside one with time left`);
        change.startedAt = Date.now();
        await new Promise<void>((resolve) => {
          change.answer = resolve;
        });
        store.setFseventsdAutoNoted(setting, change.choice);
      })
      .then(
        () => {
          change.outcome = "saved";
        },
        (error: Error) => {
          change.outcome = error.message.includes("nothing was changed") ? "dropped" : "refused";
        },
      );
  };

  for (const event of events) {
    if (event === "ask") ask();
    else if (event === "wait") await vi.advanceTimersByTimeAsync(CHANGE_LINE_LIMIT_MS);
    else {
      const from = event.startsWith("answer") ? running() : waiting();
      const change = event.endsWith("first") ? from[0] : from.at(-1);
      if (!change) continue;
      if (event.startsWith("answer")) {
        change.answered = true;
        change.answer?.();
        await flush();
        const wanted = change.choice > newest ? "saved" : "refused";
        if (change.outcome !== wanted)
          faults.push(`change ${change.choice} was ${change.outcome}, not ${wanted}`);
        newest = Math.max(newest, change.choice);
      } else {
        change.dropped = true;
        change.call.abort();
      }
    }
    await flush();
    const saved = store.fseventsdAutoNoted(setting) ?? 0;
    if (saved !== newest) faults.push(`${saved} is saved where ${newest} was chosen last`);
    for (const change of changes) {
      if (change.dropped && change.outcome !== "dropped")
        faults.push(`change ${change.choice} was not told it was dropped`);
      const ahead = changes.filter((earlier) => earlier.choice < change.choice);
      if (
        !change.dropped &&
        change.startedAt === undefined &&
        ahead.every((earlier) => earlier.dropped || earlier.answered || outOfTime(earlier))
      )
        faults.push(`change ${change.choice} is still held`);
    }
  }
  vi.clearAllTimers();
  return faults;
}

function* orders(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const order of orders(length - 1)) for (const event of EVENTS) yield [...order, event];
}

it(`holds the rules of the change line in every order of ${BOUND} events`, async () => {
  const broken: string[] = [];
  let played = 0;
  for (const order of orders(BOUND)) {
    // Nothing happens before a change is asked, so an order starts with one.
    if (order[0] !== "ask") continue;
    played += 1;
    const faults = await play(order, `order-${played}`);
    if (faults.length > 0) broken.push(`${order.join(", ")}: ${[...new Set(faults)].join("; ")}`);
    if (broken.length >= 5) break;
  }
  expect(broken).toEqual([]);
  expect(played).toBe(6 ** (BOUND - 1));
}, 60_000);
