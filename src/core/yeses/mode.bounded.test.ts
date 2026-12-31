import { REVIEW_VERDICTS, type ReviewVerdict } from "@shared/actionGate";
import { APPROVAL_MODES } from "@shared/approvalMode";
import { describe, expect, it } from "vitest";
import {
  type ActionWrite,
  type ApiWrite,
  cover,
  coverReviewed,
  type OutsideCaller,
} from "./outsideYeses";

/**
 * Bounded check of the crew's mode inside the one consent check (part 6 of
 * the approved plan for one consent model, INF-8232; the captain's pick:
 * "the mode works inside the one check; one card per write").
 *
 * R9: under Ask first, no outside change or send goes without the
 *     captain's click on it, except a shipping task's write to its own
 *     project; the card it asks on offers Only this time alone.
 * Step 3: reads run in every mode; under Automatic review the reviewer
 *     reads a crewmate's change or send before any yes is read, at most
 *     once, its block asks and its hard-deny refuses; Full access answers
 *     as it did before the mode.
 *
 * Expected answers are worked out from the plan's order. Where the plan
 * says the mode leaves an answer alone, the expected answer is the same
 * write's answer under Full access, which cover.bounded.test.ts owns.
 */

const EFFECTS = ["reads", "changes", "sends"] as const;
const BOOLS = [false, true] as const;
const TYPED = ["always", "group", "place-asks", "place", "task"] as const;

/** Every caller of an action call: the first mate, a panel, and a crewmate, a reader's or an answer task's in each mode. */
const CALLERS: OutsideCaller[] = [
  { kind: "firstmate" },
  { kind: "panel" },
  ...APPROVAL_MODES.flatMap((mode) =>
    BOOLS.map(
      (reader): OutsideCaller => ({
        kind: "task",
        taskId: "t-1",
        reader,
        mode,
      }),
    ),
  ),
  ...APPROVAL_MODES.map(
    (mode): OutsideCaller => ({ kind: "task", taskId: "t-1", reader: false, mode, answers: true }),
  ),
];

/** A reviewer that counts its readings and notes whether a yes was read before it. */
function reviewer(verdict: ReviewVerdict, read: string[]) {
  const asked: { before: string[] }[] = [];
  return {
    asked,
    review: async () => {
      asked.push({ before: [...read] });
      return verdict;
    },
  };
}

function actionWrite(
  effect: (typeof EFFECTS)[number],
  passesOn: boolean,
  held: Record<(typeof TYPED)[number], boolean>,
  read: string[],
): ActionWrite {
  const seen = (name: string, holds: boolean) => {
    read.push(name);
    return holds;
  };
  return {
    kind: "action",
    effect,
    passesOn,
    yeses: {
      rule: () => seen("always", held.always),
      group: () => seen("group", held.group),
      placeAsks: () => seen("place-asks", held["place-asks"]),
      place: () => seen("place", held.place),
      task: () => seen("task", held.task),
    },
  };
}

describe("the crew's mode for an action call", () => {
  it("R9 and step 3: Ask first asks once with no yes read, the reviewer reads first, and reads and Full access are unchanged", async () => {
    let cases = 0;
    for (const caller of CALLERS)
      for (const effect of EFFECTS)
        for (const passesOn of BOOLS)
          for (const verdict of REVIEW_VERDICTS)
            for (const held of heldSets()) {
              const read: string[] = [];
              const { asked, review } = reviewer(verdict, read);
              const answer = await coverReviewed(
                actionWrite(effect, passesOn, held, read),
                caller,
                review,
              );
              const full = cover(
                actionWrite(effect, passesOn, held, []),
                caller.kind === "task" ? { ...caller, mode: "full" } : caller,
              );
              cases++;
              const label = JSON.stringify({
                caller,
                effect,
                passesOn,
                verdict,
                held,
              });
              const crewmate = caller.kind === "task" && !caller.reader;
              const mode = caller.kind === "task" ? caller.mode : "full";
              const write = effect !== "reads";

              if (!crewmate || !write || mode === "full") {
                // Reads, the first mate, a panel, a reader and Full access answer as before.
                expect(answer, label).toEqual(full);
                expect(asked, label).toEqual([]);
                continue;
              }
              if (mode === "ask") {
                // R9: the click alone, on Only this time; no yes was read and no model screen places it.
                expect(answer, label).toEqual({
                  asks: true,
                  screen: false,
                  once: true,
                });
                expect(read, label).toEqual([]);
                expect(asked, label).toEqual([]);
                continue;
              }
              // Automatic review: asked once, before any yes was read.
              expect(asked, label).toEqual([{ before: [] }]);
              if (verdict === "allow") expect(answer, label).toEqual(full);
              else if (verdict === "hard-deny")
                expect(answer, label).toEqual({ refused: "hard-deny" });
              else {
                expect(answer, label).toEqual({
                  asks: true,
                  screen: false,
                  review: verdict,
                });
                expect(read, label).toEqual([]);
              }
            }
    expect(cases).toBe(11 * 3 * 2 * 6 * 32);
  });

  it("step 3: the answer that cannot wait for the reviewer treats it as giving no answer, so the write asks", () => {
    const read: string[] = [];
    const held = {
      always: true,
      group: false,
      "place-asks": false,
      place: false,
      task: false,
    };
    const answer = cover(actionWrite("changes", false, held, read), {
      kind: "task",
      taskId: "t-1",
      reader: false,
      mode: "auto",
    });
    expect(answer).toEqual({ asks: true, screen: false, review: "failed" });
    expect(read).toEqual([]);
  });

  it("step 3: a reviewer that throws gave no answer, so the write asks", async () => {
    const held = {
      always: true,
      group: false,
      "place-asks": false,
      place: false,
      task: false,
    };
    const answer = await coverReviewed(
      actionWrite("sends", false, held, []),
      { kind: "task", taskId: "t-1", reader: false, mode: "auto" },
      async () => {
        throw new Error("the decision model could not be reached");
      },
    );
    expect(answer).toEqual({ asks: true, screen: false, review: "failed" });
  });
});

function heldSets() {
  return BOOLS.flatMap((always) =>
    BOOLS.flatMap((group) =>
      BOOLS.flatMap((placeAsks) =>
        BOOLS.flatMap((place) =>
          BOOLS.map((task) => ({
            always,
            group,
            "place-asks": placeAsks,
            place,
            task,
          })),
        ),
      ),
    ),
  );
}

const SIGN_INS: ApiWrite["signIn"][] = [
  { via: "project" },
  { via: "account" },
  { via: "connection", name: "GitHub" },
];
const STANDING = {
  card: "card-standing",
  words: "reply to the issue thanking them",
};
const GATE_YES = {
  card: "card-gate",
  words: "Yes, run that once",
  gate: true as const,
};
/** No named yes, one that still stands, one that no longer does, and one the action gate kept. */
const ALLOWANCES = [undefined, STANDING.card, "card-gone", GATE_YES.card] as const;

function apiWrite(
  signIn: ApiWrite["signIn"],
  own: boolean,
  runStart: boolean,
  allowance: string | undefined,
  connection: string | undefined,
  read: string[],
): ApiWrite {
  return {
    kind: "api",
    signIn,
    own,
    runStart: () => runStart,
    ...(allowance ? { allowance } : {}),
    standing: (_task, named) => {
      read.push(named);
      return named === STANDING.card ? STANDING : named === GATE_YES.card ? GATE_YES : undefined;
    },
    ...(connection ? { connection: () => connection } : {}),
  };
}

describe("the crew's mode for an API write", () => {
  it("R9 and step 3: under Ask first only its own project's write goes, and the reviewer reads a yes in words first", async () => {
    let cases = 0;
    for (const mode of APPROVAL_MODES)
      for (const signIn of SIGN_INS)
        for (const own of BOOLS)
          for (const runStart of own ? BOOLS : [false])
            for (const reader of BOOLS)
              for (const answers of BOOLS)
                for (const sideEffect of BOOLS)
                  for (const allowance of ALLOWANCES)
                    for (const connection of [undefined, "c-github"])
                      for (const verdict of REVIEW_VERDICTS) {
                        const caller = (m: typeof mode): OutsideCaller => ({
                          kind: "task",
                          taskId: "t-1",
                          reader,
                          mode: m,
                          answers,
                          sideEffect,
                          project: true,
                        });
                        const read: string[] = [];
                        const { asked, review } = reviewer(verdict, read);
                        const answer = await coverReviewed(
                          apiWrite(signIn, own, runStart, allowance, connection, read),
                          caller(mode),
                          review,
                        );
                        const full = cover(
                          apiWrite(signIn, own, runStart, allowance, connection, []),
                          caller("full"),
                        );
                        cases++;
                        const label = JSON.stringify({
                          mode,
                          signIn,
                          own,
                          runStart,
                          reader,
                          answers,
                          sideEffect,
                          allowance,
                          connection,
                          verdict,
                        });

                        // A shipping task's write to its own project goes in every mode.
                        const project = signIn.via === "project";
                        const heldOnOwn = (answers || sideEffect) && !runStart;
                        if (!reader && project && own && !heldOnOwn) {
                          expect(answer, label).toEqual({
                            goes: "own-project",
                          });
                          expect(asked, label).toEqual([]);
                          continue;
                        }
                        if (mode === "full" || reader) {
                          expect(answer, label).toEqual(full);
                          expect(asked, label).toEqual([]);
                          continue;
                        }
                        // The write would ask the captain through this connection's write action.
                        const through = connection ? { through: connection } : {};
                        if (mode === "ask") {
                          // R9: no yes in words is read or passes; it asks once, on Only this time.
                          expect(answer, label).toMatchObject({
                            asks: true,
                            once: true,
                            keep: { soft: false },
                            ...through,
                          });
                          // R10: Ask first is the reason, on its own project too, never that the task only answers.
                          expect(answer, label).not.toHaveProperty("onlyAnswers");
                          if (allowance === undefined)
                            expect("passedNothing" in answer, label).toBe(false);
                          else
                            expect(answer, label).toMatchObject({
                              passedNothing: allowance,
                            });
                          expect(read, label).toEqual([]);
                          expect(asked, label).toEqual([]);
                          continue;
                        }
                        // Automatic review: the reviewer reads only a write a standing yes in words would let go.
                        if (!("goes" in full)) {
                          // A task told to change nothing has no yes in words for the reviewer to read here,
                          // so with no connection to ask it later, its verdict is unknown and the answer
                          // names "only answers" as the reason only for a write the reviewer never reads.
                          const { onlyAnswers, ...rest } = { onlyAnswers: undefined, ...full };
                          const known = (project && own) || connection !== undefined;
                          expect(answer, label).toEqual(
                            onlyAnswers && known ? { ...rest, onlyAnswers } : rest,
                          );
                          expect(asked, label).toEqual([]);
                          continue;
                        }
                        expect(full, label).toEqual({
                          goes: "words",
                          yes: STANDING,
                        });
                        expect(asked, label).toEqual([{ before: [STANDING.card] }]);
                        if (verdict === "allow") expect(answer, label).toEqual(full);
                        else if (verdict === "hard-deny")
                          expect(answer, label).toEqual({
                            refused: "hard-deny",
                          });
                        else
                          expect(answer, label).toMatchObject({
                            asks: true,
                            keep: { soft: true },
                            passedNothing: STANDING.card,
                            review: verdict,
                            ...through,
                          });
                      }
    expect(cases).toBe(3 * 3 * 3 * 2 * 2 * 2 * 4 * 2 * 6);
  });
});
