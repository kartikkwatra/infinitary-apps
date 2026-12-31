// INF-11057 finding 2: a step for the captain reuses the waits a task already has
// (docs/required-actions.md, "A step's waits"), and the captain's follow-up asked that a step's
// card read the ready query's own rule, so every wait that holds a start holds the card too.
// This bounded check runs every case below on the real task record, for a step and for queued
// work with the same waits, and asks when the step's card may show and when the work may start.
//
// The rule, from the finding, that ask and those pages: neither the card nor the start goes ahead
// while a gate holds it, other than the step's own card, or while a task it waits on is open or was
// dropped. With a tag wait both wait until a matching tag holds exactly their merged work. The one
// difference: when a tag wait can never be met, because a wait was dropped, none merged, or they
// merged in more than one project while a tag belongs to one (INF-15656's audit, INF-14514), the
// step's card shows at once, while the start waits for the first mate. A step never starts.
import { describe, expect, it } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskGate } from "../storage/taskRecords";
import { seedTask } from "./seedTask";
import { TaskGraph } from "./taskGraph";

/** `elsewhere` merged in another project than `merged` did. */
type Wait = "open" | "merged" | "elsewhere" | "done-unmerged" | "dropped";
type Look = "none" | "holds" | "stale";
type Gate = "none" | "event" | "quota";
const WAITS: readonly Wait[] = ["open", "merged", "elsewhere", "done-unmerged", "dropped"];
const LOOKS: readonly Look[] = ["none", "holds", "stale"];
// An outside event's wait is the gate a step takes today; a quota gate holds only work today and
// stands for a gate a later change adds, which must hold a step's card as it holds a start.
const GATES: Record<Exclude<Gate, "none">, TaskGate> = {
  event: { kind: "at-time", reason: "the release" },
  quota: { kind: "quota-reset", ref: "bucket:high" },
};
type Case = { waits: Wait[]; tagWait: boolean; look: Look; gate: Gate };

/** Every list of up to two waits, in order. */
function waitLists(): Wait[][] {
  const lists: Wait[][] = [[]];
  for (const a of WAITS) {
    lists.push([a]);
    for (const b of WAITS) lists.push([a, b]);
  }
  return lists;
}

/** The projects the case's waits merged in. */
function mergedIn(waits: readonly Wait[]): number {
  return new Set(waits.filter((wait) => wait === "merged" || wait === "elsewhere")).size;
}

/** The rule above for the start, worked out from the case alone. */
function startExpected({ waits, tagWait, look, gate }: Case): boolean {
  if (gate !== "none") return false;
  if (waits.includes("open") || waits.includes("dropped")) return false;
  if (!tagWait) return true;
  return mergedIn(waits) === 1 && look === "holds";
}

/** The rule above for the step's card: the start's, and a tag wait that can never be met. */
function cardExpected(c: Case): boolean {
  if (c.gate !== "none") return false;
  const neverTagged =
    c.tagWait &&
    !c.waits.includes("open") &&
    (c.waits.includes("dropped") || mergedIn(c.waits) !== 1);
  return neverTagged || startExpected(c);
}

describe("a step's card and a queued task's start read one rule (bounded check, INF-11057 finding 2)", () => {
  it("matches the rule for every list of up to two waits, with or without a tag wait, every watcher look and every gate", async () => {
    const h = setup(fakeCrewmate());
    let n = 0;
    const misses: string[] = [];
    for (const waits of waitLists())
      for (const tagWait of [false, true])
        for (const look of LOOKS)
          for (const gate of ["none", "event", "quota"] as const) {
            await freeSpentMemory();
            n += 1;
            const c: Case = { waits, tagWait, look, gate };
            const waitIds = waits.map((wait, i) => {
              const id = `w${n}-${i}`;
              seedTask(h.tasks, {
                id,
                title: id,
                status: "queued",
                startPolicy: "on-request",
                ...(wait === "elsewhere" ? { repoId: "pad" } : {}),
              });
              if (wait === "merged" || wait === "elsewhere") {
                seedDelivery(h.tasks, id, { mergedSha: "a".repeat(40) });
                h.tasks.close(id, { status: "done", reason: "merged", actor: "host" });
              } else if (wait === "done-unmerged")
                h.tasks.close(id, { status: "done", reason: "answered", actor: "host" });
              else if (wait === "dropped")
                h.tasks.close(id, { status: "dropped", reason: "cancelled", actor: "host" });
              return id;
            });
            const source = seedTask(h.tasks, { id: `s${n}`, title: `s${n}`, status: "completed" });
            h.tasks.delivery.declareRequiredActions(
              source.id,
              {
                cardId: `card-${n}`,
                offerId: `offer-${n}`,
                actions: [
                  {
                    id: `step-${n}`,
                    target: "the community chat",
                    title: `Step ${n}`,
                    consequence: "The reporter does not hear.",
                    instructions: ["Reply in the thread."],
                    criterion: "The reporter heard.",
                    prerequisites: waitIds,
                    completion: { kind: "manual", label: "Done" },
                  },
                ],
              },
              true,
            );
            const step = h.tasks
              .listOpen()
              .find((row) =>
                row.delivery?.captainAction?.requirements.some((r) => r.action.id === `step-${n}`),
              );
            if (!step) throw new Error(`case ${n} filed no step`);
            const work = seedTask(h.tasks, {
              id: `t${n}`,
              title: `Tell the reporter ${n}`,
              status: "queued",
              startPolicy: "when-ready",
              blockedBy: waitIds,
            });
            const tags = new Map<string, { inputs: string; tag: string }>();
            for (const id of [step.id, work.id]) {
              if (tagWait)
                h.tasks.updateFields(id, { sideEffect: true, moment: "tag" }, "firstmate");
              if (gate !== "none") h.tasks.placement.setGate(id, GATES[gate]);
              const row = h.tasks.get(id);
              if (!row) throw new Error(`case ${n} lost ${id}`);
              const merged = h.tasks.graph.mergedWaits(row);
              const inputs =
                look === "holds"
                  ? TaskGraph.tagInputs(row.shape?.side_effect_tag, merged)
                  : TaskGraph.tagInputs(row.shape?.side_effect_tag, [...merged, { id: "other" }]);
              if (look !== "none") tags.set(id, { inputs, tag: "v1.0.0" });
            }
            h.tasks.graph.holdTagged(tags);
            const card = h.tasks.delivery.captainActionReady(step.id);
            const ready = h.tasks.graph.listReady().map((row) => row.id);
            if (card !== cardExpected(c))
              misses.push(`${JSON.stringify(c)}: the card ${card ? "shows" : "waits"}`);
            if (ready.includes(work.id) !== startExpected(c))
              misses.push(
                `${JSON.stringify(c)}: the work ${ready.includes(work.id) ? "starts" : "waits"}`,
              );
            if (ready.includes(step.id)) misses.push(`${JSON.stringify(c)}: the step would start`);
            // Out of the next cases' ready query, so each reads only its own work.
            h.tasks.close(work.id, { status: "dropped", reason: "cancelled", actor: "host" });
          }
    expect(n).toBe(31 * 2 * 3 * 3);
    expect(misses).toEqual([]);
  }, 120_000);
});
