/**
 * The rule the approved plan sets for a plan card's Critique block (INF-22242):
 * it "never says clear when a finding was raised and never loses a finding on
 * a later version". A bounded check on the real path, from the critic's typed
 * verdict to the card its captain sees: every word the critic may answer with,
 * beside every list of up to three findings by seriousness, then every pair of
 * later versions its planner could leave - none, a revised plan, one that asks
 * a question, a note, and one with a choice of its own named critique - each
 * put up before the verdict lands or after it. Beside it, every critique kept
 * before its findings were, by its counts, at each version. What the block may
 * say is worked out here from the case alone.
 */

import * as m from "@shared/i18n/messages.generated";
import type { PlanCritiqueFinding, PlanCritiqueVerdict } from "@shared/planCritique";
import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import type { PlanCritique, PlanCritiqueRun } from "../storage/taskRecordTypes";
import type { CrewCore } from "./crewCore";
import { drawnWithCritique } from "./planCritiqueDraw";
import { keepPlanShown, PlanCritiques, withPlanCritique } from "./planCritiques";

const MODEL = "Claude Opus 5.6";
const CARD = "card-plan";
type Seriousness = PlanCritiqueFinding["seriousness"];

const WORDS: PlanCritiqueVerdict["verdict"][] = ["clear", "findings", "blocked"];
/** Every list of up to three findings, by seriousness. */
const RAISED: Seriousness[][] = [[]];
for (const list of RAISED)
  if (list.length < 3) RAISED.push([...list, "serious"], [...list, "worth-raising"]);

const LATER = ["none", "revised", "question", "note", "own-critique"] as const;
type Later = (typeof LATER)[number];

const sentenceOf = (at: number) => `Problem ${"ABC"[at]} would reach whoever reads the plan.`;
const insteadOf = (at: number) => `Take path ${"ABC"[at]} there.`;
const findingsOf = (raised: Seriousness[]): PlanCritiqueFinding[] =>
  raised.map((seriousness, at) => ({
    id: `F${at + 1}`,
    seriousness,
    where: "whole plan",
    sentence: sentenceOf(at),
    instead: insteadOf(at),
    way: "change-plan",
    evidence: "The plan's own words.",
  }));

type Declared = {
  title: string;
  body: string;
  asking?: boolean;
  actions: { id: string; label: string; default?: boolean }[];
};

const CHOICES = [
  { id: "build", label: "Build it", default: true },
  { id: "later", label: "Save and defer" },
];
const planAt = (version: number): Declared => ({
  title: "Plan: read the meter on its first paint",
  body: `<p>The plan, version ${version}.</p>`,
  actions: CHOICES,
});

function laterCard(later: Exclude<Later, "none">, version: number): Declared {
  const plan = planAt(version);
  if (later === "question") return { ...plan, asking: true };
  if (later === "note") return { ...plan, actions: [] };
  if (later === "own-critique")
    return { ...plan, actions: [...CHOICES, { id: "critique", label: "Critique the wording" }] };
  return plan;
}

/** The planner's record and its one card, with the real emit, settle and redraw over them. */
function planner() {
  let critique: PlanCritique | undefined;
  let card: (Declared & { id: string; taskId: string }) | undefined;
  const records: Record<string, unknown> = {
    critic: {
      id: "critic",
      parentId: "planner",
      status: "active",
      shape: { kind: "review", kind_source: "host:plan-critique" },
    },
  };
  const get = (id: string) =>
    (id === "planner"
      ? {
          id,
          key: "PLAN-1",
          title: "Plan the meter",
          kind: "work",
          status: "active",
          shape: { kind: "plan", deliverable: "answer" },
          delivery: { planCritique: critique },
        }
      : records[id]) as TaskRecord | undefined;
  const tasks = {
    get,
    note: () => undefined,
    graph: {},
    delivery: {
      recordChangeEvidence: (_id: string, change: { planCritique: PlanCritique }) => {
        // Kept as the database keeps it, so what JSON drops is gone here too.
        critique = JSON.parse(JSON.stringify(change.planCritique));
      },
    },
  };
  const cards = {
    get: () => card,
    put: (next: typeof card) => {
      card = next;
    },
  };
  const core = {
    options: { tasks },
    cards,
    now: () => 1,
    steer: { steerInternal: async () => undefined },
    settling: { closing: { closeTask: async () => undefined } },
  } as unknown as CrewCore;
  return {
    emit(declared: Declared) {
      const drawn = withPlanCritique(tasks as never, "planner", CARD, declared, {
        ...declared,
        actions: [...declared.actions],
      } as never) as Declared;
      card = { ...drawn, id: CARD, taskId: "planner" };
      keepPlanShown(tasks as never, "planner", CARD, declared);
    },
    press() {
      const shown = critique?.shown;
      if (!shown) throw new Error("no ready plan");
      const run: PlanCritiqueRun = {
        ...shown,
        state: "running",
        reviewId: "critic",
        model: MODEL,
        at: 0,
      };
      tasks.delivery.recordChangeEvidence("planner", { planCritique: { ...critique, run } });
    },
    settle: (verdict: PlanCritiqueVerdict) =>
      new PlanCritiques(core).settle({ id: "critic" } as never, verdict),
    body: () => card?.body ?? "",
  };
}

const CLEAR = m.cardCritiqueClear({ model: MODEL });
const stateOf = (body: string) => /<section [^>]*data-state="(\w+)"/.exec(body)?.[1];

function headlineOf(raised: Seriousness[]): string {
  const serious = raised.filter((each) => each === "serious").length;
  const other = raised.length - serious;
  if (raised.length === 0) return `${MODEL} found no problem with this plan`;
  const problems = (count: number) => (count === 1 ? "problem" : "problems");
  if (other === 0) return `${MODEL} found ${serious} serious ${problems(serious)}`;
  if (serious === 0) return `${MODEL} found ${other} ${problems(other)} worth raising`;
  return `${MODEL} found ${serious} serious ${problems(serious)} and ${other} worth raising`;
}

describe("a plan card's Critique block, for every critique and every later version", () => {
  it("never says clear when a finding was raised and never loses one", async () => {
    let checked = 0;
    const early = LATER;
    for (const verdict of WORDS)
      for (const raised of RAISED)
        for (const before of early)
          for (const after of LATER) {
            const at = JSON.stringify({ verdict, raised, before, after });
            const plan = planner();
            plan.emit(planAt(0));
            plan.press();
            if (before !== "none") plan.emit(laterCard(before, 1));
            await plan.settle({
              verdict,
              findings: findingsOf(raised),
              blocked_reason: verdict === "blocked" ? "the card file was empty" : "",
            });
            if (after !== "none") plan.emit(laterCard(after, 2));
            const body = plan.body();
            const notRun = verdict === "blocked" && raised.length === 0;
            expect(body.match(/<section/g), at).toHaveLength(1);
            expect(body.includes(CLEAR), at).toBe(raised.length === 0 && !notRun);
            expect(stateOf(body), at).toBe(raised.length === 0 && !notRun ? "ok" : "warn");
            expect(body, at).toContain(notRun ? "The critique did not run" : headlineOf(raised));
            for (const each of raised.keys()) {
              expect(body, at).toContain(sentenceOf(each));
              expect(body, at).toContain(insteadOf(each));
            }
            // A plan is called revised only when a version came after the verdict.
            expect(body.includes("The plan was revised after this critique."), at).toBe(
              !notRun && after !== "none",
            );
            checked += 1;
          }
    expect(checked).toBe(3 * 15 * 5 * 5);
  });

  it("shows the counts of a critique kept before its findings were, and claims nothing where it has none", () => {
    for (let serious = 0; serious <= 3; serious++)
      for (let worthRaising = 0; serious + worthRaising <= 3; worthRaising++)
        for (const version of ["read", "later"])
          for (const ready of [true, false]) {
            const run: PlanCritiqueRun = {
              cardId: CARD,
              version: "read",
              state: "done",
              model: MODEL,
              counts: { serious, worthRaising },
              at: 0,
            };
            const { body } = drawnWithCritique(planAt(0), run, version, ready);
            const raised: Seriousness[] = [
              ...new Array<Seriousness>(serious).fill("serious"),
              ...new Array<Seriousness>(worthRaising).fill("worth-raising"),
            ];
            expect(body).toContain(headlineOf(raised));
            expect(body.includes(CLEAR)).toBe(raised.length === 0);
            const { counts: _counts, ...bare } = run;
            expect(drawnWithCritique(planAt(0), bare, version, ready).body).toBe(planAt(0).body);
          }
  });
});
