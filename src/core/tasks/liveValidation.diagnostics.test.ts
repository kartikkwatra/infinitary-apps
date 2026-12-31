import {
  acceptedValidation,
  type KeptValidationInput,
  type LiveValidation,
  type ValidationScenario,
  validationAssignment,
} from "@shared/liveValidation";
import type { ReviewFinding } from "@shared/rigor";
import { describe, expect, it } from "vitest";
import {
  decideValidation,
  earlyPublication,
  recordValidation,
  StaleValidationDecisionError,
  validationCodeClearance,
} from "./liveValidation";

// INF-8125's goal: "Allow a narrowly reviewed diagnostic to gather evidence for an open review
// finding without clearing that finding, weakening consent or allowing a merge." Its case was a
// repaired phone test whose review kept a finding asking for a run against a misplaced fold.
const head = "a".repeat(40);
const scenario: ValidationScenario = {
  id: "phone-same-body",
  source: "This applies on the Mac and the phone.",
  importance: "required",
  action: "Run the phone card journey with the plan's opening sentence, step and fold.",
  expected: "The opening sentence, step and fold run top to bottom.",
  adverse: "The fold sits above the step.",
  environment: "Phone checks on the project's own runner.",
  signal: "The phone run's conclusion and pictures.",
  boundary: "Phone app card rendering",
};
const ctx = { head, deviceId: null, at: 1 };
// d:d-xwyyf7's words: a short-lived branch that only runs the project's own checks needs no ask.
const yes = {
  card: "d:check-branches",
  at: 2,
  revision: 1,
  words: "A short-lived branch that only runs this project's own checks is pushed without asking",
};
const kept = { ...ctx, allowances: [yes] };
const foldFinding: ReviewFinding = {
  id: "prove-repaired-fold-assertion",
  severity: "warning",
  file: "ios/PhoneJourney+CardQuestions.swift",
  line: 138,
  text: "Record the revised test failing with the fold moved above the step.",
  action: "auto-fix",
};
const breakPush = {
  kind: "effect" as const,
  id: "fold-break-push",
  head,
  scenario: scenario.id,
  action: "Push the diag/plan-fold-break branch, which moves the fold above the step",
  destination: "The project's own repository, branch diag/plan-fold-break",
  audience: "The repository's collaborators",
  visibility: "others" as const,
  persistent: true,
  purpose: "Show the revised order assertion failing",
  lastingEffects: "A branch that exists until deleted",
  cleanup: "Delete the branch once the failing log is kept",
  access: "The app's git sign-in",
  preChange: false,
  prerequisitePublication: false,
  diagnosticFor: foldFinding.id,
};
const { diagnosticFor: _for, ...ordinaryPush } = breakPush;

const planned = () =>
  recordValidation(
    undefined,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "The captain asked for the plan chart after the plan's words.",
      scenarios: [scenario],
    },
    ctx,
  );
const ran = (state: LiveValidation, id = "proof") =>
  recordValidation(
    state,
    {
      kind: "run",
      id,
      head,
      scenarioRevision: state.scenarioRevision,
      completion: "complete",
      verdict: "go",
      reason: "The phone run passed.",
      observations: [
        {
          scenario: scenario.id,
          result: "pass",
          live: true,
          actual: "The opening sentence, step and fold ran top to bottom.",
          evidence: ["picture"],
          standIns: [],
          unproven: [],
          attempted: [],
        },
      ],
      evidence: [
        {
          id: "picture",
          description: "The phone card in order",
          file: "phone-after.png",
          digest: "c".repeat(64),
          bytes: 1024,
        },
      ],
    },
    ctx,
  );
const reviewed = (
  state: LiveValidation,
  overrides: Partial<Extract<KeptValidationInput, { kind: "review" }>> = {},
) => {
  const assignment = validationAssignment(state, head);
  return recordValidation(
    state,
    {
      kind: "review",
      head,
      revision: assignment.revision,
      code: "findings",
      findings: [foldFinding],
      coverage: "complete",
      coverageReason: "The scenario covers the phone order.",
      effects: assignment.effects,
      omitted: [],
      verdict: state.runs.at(-1)?.verdict ?? "inconclusive",
      reason: "The repaired test has no recorded failure against a misplaced fold.",
      ...overrides,
    },
    { ...ctx, reviewer: "reviewer", assignment },
  );
};
const requested = (
  state: LiveValidation,
  request: typeof ordinaryPush & { diagnosticFor?: string; allowance?: string },
  at: Parameters<typeof recordValidation>[2] = kept,
) => recordValidation(state, { kind: "request", request }, at);
const start = (id: string) =>
  ({ kind: "effect-state", request: id, state: "started", evidence: "Begin." }) as const;

describe("INF-8125: a diagnostic for an open finding", () => {
  it("starts under its kept yes while the finding and the code stay uncleared", () => {
    const open = reviewed(ran(planned()));
    const asked = requested(open, { ...breakPush, allowance: yes.card });
    const cleared = reviewed(asked);
    const started = recordValidation(cleared, start(breakPush.id), kept);
    expect(started.permissions[0]).toMatchObject({ state: "started", yes: yes.card });
    expect(started.reviews.at(-1)).toMatchObject({ code: "findings", findings: [foldFinding] });
    expect(validationCodeClearance(started, head)).toBeUndefined();
    expect(acceptedValidation(started, head)).toMatchObject({ ready: false, by: "crewmate" });
  });

  it("clears no other effect under code findings, and no diagnostic past its finding", () => {
    const open = reviewed(planned());
    const plain = requested(open, { ...ordinaryPush, id: "plain-push", allowance: yes.card });
    expect(() => recordValidation(reviewed(plain), start("plain-push"), kept)).toThrow(
      "clear this exact action",
    );
    expect(() =>
      requested(open, { ...breakPush, diagnosticFor: "no-such-finding", allowance: yes.card }),
    ).toThrow("holds no such finding no-such-finding");
    const noted = reviewed(planned(), {
      findings: [
        { ...foldFinding, severity: "info", action: "no-op" },
        { ...foldFinding, id: "x" },
      ],
    });
    expect(() => requested(noted, { ...breakPush, allowance: yes.card })).toThrow(
      "keeps prove-repaired-fold-assertion as a note that blocks nothing",
    );
    expect(() => requested(open, { ...breakPush, prerequisitePublication: true }, ctx)).toThrow(
      "never publishes the change",
    );
    const asked = requested(open, { ...breakPush, allowance: yes.card });
    const answered = reviewed(asked, { findings: [{ ...foldFinding, id: "another-finding" }] });
    expect(() => recordValidation(answered, start(breakPush.id), kept)).toThrow(
      "clear this exact action",
    );
    const resolved = reviewed(asked, { code: "clear", findings: [], effects: [] });
    expect(() => recordValidation(resolved, start(breakPush.id), kept)).toThrow(
      "clear this exact action",
    );
  });

  it("asks the captain on a card, and a click after the finding left the review is stale", () => {
    const open = reviewed(planned());
    const cleared = reviewed(requested(open, breakPush, ctx));
    const bound = recordValidation(
      cleared,
      { kind: "decision", request: breakPush.id, card: "ask", action: "yes" },
      { ...ctx, decision: { offer: "offer" } },
    );
    const click = { card: "ask", offer: "offer", action: "yes", label: "Push it", head, at: 3 };
    const approved = decideValidation(bound, click);
    expect(approved.permissions[0]?.state).toBe("approved");
    expect(recordValidation(approved, start(breakPush.id), ctx).permissions[0]?.state).toBe(
      "started",
    );
    const answered = reviewed(bound, { findings: [{ ...foldFinding, id: "another-finding" }] });
    expect(() => decideValidation(answered, click)).toThrow(StaleValidationDecisionError);
  });
});

// INF-19971's case: one review asked both for a new plan revision and, in another finding, for a
// diagnostic. Its builder recorded the plan revision first, and the request was then refused.
describe("INF-19971: a diagnostic asked after the plan revision its review asked for", () => {
  const revisedPlan = (state: LiveValidation) =>
    recordValidation(
      state,
      {
        kind: "plan",
        previousRevision: state.scenarioRevision,
        reason: "The review asked for the fold's own check.",
        scenarios: [scenario, { ...scenario, id: "phone-fold-check", boundary: "Phone fold" }],
      },
      ctx,
    );

  it("is recorded in either order, and starts only once a review of the new plan clears it", () => {
    const open = reviewed(planned());
    const before = revisedPlan(requested(open, { ...breakPush, allowance: yes.card }));
    const after = requested(revisedPlan(open), { ...breakPush, allowance: yes.card });
    for (const asked of [before, after]) {
      expect(asked.permissions[0]).toMatchObject({ state: "requested" });
      expect(() => recordValidation(asked, start(breakPush.id), kept)).toThrow(
        "clear this exact action",
      );
      const started = recordValidation(reviewed(asked), start(breakPush.id), kept);
      expect(started.permissions[0]).toMatchObject({ state: "started", yes: yes.card });
      expect(validationCodeClearance(started, head)).toBeUndefined();
    }
  });

  it("names why it refuses one", () => {
    expect(() => requested(planned(), { ...breakPush, allowance: yes.card })).toThrow(
      `no review has read this version ${head.slice(0, 11)} yet`,
    );
    const later = "b".repeat(40);
    expect(() =>
      requested(
        reviewed(planned()),
        { ...breakPush, head: later, allowance: yes.card },
        { ...kept, head: later },
      ),
    ).toThrow(`prove-repaired-fold-assertion blocks in the review of ${head.slice(0, 11)}`);
    const cleared = reviewed(revisedPlan(reviewed(planned())), { code: "clear", findings: [] });
    expect(() => requested(cleared, { ...breakPush, allowance: yes.card })).toThrow(
      "that review cleared the code and holds no finding prove-repaired-fold-assertion",
    );
    const other = reviewed(planned(), { findings: [{ ...foldFinding, id: "another-finding" }] });
    expect(() => requested(other, { ...breakPush, allowance: yes.card })).toThrow(
      "The findings that block there are another-finding",
    );
  });
});

/**
 * The rules this property checks, from INF-8125's goal and docs/delivery-rigor.md, "Visible
 * validation effects", in any order of runs, reviews, requests, card answers, starts and a yes
 * taken back:
 * 1. An effect starts only when the latest review of this version and its current evidence names
 *    it and either clears the code, or keeps as a finding that blocks the finding the effect is the
 *    diagnostic for.
 * 2. An effect starts only with the captain's yes click on its own card, or under a named yes that
 *    still stands when no card asked about it.
 * 3. While that latest review does not clear the code, code clearance, publication and accepted
 *    proof all stay closed.
 */
describe("INF-8125: diagnostic clearance in any order of record operations", () => {
  // A seeded generator (mulberry32) keeps the committed run deterministic.
  function random(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const SEED = 8125;
  const CASES = 1500;
  const STEPS = 40;
  const FINDINGS = ["finding-1", "finding-2"];
  const EFFECTS = ["effect-1", "effect-2"];
  // Weighted so most sequences reach a start along each path the rules allow.
  const OPERATIONS = [
    ...["run", "take-back"],
    ...["review", "request", "start"].flatMap((op) => [op, op, op]),
    ...["bind", "click"].flatMap((op) => [op, op]),
  ];
  // The documented rule: a finding blocks when it is an error, a warning or asks the captain.
  const blocks = (finding: ReviewFinding) =>
    finding.severity === "error" || finding.severity === "warning" || finding.action === "ask-user";
  type Seen = { code: string; findings: ReviewFinding[]; effects: string[]; revision: number };

  it("holds the three rules on every step", () => {
    const next = random(SEED);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    const counts = { diagnosticStarts: 0, clearStarts: 0, captainStarts: 0, yesStarts: 0 };
    for (let run = 0; run < CASES; run++) {
      let state = planned();
      let runs = 0;
      let keptYes = true;
      const reviews: Seen[] = [];
      const requests = new Map<string, { diagnosticFor?: string; allowance?: string }>();
      const bound = new Set<string>();
      const clicked = new Map<string, boolean>();
      for (let step = 0; step < STEPS; step++) {
        const allowances = keptYes ? [yes] : [];
        const at = { ...ctx, allowances };
        const op = pick(OPERATIONS);
        try {
          if (op === "run") {
            state = ran(state, `run-${runs + 1}`);
            runs++;
          } else if (op === "review") {
            const code = pick(["clear", "findings", "blocked"] as const);
            const findings = FINDINGS.filter(() => next() < 0.5).map(
              (id): ReviewFinding => ({
                id,
                severity: pick(["error", "warning", "info"] as const),
                text: "A finding",
                action: pick(["auto-fix", "ask-user", "no-op"] as const),
              }),
            );
            const effects = validationAssignment(state, head).effects.filter(() => next() < 0.8);
            state = reviewed(state, { code, findings, effects });
            reviews.push({ code, findings, effects, revision: runs });
          } else if (op === "request") {
            const id = pick(EFFECTS);
            const diagnosticFor = pick([undefined, ...FINDINGS]);
            const allowance = pick([undefined, yes.card]);
            state = requested(
              state,
              {
                ...ordinaryPush,
                id,
                action: `Push the check branch for ${id}`,
                prerequisitePublication: next() < 0.1,
                ...(diagnosticFor ? { diagnosticFor } : {}),
                ...(allowance ? { allowance } : {}),
              },
              at,
            );
            if (!requests.has(id))
              requests.set(id, {
                ...(diagnosticFor ? { diagnosticFor } : {}),
                ...(allowance ? { allowance } : {}),
              });
          } else if (op === "bind") {
            const id = pick(EFFECTS);
            state = recordValidation(
              state,
              { kind: "decision", request: id, card: `ask-${id}`, action: "yes" },
              { ...at, decision: { offer: "offer" } },
            );
            bound.add(id);
          } else if (op === "click") {
            const id = pick(EFFECTS);
            const action = pick(["yes", "no"]);
            state = decideValidation(state, {
              card: `ask-${id}`,
              offer: "offer",
              action,
              label: action,
              head,
              at: 4,
            });
            if (bound.has(id) && !clicked.has(id)) clicked.set(id, action === "yes");
          } else if (op === "start") {
            const id = pick(EFFECTS);
            state = recordValidation(state, start(id), at);
            const request = requests.get(id);
            const latest = reviews.findLast((item) => item.revision === runs);
            expect(request, "a started effect was requested").toBeDefined();
            expect(latest?.effects, "rule 1: the latest review names it").toContain(id);
            const diagnostic =
              latest?.code === "findings" &&
              latest.findings.some(
                (finding) => finding.id === request?.diagnosticFor && blocks(finding),
              );
            expect(
              latest?.code === "clear" || diagnostic,
              "rule 1: code clear, or its finding kept",
            ).toBe(true);
            const captain = clicked.get(id) === true;
            const named = !bound.has(id) && request?.allowance === yes.card && keptYes;
            expect(captain || named, "rule 2: a captain's click or a standing yes").toBe(true);
            counts[diagnostic ? "diagnosticStarts" : "clearStarts"]++;
            counts[captain ? "captainStarts" : "yesStarts"]++;
          } else keptYes = !keptYes;
        } catch (caught) {
          if (!(caught instanceof Error) || !/refused|changed|ask again/.test(caught.message))
            throw caught;
        }
        const latest = reviews.findLast((item) => item.revision === runs);
        if (latest?.code !== "clear") {
          expect(validationCodeClearance(state, head), "rule 3: code clearance").toBeUndefined();
          expect(earlyPublication(state, head, true), "rule 3: publication").toBeUndefined();
          expect(acceptedValidation(state, head).ready, "rule 3: accepted proof").toBe(false);
        }
      }
    }
    // Every kind of start the rules allow happened, so no rule held only by never starting.
    expect(Object.keys(counts).filter((kind) => !counts[kind as keyof typeof counts])).toEqual([]);
  });
});
