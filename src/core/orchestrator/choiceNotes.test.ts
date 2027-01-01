/**
 * Intent: a note the captain sends with a card's button can be read later,
 * with where it was written, from the card (INF-11537). On Dec 9 a note
 * written on one row of an automation run's card was copied into the wrong
 * plans, and once the first mate's conversation no longer held the choice,
 * no read said where the note had been written: the run card's read showed
 * its answers alone, and the row's own card only the captain's picks.
 */
import type { CardNote } from "@shared/cardNotes";
import { cardNavigationParts } from "@shared/cardParts";
import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  COMMENT,
  EXCERPT,
  notesOn,
  outsideMarks,
  PICK_LABEL,
  READER_BODY,
  READER_TITLE,
} from "../../../tests/helpers/readerReplyCards";
import type { SessionSpec } from "../session/session";
import { openWorkHost, readOpenWork } from "./openWork";
import { withoutReaderMarks } from "./readerData";
import { runCardIdOf } from "./runCards";

fakeCrewTimersEachTest();

const RULE = "outside-intake-evening";
const RUN_CARD = runCardIdOf(RULE);

/** The reader's question as a crewmate's card may ask it: its options are the only answers, and a skip sends one. */
const BODY = READER_BODY.replace("<fieldset>", "<fieldset data-inf-options-only>").replace(
  'value="ask-reporter"',
  'value="ask-reporter" data-inf-recommended',
);

type Harness = ReturnType<typeof setup> & { crewmateOf: Map<string, FakeCrewmate> };

/** Sessions are kept by task: a crewmate answered in one round may open its own again during the next. */
function harness(): Harness {
  const crewmateOf = new Map<string, FakeCrewmate>();
  const open = async ({ owner }: SessionSpec) => {
    const crewmate = fakeCrewmate();
    crewmateOf.set(owner, crewmate);
    return crewmate;
  };
  return { ...setup(fakeCrewmate(), { open }), crewmateOf };
}

/** A round of a rule: its crewmate asks one question, which the rule's run card draws as a row. */
async function round(
  h: Harness,
  run: number,
  rule = RULE,
): Promise<{ key: string; cardId: string }> {
  const { taskId } = await h.supervisor.intake.commission({
    title: `Outside intake round ${run}`,
    intent: intentOf(`read round ${run}'s issues`),
    origin: { kind: "automation", ruleId: rule, name: "Outside intake", run },
  });
  await tick();
  const cardId = `card-${taskId}-picks`;
  const spec = h.specs.find((entry) => entry.taskId === taskId);
  const crewmate = h.crewmateOf.get(taskId);
  if (!spec?.onCard || !crewmate) throw new Error(`round ${run}'s crewmate never started`);
  await spec.onCard({
    id: cardId,
    title: READER_TITLE,
    body: BODY,
    asking: true,
    actions: [
      { id: "send", label: "Send my picks", default: true },
      { id: "later", label: "Not now" },
    ],
  } as never);
  await reportTurn(crewmate, taskId, "I asked what to do with issue 12.");
  h.supervisor.cards.flushBroadcast();
  return { key: h.tasks.get(taskId)?.key ?? taskId, cardId };
}

/** The captain's press on a rule's run card: its first button with every row answered, or Not now. */
async function pressRunCard(
  h: Harness,
  notes: CardNote[],
  button: "Send my picks" | "Not now" = "Send my picks",
  rule = RULE,
) {
  const { cards, cardActions } = h.supervisor;
  const card = cards.shown(runCardIdOf(rule)) as Card;
  const answers = cards.runs
    .answerable(rule, card.offerId ?? "")
    .flatMap(({ drawn }) => [
      { name: drawn.field, values: ["send"], changed: false },
      ...drawn.fields.map(({ alias }) => ({ name: alias, values: ["merge-50"], changed: true })),
    ]);
  cardActions.act(
    card.id,
    card.actions.find((action) => action.label === button)?.id ?? "",
    "chrome",
    { answers, ...(notes.length > 0 ? { notes } : {}) },
    { id: `press-${card.offerId}`, lifecycleId: card.lifecycleId, offerId: card.offerId },
  );
  await tick();
  cards.flushBroadcast();
}

/** A card's choice notes as each agent's card read serves them, the first mate's fields named as the crew's. */
async function reads(h: Harness, id: string) {
  const { text } = await readOpenWork(openWorkHost(h.tasks, h.supervisor), { card: id });
  const served = JSON.parse(text.slice(text.indexOf("\n") + 1)) as {
    choice_notes?: { at: string; chose: string; on_card?: string; notes: string }[];
  };
  return {
    crew: h.supervisor.cards.cardRead(id)?.choiceNotes ?? [],
    firstmate: (served.choice_notes ?? []).map(({ at, chose, on_card, notes }) => ({
      at: Date.parse(at),
      choice: chose,
      ...(on_card ? { onCard: on_card } : {}),
      notes,
    })),
  };
}

/** How one opening of a run card ends. */
const ENDINGS = ["sent with a note", "sent alone", "not now with a note", "withdrawn"] as const;

describe("a choice's notes in the card reads", () => {
  it("reads a note written on a run card's row from the run card and from that row's card, rounds later", async () => {
    const h = harness();
    const first = await round(h, 41);
    const [note] = notesOn(h.supervisor.cards.shown(RUN_CARD)?.body ?? "") as [CardNote, CardNote];
    await pressRunCard(h, [note]);
    // The run card comes back under its one id for the next round, which the captain answers with no note.
    const second = await round(h, 42);
    await pressRunCard(h, []);
    expect(h.supervisor.cards.get(RUN_CARD)).toBeUndefined();

    const run = await reads(h, RUN_CARD);
    expect(run.firstmate).toEqual(run.crew);
    expect(run.crew).toHaveLength(1);
    const [press] = run.crew;
    expect(withoutReaderMarks(press?.choice ?? "")).toContain("Send my picks");
    expect(withoutReaderMarks(press?.notes ?? "")).toContain(
      `in the row for ${first.key} "${READER_TITLE}" (card ${first.cardId}), the captain wrote: "${COMMENT}"`,
    );
    // A run card's words may be a stranger's: they stay marked, and the captain's own are not.
    const outside = outsideMarks(press?.notes ?? "");
    expect(outside).toContain(COMMENT);
    for (const words of [EXCERPT, READER_TITLE]) expect(outside).not.toContain(words);

    const row = await reads(h, first.cardId);
    expect(row.firstmate).toEqual(row.crew);
    expect(row.crew).toEqual([{ ...press, onCard: RUN_CARD }]);
    // The other round's row was answered with no note, so its card names none.
    expect(await reads(h, second.cardId)).toEqual({ crew: [], firstmate: [] });
  });

  it("gives each row's card only the notes written on that row", async () => {
    const h = harness();
    const [one, two] = [await round(h, 41), await round(h, 42)];
    const body = h.supervisor.cards.shown(RUN_CARD)?.body ?? "";
    // The frame's notes on each row: the same words, picked in the row whose part holds that card.
    const parts = cardNavigationParts(body);
    const [excerpt, label] = notesOn(body) as [CardNote, CardNote];
    const onRow = (note: CardNote, cardId: string, comment: string): CardNote => {
      const part = parts.find((entry) => entry.key.includes(cardId));
      if (!part) throw new Error(`the run card draws no row for ${cardId}`);
      return { ...note, start: part.start, key: part.key, comment };
    };
    await pressRunCard(h, [
      onRow(excerpt, one.cardId, "for the first round"),
      onRow(label, two.cardId, "for the second round"),
    ]);

    const notesOf = async (id: string) =>
      (await reads(h, id)).crew.map((press) => withoutReaderMarks(press.notes));
    const [first] = await notesOf(one.cardId);
    expect(first).toContain(`"${EXCERPT}"`);
    expect(first).toContain("for the first round");
    expect(first).not.toContain("for the second round");
    const [second] = await notesOf(two.cardId);
    expect(second).toContain(`"${PICK_LABEL}"`);
    expect(second).toContain("for the second round");
    expect(second).not.toContain("for the first round");
    expect(await notesOf(RUN_CARD)).toEqual([expect.stringMatching(/first round.*second round/s)]);
  });

  /**
   * The rule: a card's read gives back every note the captain sent with a
   * choice on that card, with the button, the note's words and its place in
   * the opening it was written on, however often the card was raised again
   * and however each opening ended. Only a card of the app's own comes back
   * after a choice, so the card is an automation's run card. Every order of
   * three openings is tried, 16 for each way the first can end, and the read
   * is checked while each opening is up and after it ended.
   */
  it.each(ENDINGS)(
    "gives back every note over three openings of a run card, the first %s",
    async (first) => {
      const orders = ENDINGS.flatMap((second) => ENDINGS.map((third) => [first, second, third]));

      const h = harness();
      const { cards } = h.supervisor;
      let run = 0;
      for (const [at, order] of orders.entries()) {
        const rule = `intake-${at}`;
        const sent: { choice: string; row: string; comment: string }[] = [];
        const check = (when: string) =>
          expect(
            (cards.cardRead(runCardIdOf(rule))?.choiceNotes ?? []).map(({ choice, notes }) => {
              const place = /in the row for (\S+) .*the captain wrote: "([^"]*)"/s;
              const [, row, comment] = place.exec(withoutReaderMarks(notes)) ?? [];
              return { choice: withoutReaderMarks(choice).split("\n")[0], row, comment };
            }),
            `${order.join(", ")}: ${when}`,
          ).toEqual(sent);
        for (const [opening, ending] of order.entries()) {
          const { key, cardId } = await round(h, ++run, rule);
          check(`opening ${opening} up`);
          if (ending === "withdrawn") {
            cards.takeDown(cardId, "the question is gone");
            cards.flushBroadcast();
          } else {
            const [written] = notesOn(cards.shown(runCardIdOf(rule))?.body ?? "") as [CardNote];
            const note = { ...written, comment: `written on opening ${opening}` };
            const button = ending === "not now with a note" ? "Not now" : "Send my picks";
            await pressRunCard(h, ending === "sent alone" ? [] : [note], button, rule);
            if (ending !== "sent alone")
              sent.push({ choice: button, row: key, comment: note.comment });
          }
          expect(cards.get(runCardIdOf(rule)), `${order.join(", ")}: ${opening}`).toBeUndefined();
          check(`opening ${opening} ended`);
        }
      }
    },
  );

  it("places a note saved before notes named their place, from the card as the captain saw it", () => {
    const h = harness();
    const { cards } = h.supervisor;
    const id = cards.addFirstmateCard({
      id: "intake",
      title: "What to do with issue 12",
      body: READER_BODY,
      actions: [{ id: "send", label: "Send my picks", default: true }],
    });
    const card = cards.get(id) as Card;
    const [, note] = notesOn(card.body) as [CardNote, CardNote];
    expect(note.where).toBeUndefined();
    // As the app saved a press before a note's place was kept beside it.
    h.cardStore.observe({
      id: "an-earlier-press",
      kind: "action",
      cardId: id,
      lifecycleId: card.lifecycleId ?? "",
      at: Date.UTC(2026, 11, 9, 20, 4),
      actor: "captain",
      source: "chrome",
      offerId: card.offerId ?? "",
      payload: {
        actionId: "send",
        recognized: true,
        label: "Send my picks",
        closes: true,
        keepsOpen: false,
        effect: null,
        display: { fidelity: "matched" },
        interactionSource: "shell",
        carried: { notes: [note] },
      },
    });
    const [press] = cards.cardRead(id)?.choiceNotes ?? [];
    expect(press?.at).toBe(Date.UTC(2026, 11, 9, 20, 4));
    expect(press?.notes).toContain('under question "What to do with issue 12"');
  });
});
