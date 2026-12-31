import { FIRSTMATE_SESSION_ID } from "@shared/firstmateSession";
import { describe, expect, it } from "vitest";
import { startHomeAwake } from "./homeAwake";
import type { AwakePort } from "./stayAwake";

/**
 * Formal verification, bounded check (INF-14680; the captain chose to "also
 * hold while background runs continue"): on the home, plugged in and with no
 * standing direction, this computer holds exactly while a crewmate works on
 * it - in a turn, in a command its shell left running, or in a background
 * task its client runs. Another computer's work never holds this one, nor
 * does a command the first mate left running.
 *
 * Every sequence of `BOUND` starts and ends of those kinds of work runs on
 * the real `startHomeAwake`, compared after every step with what is still
 * running by the events alone.
 */
const MINI = "875ece86-3e09-4c54-a108-15fafad9b31b";
const KINDS = [
  "turn here",
  "turn there",
  "shell run here",
  "first mate's run here",
  "client run here",
  "client run there",
] as const;
type Kind = (typeof KINDS)[number];
const HOLDS_HERE: ReadonlySet<Kind> = new Set(["turn here", "shell run here", "client run here"]);
const BOUND = 5;

function home() {
  let holds = 0;
  const port: AwakePort = {
    can: () => true,
    start: () => {
      holds += 1;
      return true;
    },
    stop: () => {
      holds -= 1;
    },
    power: () => "plugged",
    onPower: () => () => {},
  };
  const running = new Set<Kind>();
  const when = <T>(kind: Kind, value: T) => (running.has(kind) ? [value] : []);
  let taskWritten = () => {};
  let closed = false;
  const awake = startHomeAwake({
    host: { awake: port },
    tasks: {
      workingDevices: () => {
        if (closed) throw new Error("The database connection is not open");
        return [...when("turn here", null), ...when("turn there", MINI)];
      },
      onChange: (listener) => {
        taskWritten = listener;
        return () => {};
      },
    },
    jobs: {
      runningByOwner: () =>
        new Map(
          [
            ...when("shell run here", "task-hull"),
            ...when("first mate's run here", FIRSTMATE_SESSION_ID),
          ].map((owner) => [owner, 1]),
        ),
    },
    crew: {
      clientWorkDevices: () => [
        ...when("client run here", null),
        ...when("client run there", MINI),
      ],
    },
    models: {
      allowsUse: () => true,
      decide: async () => {
        throw new Error("No standing direction, so nothing is asked.");
      },
    },
    directions: { every: () => [] },
    work: { inReach: () => false, ask: async () => undefined, version: () => undefined } as never,
    nameOf: (id) => id ?? "this computer",
    changed: () => {},
  });
  return {
    running,
    holds: () => holds,
    move: (kind: Kind) => {
      if (!running.delete(kind)) running.add(kind);
      if (kind.startsWith("turn")) taskWritten();
      else awake.backgroundMoved();
    },
    /** A quit: the hold stops, then the task record closes. */
    quit: () => {
      awake.stop();
      closed = true;
    },
  };
}

describe("the home holds exactly while a crewmate works on it", () => {
  it(`in every order of ${BOUND} starts and ends of turns and background runs`, () => {
    let cases = 0;
    let broken: string | undefined;
    const walk = (events: Kind[]) => {
      if (events.length < BOUND) {
        for (const kind of KINDS) walk([...events, kind]);
        return;
      }
      cases += 1;
      const at = home();
      for (const [step, kind] of events.entries()) {
        at.move(kind);
        const want = [...at.running].some((each) => HOLDS_HERE.has(each)) ? 1 : 0;
        if (at.holds() !== want)
          broken ??= `${events.slice(0, step + 1).join(", ")}: ${at.holds()} holds, not ${want}`;
      }
      at.quit();
      if (at.holds() !== 0) broken ??= `${events.join(", ")}, then quit: still held`;
      // A run the quit ends tells of it once the record is closed, and nothing reads it.
      at.move("shell run here");
      if (at.holds() !== 0)
        broken ??= `${events.join(", ")}, then quit and a run's end: held again`;
    };
    walk([]);
    expect(broken).toBeUndefined();
    expect(cases).toBe(KINDS.length ** BOUND);
  });
});
