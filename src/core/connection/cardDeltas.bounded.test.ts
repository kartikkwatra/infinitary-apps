import { HeldCards } from "@shared/cardChanges";
import { expect, it } from "vitest";
import phoneChanges from "../../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhoneCardChanges.json";
import { CardDeltas, cardsDeltaFrame } from "./cardDeltas";

/**
 * The goal of sending only changed cards names the rule: a held list with the
 * changes applied equals the whole list, order included. Checked for every
 * move from one list of up to three cards, each in one of two versions, to
 * another. The list a view holds is all it carries from push to push, so any
 * run of pushes is a run of these moves.
 */

type Card = { id: string; title: string };
const IDS = ["card-tide", "card-pilot", "card-berth"];
const TITLES = ["The tide turns at six", 'The "pilot" boat sailed \u{1F30A}'];

function lists(left: readonly string[] = IDS): Card[][] {
  return [
    [],
    ...left.flatMap((id) =>
      TITLES.flatMap((title) =>
        lists(left.filter((other) => other !== id)).map((rest) => [{ id, title }, ...rest]),
      ),
    ),
  ];
}

const payloadOf = (frame: string) => JSON.parse(frame).payload;

it("makes the whole list from the held one, for every move between lists of up to three cards", () => {
  const every = lists();
  expect(every).toHaveLength(79);
  let moves = 0;
  for (const from of every)
    for (const to of every) {
      const home = new CardDeltas();
      const view = new HeldCards();
      const first = home.next(from);
      view.whole(4, payloadOf(first.frame(4)));
      expect(first.change()).toBeUndefined();
      const second = home.next(to);
      expect(payloadOf(second.frame(9))).toEqual(to);
      const change = second.change();
      if (!change) throw new Error("The second list changes nothing it can name");
      const frame = cardsDeltaFrame(change, change.upserts.frame, "inf") ?? "";
      const sent = payloadOf(frame);
      expect(view.changed(9, sent)).toEqual(to);
      // Only what is new or changed crosses.
      const same = (card: Card) => from.some((o) => o.id === card.id && o.title === card.title);
      expect(sent.upserts).toEqual(to.filter((card) => !same(card)));
      moves += 1;
    }
  expect(moves).toBe(79 * 79);
});

// The changes both phone apps' own tests read (`PhoneCardChanges.json`), so a phone and the home agree on one record.
it("writes and reads the changes the phone apps are tested on", () => {
  const home = new CardDeltas();
  const view = new HeldCards();
  const first = home.next(phoneChanges.start.cards);
  first.frame(phoneChanges.start.seq);
  first.change();
  view.whole(phoneChanges.start.seq, phoneChanges.start.cards);
  for (const { name, seq, cards, payload } of phoneChanges.changes) {
    const push = home.next(cards);
    push.frame(seq);
    const change = push.change();
    if (!change) throw new Error(`No change was written for: ${name}`);
    const sent = payloadOf(cardsDeltaFrame(change, change.upserts.frame, "inf") ?? "");
    expect(sent, name).toEqual(payload);
    expect(view.changed(seq, sent), name).toEqual(cards);
  }
  for (const { name, payload } of phoneChanges.astray) {
    const held = new HeldCards();
    held.whole(phoneChanges.start.seq, phoneChanges.start.cards);
    expect(held.changed(5, payload), name).toBeNull();
  }
});

it("makes no list from a change to a list the view does not hold", () => {
  const [tide, pilot] = [
    { id: "card-tide", title: "Tide log" },
    { id: "card-pilot", title: "Pilot boat" },
  ];
  const held = () => {
    const view = new HeldCards();
    view.whole(4, [tide]);
    return view;
  };
  const change = { baseSeq: 4, ids: ["card-tide", "card-pilot"], upserts: [pilot] };
  expect(held().changed(5, change)).toEqual([tide, pilot]);
  expect(new HeldCards().changed(5, change)).toBeNull();
  expect(held().changed(5, { ...change, baseSeq: 3 })).toBeNull();
  expect(held().changed(5, { ...change, upserts: [] })).toBeNull();
});

it("names no change for a list whose ids do not tell its cards apart", () => {
  const home = new CardDeltas();
  const twice = [
    { id: "card-tide", title: "Tide log" },
    { id: "card-tide", title: "Tide log again" },
  ];
  for (const [seq, cards] of [
    [1, twice.slice(0, 1)],
    [2, twice],
    [3, twice.slice(0, 1)],
  ] as const) {
    const push = home.next(cards);
    expect(payloadOf(push.frame(seq))).toEqual(cards);
    expect(push.change()).toBeUndefined();
  }
});
