import { MERGE_ANYWAY_ACTION, SETTLE_FACTS_OPEN } from "@shared/cards";
import { MERGE_ANYWAY_WORDS } from "@shared/vocabulary";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { cardEmitter } from "./cardEmit";

/**
 * Guardrails for a merge card's facts (INF-2625's plan, cardService's row:
 * the settle-card facts become `settleCardFacts`, which the crew supervisor
 * later reuses): the merge's words and Merge anyway follow the record, not
 * an author's revision, and an emitter reads its open cards, oldest first,
 * with who put each up.
 */

const merge = {
  id: "merge",
  label: "Merge",
  default: true,
  effect: { kind: "merge" as const, after: "close" as const },
};

const completion = {
  id: "meter-fix",
  title: "The meter reads in watts",
  body: "<p>The meter now reads in watts.</p>",
  actions: [merge],
};

describe("a merge card's facts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the merge as the record says and offers Merge anyway beside it only while the host does", () => {
    const { tasks, cardStore, make } = setup();
    seedTask(tasks, { id: "t1", title: "Fix the meter", status: "idle" });
    let label: string | undefined = "Merge and close the task";
    let anyway = false;
    const facts = () =>
      `${SETTLE_FACTS_OPEN}<span>${tasks.get("t1")?.delivery?.ci ?? "pending"}</span></div>`;
    const cards = make(facts, undefined, {
      mergeLabel: () => label,
      mergeAnyway: () => (anyway ? MERGE_ANYWAY_ACTION : undefined),
    });
    const id = cards.emitCrewmateCard("t1", completion, "Fix the meter", "model");
    cards.closeOut({ kind: "crewmate", taskId: "t1" }, "report");
    const labels = () => cards.get(id)?.actions.map((action) => [action.id, action.label]);
    // The body's refresh is cardService.test.ts's fact; this case owns the actions.
    expect(labels()).toEqual([["merge", "Merge and close the task"]]);

    anyway = true;
    seedDelivery(tasks, "t1", { ci: "red", ciAt: 1000 });
    expect(cards.get(id)?.actions).toEqual([
      {
        id: MERGE_ANYWAY_ACTION,
        label: MERGE_ANYWAY_WORDS,
        variant: "secondary",
        effect: { kind: "merge", after: "close" },
        passes: "checks",
      },
      { ...merge, label: "Merge and close the task", variant: "primary" },
    ]);
    expect(cardStore.get(id)?.actions).toEqual(cards.get(id)?.actions);
    expect(cards.snapshot().find((card) => card.id === id)?.actions).toEqual(
      cards.get(id)?.actions,
    );

    // A new label renames only the merge; Merge anyway keeps its words.
    label = "Merge";
    anyway = false;
    cards.refreshSettleFacts(["t1"]);
    expect(labels()).toEqual([["merge", "Merge"]]);

    // A refresh for another task leaves this card as it stands.
    anyway = true;
    cards.refreshSettleFacts(["other"]);
    expect(labels()).toEqual([["merge", "Merge"]]);
    cards.refreshSettleFacts();
    expect(labels()).toEqual([
      [MERGE_ANYWAY_ACTION, MERGE_ANYWAY_WORDS],
      ["merge", "Merge"],
    ]);
    cards.dispose();
  });

  it("finds the completion card an emit would revise, and none for another task's card or a note", () => {
    const { tasks, make } = setup();
    seedTask(tasks, { id: "t1", title: "Fix the meter", status: "idle" });
    seedTask(tasks, { id: "t2", title: "Fix the footer", status: "idle" });
    const cards = make();
    const id = cards.emitCrewmateCard("t1", completion, "Fix the meter", "model");
    cards.emitCrewmateCard(
      "t1",
      { id: "progress", title: "Halfway", body: "<p>Half done.</p>", actions: [] },
      "Fix the meter",
      "model",
    );
    expect(cards.openCompletionCard("t1", "meter-fix")?.id).toBe(id);
    expect(cards.openCompletionCard("t1", "progress")).toBeUndefined();
    expect(cards.openCompletionCard("t2", "meter-fix")).toBeUndefined();
    expect(cards.openCompletionCard("t1", undefined)).toBeUndefined();
    expect(cards.openCompletionCard("t1", "Not A Stable Id!")).toBeUndefined();
    cards.dispose();
  });

  it("lists a task's open cards oldest first, with who put each one up", () => {
    let clock = 1000;
    const { tasks, make } = setup(undefined, () => clock);
    seedTask(tasks, { id: "t1", title: "Fix the meter", status: "idle" });
    const cards = make();
    const crew = cards.emitCrewmateCard("t1", completion, "Fix the meter", "model");
    clock = 2000;
    const fm = cards.addFirstmateCard({
      title: "Ship the meter fix?",
      body: "<p>It is ready.</p>",
      actions: [{ id: "ship", label: "Ship", default: true }],
      taskId: "t1",
    });
    clock = 3000;
    cards.hostCards.raiseHostCard({
      id: "card-host-t1",
      taskId: "t1",
      title: "Merging",
      meta: "Fix the meter",
      body: "<p>Merging now.</p>",
      actions: [],
    });
    cards.closeOut({ kind: "crewmate", taskId: "t1" }, "report");
    expect(
      cards.openCardDigests("t1").map(({ id, emitter, createdAt }) => [id, emitter, createdAt]),
    ).toEqual([
      [crew, "crewmate", 1000],
      [fm, "firstmate", 2000],
      ["card-host-t1", "host", 3000],
    ]);
    expect(cards.openCardsFor("t1").map((card) => card.id)).toEqual([crew, fm, "card-host-t1"]);
    expect(cards.shownCards("t1")).toEqual([
      { id: crew, word: expect.any(String), title: "The meter reads in watts" },
    ]);
    expect([crew, fm, "card-host-t1"].map((id) => cardEmitter(id, "t1"))).toEqual([
      "crewmate",
      "firstmate",
      "host",
    ]);
    cards.close(crew, { kind: "crewmate", taskId: "t1" }, "superseded");
    expect(cards.openCardsFor("t1").map((card) => card.id)).toEqual([fm, "card-host-t1"]);
    cards.dispose();
  });

  // INF-6958: a check watch pass whose readings landed in one turn rebuilt
  // the whole stack once per reading, to see whether the board's view of
  // the cards moved; on a record with 34 open cards, 27 readings held the
  // main thread about a quarter of a second.
  it("compares the stack once for the readings one turn records, and tells the board it moved", () => {
    const { tasks, make } = setup();
    const moved = vi.fn();
    const facts = (taskId: string) =>
      `${SETTLE_FACTS_OPEN}<span>read ${tasks.get(taskId)?.delivery?.ciAt}</span></div>`;
    const cards = make(facts, undefined, { presentationChanged: moved });
    const watched = ["meter", "footer", "header"];
    for (const id of watched) {
      seedTask(tasks, { id, title: `Fix the ${id}`, status: "idle" });
      seedDelivery(tasks, id, { ci: "pending", ciAt: 1000 });
      cards.emitCrewmateCard(id, { ...completion, id: `${id}-fix` }, `Fix the ${id}`, "model");
      cards.closeOut({ kind: "crewmate", taskId: id }, "report");
    }
    vi.runAllTimers();
    moved.mockClear();
    const rebuilt = vi.spyOn(cards, "snapshot");
    for (const id of watched)
      tasks.delivery.recordChangeEvidence(id, { ci: "pending", ciAt: 61_000 });
    expect(rebuilt).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(rebuilt).toHaveBeenCalledTimes(1);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(rebuilt.mock.results[0]?.value.map((card: { body: string }) => card.body)).toEqual(
      watched.map(() => expect.stringContaining("read 61000")),
    );
    cards.dispose();
  });

  // Issue #619: two open merge cards on the same task targeting different PRs
  // must not share one cached strip in projectedFact.
  it("keys the projectedFact cache by target as well as task and part (issue #619)", () => {
    const { tasks, cardStore, make } = setup();
    seedTask(tasks, { id: "t1", title: "Two pull requests", status: "idle" });
    const calls: (number | undefined)[] = [];
    const cards = make(undefined, undefined, {
      settleFacts: (_taskId, _part, target) => {
        calls.push(target?.prNumber);
        return `${SETTLE_FACTS_OPEN}<span>pr-${target?.prNumber ?? "current"}</span></div>`;
      },
    });
    const rev8 = {
      id: "rev-8",
      kind: "github" as const,
      host: "github.com",
      owner: "o",
      name: "r",
      number: 8,
      headSha: "head0008",
      base: "main",
      branch: "fm/task-next",
      method: "squash" as const,
      title: "Second PR",
      at: 2000,
    };
    seedDelivery(tasks, "t1", {
      prNumber: 8,
      headSha: "head0008",
      checkTarget: rev8,
      mergeReviews: [rev8],
    });
    const id1 = cards.emitCrewmateCard(
      "t1",
      { ...completion, id: "pr-7", title: "PR 7 ready" },
      "Two pull requests",
      "model",
    );
    const id2 = cards.emitCrewmateCard(
      "t1",
      {
        id: "pr-8",
        title: "PR 8 ready",
        body: "<p>Second PR.</p>",
        actions: [
          {
            id: "merge",
            label: "Merge",
            default: true,
            effect: { kind: "merge", review: "rev-8", after: "continue" },
          },
        ],
      },
      "Two pull requests",
      "model",
    );
    cards.closeOut({ kind: "crewmate", taskId: "t1" }, "report");
    const offer1 = cards.get(id1)?.offerId ?? "";
    const offer2 = cards.get(id2)?.offerId ?? "";
    seedDelivery(tasks, "t1", {
      prNumber: 8,
      headSha: "head0008",
      checkTarget: rev8,
      mergeReviews: [rev8],
      completionOffers: [
        {
          cardId: id1,
          offerId: offer1,
          headSha: "head0007",
          shownFor: 7,
          prNumber: 7,
          at: 1000,
        },
        {
          cardId: id2,
          offerId: offer2,
          headSha: "head0008",
          shownFor: 8,
          prNumber: 8,
          at: 2000,
        },
      ],
    });
    calls.length = 0;
    cards.refreshSettleFacts(["t1"]);
    expect(calls).toEqual([7, 8]);
    expect(cards.get(id1)?.body).toContain("pr-7");
    expect(cards.get(id1)?.body).not.toContain("pr-8");
    expect(cards.get(id2)?.body).toContain("pr-8");
    expect(cards.get(id2)?.body).not.toContain("pr-7");
    expect(cardStore.get(id1)?.body).toContain("pr-7");
    expect(cardStore.get(id2)?.body).toContain("pr-8");
    cards.dispose();
  });

  // The branch a card names is read from git, which can answer once the app is closing (outside issue #2427).
  it("reads no record for a fact that lands after the app closed", () => {
    const { tasks, make } = setup();
    seedTask(tasks, { id: "t1", title: "Fix the meter", status: "idle" });
    const facts = vi.fn(() => `${SETTLE_FACTS_OPEN}</div>`);
    const cards = make(facts);
    cards.emitCrewmateCard("t1", completion, "Fix the meter", "model");
    facts.mockClear();
    cards.refreshSettleFacts(["t1"]);
    expect(facts).toHaveBeenCalled();
    facts.mockClear();
    cards.dispose();
    cards.refreshSettleFacts(["t1"]);
    expect(facts).not.toHaveBeenCalled();
  });
});
