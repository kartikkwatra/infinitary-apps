/**
 * A new decision card that asks an ended card's question again starts with
 * the picks the captain left there unsent (INF-19801's approved plan, part
 * carry-picks, and the captain's answer to it: "Filled with your earlier
 * picks, marked as brought over"), and its author is never told. Read
 * through the doors a crewmate, the first mate and the captain's window
 * reach. The rule over every question and order of steps is
 * endedDraft.bounded.test.ts.
 */
import { broughtOverCleared } from "@shared/cardDrafts";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { CardDrafts } from "./cardDrafts";

fakeCrewTimersEachTest();

const REASON = "The boat moved, so I ask again.";
const radio = (name: string, options: readonly (readonly [string, string])[]) =>
  `<fieldset data-inf-options-only><legend>Which ${name}?</legend>${options
    .map(
      ([value, label]) =>
        `<label><input type="radio" name="${name}" value="${value}" required> ${label}</label>`,
    )
    .join("")}</fieldset>`;
const DAYS = [
  ["monday", "Monday"],
  ["friday", "Friday"],
] as const;
const BOATS = [
  ["pilot", "The pilot boat"],
  ["launch", "The survey launch"],
] as const;
const card = (id: string, body: string) => ({
  id,
  title: `When does the survey start (${id})?`,
  body,
  asking: true,
  actions: [
    { id: "start", label: "Start on that day", default: true },
    { id: "later", label: "Not yet" },
  ],
});
const FRIDAY: FrameAnswer = {
  name: "day",
  values: ["friday"],
  labels: ["Friday"],
  changed: true,
};
const PILOT: FrameAnswer = {
  name: "boat",
  values: ["pilot"],
  labels: ["The pilot boat"],
  changed: true,
};

async function survey() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Survey the harbour",
    intent: intentOf("survey the harbour"),
  });
  await tick();
  const spec = h.specs[0];
  if (!spec?.onCard || !spec.onCloseCard) throw new Error("no crewmate doors");
  const { onCard, onCloseCard } = spec;
  /** Its next turn, on the first mate's word: a card it puts up reaches the stage as the turn ends. */
  const begin = async () => {
    if (h.tasks.get(taskId)?.activity === "running") return;
    await h.supervisor.steer.steerCrewmate(taskId, "Ask about the survey.", "firstmate");
    await tick();
  };
  const open = () => h.supervisor.cards.snapshot().filter((one) => one.taskId === taskId);
  const see = () => {
    for (const one of open()) h.supervisor.cards.seen(one.id, one.offerId as string);
  };
  const ask = async (id: string, body: string) => {
    await begin();
    const before = new Set(open().map((one) => one.id));
    const answer = await onCard(card(id, body));
    await endTurn(crewmate, taskId, "I put up the question.");
    see();
    const up = open().find((one) => !before.has(one.id));
    if (!up) throw new Error(`${id} did not go up`);
    return { id: up.id, answer };
  };
  const enter = (id: string, answers: FrameAnswer[]) =>
    h.cardDrafts.change(id, {
      since: h.cardDrafts.of(id).revision,
      lifecycle: h.supervisor.cards.get(id)?.lifecycleId as string,
      answers,
    });
  const withdraw = async (id: string) => {
    await begin();
    return onCloseCard({ cardId: id, reason: REASON });
  };
  return { ...h, crewmate, taskId, begin, onCard, ask, enter, withdraw };
}

describe("a question its crewmate asks again after withdrawing the card", () => {
  it("starts with the pick left there, marked in every window, and the ended card counts it no more", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS) + radio("boat", BOATS));
    h.enter(first.id, [FRIDAY, PILOT]);
    await h.withdraw(first.id);
    h.draftFrames.length = 0;
    const second = await h.ask("second", radio("day", DAYS));

    const drawn = { answers: [FRIDAY], broughtOver: ["day"] };
    expect(h.cardDrafts.of(second.id)).toMatchObject(drawn);
    // The boat was not asked again, so it still waits on the ended card.
    expect(h.cardDrafts.of(first.id)).toMatchObject({ answers: [PILOT, FRIDAY], unsentPicks: 1 });
    expect(h.draftFrames).toEqual([
      expect.objectContaining({ cardId: second.id, ...drawn }),
      expect.objectContaining({ cardId: first.id, unsentPicks: 1 }),
    ]);

    h.supervisor.disposeAll();
    const drafts = new CardDrafts(h.db, () => {});
    reboot(h, async () => fakeCrewmate(), { endedCardDrafts: drafts });
    expect(drafts.of(second.id)).toMatchObject(drawn);
    expect(drafts.of(first.id).unsentPicks).toBe(1);
  });

  it("starts with it too when the old card is withdrawn after the new one is put up, in one turn", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS));
    h.enter(first.id, [FRIDAY]);
    await h.begin();
    await h.onCard(card("second", radio("day", DAYS)));
    await h.withdraw(first.id);
    await endTurn(h.crewmate, h.taskId, "I asked again.");
    const second = h.supervisor.cards.snapshot().find((one) => one.taskId === h.taskId);
    expect(h.cardDrafts.of(second?.id as string)).toMatchObject({
      answers: [FRIDAY],
      broughtOver: ["day"],
    });
  });

  it("goes back to no pick with one change, and any other pick there is the captain's own", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS) + radio("boat", BOATS));
    h.enter(first.id, [FRIDAY, PILOT]);
    await h.withdraw(first.id);
    const second = await h.ask("second", radio("day", DAYS) + radio("boat", BOATS));
    const LAUNCH = { ...PILOT, values: ["launch"], labels: ["The survey launch"] };
    h.enter(second.id, [LAUNCH]);
    expect(h.cardDrafts.of(second.id).broughtOver).toEqual(["day"]);

    h.enter(second.id, broughtOverCleared(["day"]));
    const cleared = h.cardDrafts.of(second.id);
    expect(cleared.answers).toEqual([LAUNCH, { name: "day", values: [], changed: false }]);
    expect(cleared.broughtOver).toBeUndefined();
    // Picking the same day again is their own pick, not one brought over.
    h.enter(second.id, [FRIDAY]);
    expect(h.cardDrafts.of(second.id).broughtOver).toBeUndefined();
  });

  it("is brought over no more once cleared, where the question then reads as skipped with that same day as its Default", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS));
    h.enter(first.id, [FRIDAY]);
    await h.withdraw(first.id);
    const second = await h.ask("second", radio("day", DAYS));
    h.enter(second.id, [{ ...FRIDAY, changed: false, skipped: true }]);
    expect(h.cardDrafts.of(second.id).broughtOver).toBeUndefined();
  });

  it("keeps the picks when the card opens again under its own id, less those a rewrite asks differently", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS) + radio("boat", BOATS));
    h.enter(first.id, [FRIDAY, PILOT]);
    await h.withdraw(first.id);
    await h.onCard(card("first", radio("day", DAYS) + radio("boat", BOATS)));
    await h.onCard(
      card("first", radio("day", DAYS) + radio("boat", [...BOATS, ["none", "No boat"]])),
    );
    await endTurn(h.crewmate, h.taskId, "I asked again.");
    const draft = h.cardDrafts.of(first.id);
    expect(draft.broughtOver).toEqual(["day"]);
    expect(draft.answers).toEqual([{ name: "boat", values: [], changed: false }, FRIDAY]);
  });

  it("starts empty when it opens again under its own id while another ended card asked the same", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS));
    const second = await h.ask("second", radio("day", DAYS));
    h.enter(first.id, [FRIDAY]);
    h.enter(second.id, [{ ...FRIDAY, values: ["monday"], labels: ["Monday"] }]);
    await h.withdraw(first.id);
    await h.withdraw(second.id);
    await h.ask("first", radio("day", DAYS));
    const draft = h.cardDrafts.of(first.id);
    expect({ answers: draft.answers, broughtOver: draft.broughtOver }).toEqual({ answers: [] });
    expect(h.cardDrafts.of(second.id).unsentPicks).toBe(1);
  });

  it("goes back to no pick when its author asks another question there before the captain has seen it", async () => {
    const h = await survey();
    const first = await h.ask("first", radio("day", DAYS));
    h.enter(first.id, [FRIDAY]);
    await h.withdraw(first.id);
    await h.onCard(card("second", radio("day", DAYS)));
    await endTurn(h.crewmate, h.taskId, "I asked again.");
    const second = h.supervisor.cards.snapshot().find((one) => one.taskId === h.taskId);
    expect(h.cardDrafts.of(second?.id as string).broughtOver).toEqual(["day"]);
    await h.begin();
    await h.onCard(card("second", radio("day", [...DAYS, ["sunday", "Sunday"]])));
    await endTurn(h.crewmate, h.taskId, "I added a day.");
    const draft = h.cardDrafts.of(second?.id as string);
    expect(draft.broughtOver).toBeUndefined();
    expect(draft.answers).toEqual([{ name: "day", values: [], changed: false }]);
  });

  it("reads to its author exactly as a card nobody had picked on", async () => {
    const told = async (picked: boolean) => {
      // A prompt names the minute its task was filed, so both histories start at one time.
      vi.setSystemTime(Date.UTC(2026, 11, 1, 17));
      const h = await survey();
      const first = await h.ask("first", radio("day", DAYS));
      if (picked) h.enter(first.id, [FRIDAY]);
      const closed = await h.withdraw(first.id);
      const second = await h.ask("second", radio("day", DAYS));
      const { cards } = h.supervisor;
      expect(h.cardDrafts.of(second.id).broughtOver).toEqual(picked ? ["day"] : undefined);
      const {
        lifecycleId: _life,
        offerId: _offer,
        createdAt: _at,
        ...up
      } = cards.get(second.id) ?? {};
      return JSON.stringify({
        closed,
        answer: second.answer,
        prompts: h.crewmate.promptCalls,
        up,
        thread: cards.thread(second.id),
      }).replaceAll(h.taskId, "<task>");
    };
    expect(await told(true)).toBe(await told(false));
  });
});

describe("a question the first mate asks again about a task", () => {
  it("starts with the pick left on its own ended card, never with one left on the crewmate's", async () => {
    const h = await survey();
    const { supervisor } = h;
    const crews = await h.ask("first", radio("day", DAYS));
    h.enter(crews.id, [FRIDAY]);
    await h.withdraw(crews.id);
    const raise = (id: string) =>
      supervisor.addFirstmateCard({ ...card(id, radio("day", DAYS)), taskId: h.taskId });
    const own = raise("own");
    expect(h.cardDrafts.of(own).answers).toEqual([]);

    supervisor.cards.seen(own, supervisor.cards.get(own)?.offerId as string);
    h.enter(own, [FRIDAY]);
    supervisor.closeCard(own, { kind: "firstmate" }, REASON);
    expect(h.cardDrafts.of(raise("again"))).toMatchObject({
      answers: [FRIDAY],
      broughtOver: ["day"],
    });
    expect(h.cardDrafts.of(crews.id).unsentPicks).toBe(1);
  });

  it.each([
    { seen: false, kept: { answers: [{ name: "day", values: [], changed: false }] } },
    { seen: true, kept: { answers: [FRIDAY], broughtOver: ["day"] } },
  ])(
    "keeps the pick through a rewrite of its question only once seen (seen: $seen)",
    async ({ seen, kept }) => {
      const h = await survey();
      const { supervisor } = h;
      const raise = (id: string, days: readonly (readonly [string, string])[]) =>
        supervisor.addFirstmateCard({ ...card(id, radio("day", days)), taskId: h.taskId });
      const see = (id: string) =>
        supervisor.cards.seen(id, supervisor.cards.get(id)?.offerId as string);
      const own = raise("own", DAYS);
      see(own);
      h.enter(own, [FRIDAY]);
      supervisor.closeCard(own, { kind: "firstmate" }, REASON);
      const again = raise("again", DAYS);
      if (seen) see(again);
      raise("again", [...DAYS, ["sunday", "Sunday"]]);
      const { answers, broughtOver } = h.cardDrafts.of(again);
      expect({ answers, broughtOver }).toEqual({ broughtOver: undefined, ...kept });
    },
  );
});
