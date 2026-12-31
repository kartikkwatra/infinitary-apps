import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedTask } from "../tasks/seedTask";
import { askEndingOf } from "./askEnding";
import { mergedLine, withMergeLine } from "./settleWords";

/**
 * When a card on the real card service became the answer it is, from the
 * approved fix for outside #3305: "A card written before a question never
 * counts as its answer, whenever it was read." The app draws a card again on
 * its own, as when a second read's line lands on a plan, and that writes no
 * answer; the merge line it adds to a story note is one (docs/task-capture.md).
 */

const PLAN = {
  title: "Split the meter's reader in two",
  body: "<p>I recommend splitting it.</p>",
};
const SETTLED = { ...PLAN, answering: true as const, actions: [] };

function fixture() {
  const clock = { t: 1_000 };
  const f = setup(undefined, () => clock.t);
  const cards = f.make();
  const ending = askEndingOf(f.tasks, cards);
  const later = () => {
    clock.t += 1_000;
  };
  seedTask(f.tasks, { id: "split", title: "Plan the split", status: "running" });
  const ask = (id: string, text: string) => {
    later();
    f.tasks.capture.openAsk({ id, text });
    f.tasks.capture.attachAsk(id, "split", "tool:steer_crewmate");
    f.tasks.capture.closeAsk(id, "closed");
  };
  const write = (input: Parameters<typeof cards.emitCrewmateCard>[1]) => {
    later();
    const id = cards.emitCrewmateCard("split", { id: "plan", ...input }, "Plan the split", "m");
    cards.closeOut({ kind: "crewmate", taskId: "split" }, "idle");
    return id;
  };
  const redraw = (id: string) => {
    later();
    const card = cards.get(id) as Card;
    cards.put({ ...card, body: `${card.body}<p>Critique: no findings.</p>` }, { revise: true });
  };
  const read = (id: string) => {
    later();
    const shown = cards.snapshot().find((card) => card.id === id);
    if (shown?.currentUpdateId)
      cards.seenUpdate(id, shown.lifecycleId as string, shown.currentUpdateId);
    else cards.seen(id, shown?.offerId as string);
  };
  const finish = () => {
    later();
    f.tasks.close("split", { status: "done", reason: "answered", actor: "host" });
  };
  const thread = (id: string) => {
    const found = ending.thread(id);
    if (!found) throw new Error(`No thread for ${id}`);
    return found;
  };
  const answered = (id: string) => f.tasks.capture.getAsk(id)?.answerCardId ?? undefined;
  return { ...f, cards, ending, ask, write, redraw, read, finish, thread, answered };
}

describe("a card the app drew again after a question", () => {
  it("still ends the question before it and never the one after, read once drawn again", () => {
    const f = fixture();
    f.ask("m1", "should we split the reader?");
    const id = f.write(SETTLED);
    f.ask("m2", "does it hold with the network off?");
    f.redraw(id);
    f.read(id);
    f.finish();
    expect(f.ending.seenAnswer(f.thread("m1"))?.id).toBe(id);
    expect(f.ending.seenAnswer(f.thread("m2"))).toBeUndefined();
  });

  it("is not what the later question waits on, and pressing it answers only the earlier one", () => {
    const f = fixture();
    f.ask("m1", "should we split the reader?");
    const id = f.write(SETTLED);
    f.ask("m2", "does it hold with the network off?");
    f.redraw(id);
    f.finish();
    expect(f.ending.waitingCard(f.thread("m1"))?.id).toBe(id);
    expect(f.ending.waitingCard(f.thread("m2"))).toBeUndefined();
    expect(f.ending.stillWaits(f.thread("m1"), id)).toBe(true);
    expect(f.ending.stillWaits(f.thread("m2"), id)).toBe(false);
    f.ending.captainResponded(f.cards.get(id) as Card, "close");
    expect([f.answered("m1"), f.answered("m2")]).toEqual([id, undefined]);
  });

  it("answers the later question once its author writes it again", () => {
    const f = fixture();
    const id = f.write(SETTLED);
    f.ask("m2", "does it hold with the network off?");
    f.redraw(id);
    f.write({ ...SETTLED, body: "<p>It holds with the network off too.</p>" });
    f.read(id);
    f.finish();
    expect(f.ending.seenAnswer(f.thread("m2"))?.id).toBe(id);
  });

  it("answers the later question once the app adds the merge line to a story note", () => {
    const f = fixture();
    const id = f.write({ ...PLAN, actions: [] });
    f.ask("m2", "is the split in yet?");
    f.cards.reviseBody(
      id,
      withMergeLine((f.cards.get(id) as Card).body, mergedLine({ at: 9_000, onItsOwn: true })),
    );
    f.finish();
    expect(f.ending.waitingCard(f.thread("m2"))?.id).toBe(id);
  });
});
