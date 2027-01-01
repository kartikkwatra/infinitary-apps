import { type Card, cardSchema } from "@shared/cards";
import { namedCards } from "@shared/namedCards";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home as wireHome } from "../../../tests/helpers/connectionHome";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { slowLink } from "../../../tests/helpers/slowLink";
import { CONTRACT_CHANGES } from "./contractChanges";
import { FRAME_PARTS } from "./frameParts";

/**
 * Sending only the cards that changed, over the real connection. The goal's
 * rule: a held list with the changes applied equals the whole list, order
 * included; and its bounds: the whole list on the first push, after a gap and
 * for a device that does not list the change, and a few tens of KB for one
 * card of about 94.
 */

const SEED = 23990;
const RUNS = Number(process.env.CARD_DELTA_RUNS ?? 12);
const STEPS = 25;

const NOTES = [
  "The harbour log kept every tide, mooring and pilot boat of the season.",
  'The "pilot" boat waits \u{1F30A} for r\u00e9sum\u00e9 checks & a <b>tide</b>.',
  "Berth 4 is free until the evening ferry.",
];

function card(n: number, note: string, lines: number): Card {
  return cardSchema.parse({
    id: `card-harbour-${n}`,
    title: `Harbour log ${n}`,
    author: "firstmate",
    priority: 15,
    meta: "First mate",
    body: `<p>${note}</p>`.repeat(lines),
    actions: [],
    status: "ready",
    createdAt: 1000 + n,
    lifecycleId: `harbour-life-${n}`,
    offerId: `harbour-offer-${n}`,
    seen: false,
  });
}

/** One card list after another, as cards are answered, revised, added and moved. */
function moves(next: () => number) {
  let made = 6;
  let list = Array.from({ length: made }, (_, n) => card(n, NOTES[0] as string, 2 + n));
  const at = () => Math.floor(next() * list.length);
  return () => {
    const roll = next();
    if (roll < 0.45 && list.length) {
      const n = at();
      const { id } = list[n] as Card;
      const changed = card(Number(id.split("-").at(-1)), pickFrom(next, NOTES), 1 + at());
      list = list.with(n, changed);
    } else if (roll < 0.65) {
      list = list.toSpliced(at(), 0, card(made++, pickFrom(next, NOTES), 1 + at()));
    } else if (roll < 0.8) list = list.toSpliced(at(), 1 + Math.floor(next() * 2));
    else if (roll < 0.9 && list.length) {
      const [moved] = list.slice(at()) as [Card];
      list = list.filter((one) => one !== moved).toSpliced(at(), 0, moved);
    } else if (roll < 0.94) list = [];
    // Else the same list again, composed anew as the core composes every push.
    return structuredClone(list);
  };
}

afterEach(stopHomeLinks);

describe("a window sent only the cards that changed", () => {
  it(`holds the home's whole list after every push, over ${RUNS} seeded runs with drops and lost pushes`, async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const at = await home();
    let lose = false;
    const air = follow(await at.join(), {
      lose: (frame) => {
        const lost = lose && frame.t === "push";
        if (lost) lose = false;
        return lost;
      },
    });
    air.link.start();
    await air.until(() => air.link.state().contact === "in-reach");
    for (let run = 0; run < RUNS; run++) {
      const next = seededRandom(SEED + run);
      const step = moves(next);
      for (let n = 0; n < STEPS; n++) {
        const roll = next();
        if (roll < 0.08) air.sockets.at(-1)?.terminate();
        else if (roll < 0.14) lose = true;
        // Some pushes come together, so a view hears several before it settles.
        let cards = step();
        at.events.emit("inf:cards", cards);
        while (next() < 0.3) {
          cards = step();
          at.events.emit("inf:cards", cards);
        }
        at.events.emit("inf:models:changed", { ok: true });
        const newest = () => air.pushes.findLast((push) => push.channel === "inf:cards");
        await expect
          .poll(() => JSON.stringify(newest()?.payload), { interval: 2, timeout: 4_000 })
          .toBe(JSON.stringify(cards));
      }
    }
    const sent = air.wire.heard.filter((frame) => frame.channel === "inf:cards:delta");
    expect(sent.length).toBeGreaterThan(RUNS * STEPS * 0.5);
    warn.mockRestore();
  }, 60_000);

  it("dials again from the push before when a change is to a list it does not hold", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const at = await home();
    const air = follow(await at.join(), {});
    air.link.start();
    await air.until(() => air.link.state().contact === "in-reach");
    const list = [0, 1].map((n) => card(n, NOTES[0] as string, 1));
    at.events.emit("inf:cards", list);
    await air.until(() => air.pushes.length === 1);
    const astray = { baseSeq: 7, ids: ["card-harbour-0"], upserts: [] };
    const push = { t: "push", seq: 2, channel: "inf:cards:delta", payload: astray };
    air.sockets.at(-1)?.emit("message", Buffer.from(JSON.stringify(push)), false);
    await air.until(() => air.catchUps.length === 2);
    const hellos = air.wire.sent.filter((frame) => frame.t === "hello");
    expect(hellos.at(-1)?.cursor).toMatchObject({ seq: 1 });
    at.events.emit("inf:cards", list.toReversed());
    await air.until(() => air.pushes.length === 2);
    expect(air.pushes.map(({ payload }) => payload)).toEqual(
      [list, list.toReversed()].map((cards) => JSON.parse(JSON.stringify(cards))),
    );
    warn.mockRestore();
  });

  it("reads the same cards as a device sent every list whole, each in its own words", async () => {
    const at = await wireHome({ name: () => "Harbour mini" });
    // What an iPhone's hello says, and an older window's that reads the change.
    const devices = [
      { system: { system: "ios" }, changes: [FRAME_PARTS, "card-drafts"] },
      { changes: [FRAME_PARTS] },
      { changes: CONTRACT_CHANGES.names.filter((name) => name !== "cards-delta") },
    ];
    const pairs = [];
    for (const { changes, ...device } of devices)
      pairs.push({
        whole: await connectClient(await at.join(), { ...device, changes }),
        changed: await connectClient(await at.join(), {
          ...device,
          changes: [...changes, "cards-delta"],
        }),
      });
    const next = seededRandom(SEED);
    const step = moves(next);
    let cards: Card[] = [];
    for (let n = 0; n < 60; n++) {
      cards = step();
      at.events.emit("inf:cards", cards);
    }
    for (const { whole, changed } of pairs) {
      await whole.push((push) => push.seq === 60);
      await changed.push((push) => push.seq === 60);
      const ends = (heard: typeof whole) => heard.pushes.at(-1)?.payload;
      expect(ends(changed)).toEqual(ends(whole));
      expect(changed.frames.some((frame) => frame.channel === "inf:cards:delta")).toBe(true);
      expect(whole.frames.every((frame) => frame.channel !== "inf:cards:delta")).toBe(true);
      const byNumber = new Map(whole.pushes.map((push) => [push.seq, push.payload]));
      for (const push of changed.pushes)
        if (push.channel === "inf:cards" && byNumber.get(push.seq))
          expect(push.payload).toEqual(byNumber.get(push.seq));
    }
    expect(pairs[0]?.changed.pushes.at(-1)?.payload).toEqual(
      namedCards(JSON.parse(JSON.stringify(cards)), () => "Harbour mini"),
    );
  });
});

/** About 94 open cards, 2.4 MB written, as the home whose window froze held. */
const stack = Array.from({ length: 94 }, (_, n) => card(n, NOTES[0] as string, 325));

it("sends one changed card of 94 in a few tens of KB, the first list whole", async () => {
  const at = await wireHome();
  const grant = await at.join();
  const device = await connectClient(grant, { changes: CONTRACT_CHANGES.names });
  at.events.emit("inf:cards", stack);
  const answered = stack.with(40, { ...(stack[40] as Card), seen: true });
  at.events.emit("inf:cards", answered);
  const heard = await device.push((push) => push.seq === 2);
  expect(heard.payload).toEqual(JSON.parse(JSON.stringify(answered)));
  expect(device.frames.map(({ channel }) => channel)).toEqual(["inf:cards", "inf:cards:delta"]);
  expect(device.frames[0]?.bytes).toBeGreaterThan(2_300_000);
  expect(device.frames[1]?.bytes).toBeLessThan(40_000);

  // After a gap the list comes whole again, and only then the changes to it.
  const cursor = device.cursor();
  await device.close();
  at.events.emit("inf:cards", stack);
  const back = await connectClient(grant, { cursor, changes: CONTRACT_CHANGES.names });
  at.events.emit("inf:cards", answered);
  await back.push((push) => push.seq === 4);
  expect(back.frames.map(({ channel }) => channel)).toEqual(["inf:cards", "inf:cards:delta"]);
});

it("sends each new connection the whole list first, one that missed nothing included", async () => {
  const at = await wireHome();
  const grant = await at.join();
  const changes = CONTRACT_CHANGES.names;
  const first = await connectClient(grant, { changes });
  at.events.emit("inf:cards", stack);
  await first.push((push) => push.seq === 1);
  const cursor = first.cursor();
  await first.close();
  const back = await connectClient(grant, { cursor, changes });
  const joined = await connectClient(await at.join(), { changes });
  at.events.emit("inf:cards", stack.toReversed());
  for (const device of [back, joined]) {
    await device.push((push) => push.seq === 2);
    expect(device.frames.map(({ channel }) => channel)).toEqual(["inf:cards"]);
  }
});

it("names a renamed computer on every card of a phone, unchanged ones included", async () => {
  let name = "Harbour mini";
  const at = await wireHome({ name: () => name });
  const phone = await connectClient(await at.join(), {
    system: { system: "ios" },
    changes: [FRAME_PARTS, "cards-delta"],
  });
  const cards = [0, 1, 2].map((n) => ({
    ...card(n, "Update this computer first.", 1),
    author: "host" as const,
  }));
  at.events.emit("inf:cards", cards);
  name = "Pilot mini";
  const moved = cards.toReversed();
  at.events.emit("inf:cards", moved);
  const heard = await phone.push((push) => push.seq === 2);
  expect((heard.payload as Card[]).map((one) => one.body)).toEqual(
    moved.map(() => "<p>Update Pilot mini first.</p>"),
  );
});

it("never leaves more changes waiting for a slow device than the whole list", async () => {
  const at = await wireHome();
  const link = await slowLink(at.at, 8 * 1024 * 1024);
  try {
    const device = await connectClient(await at.join(), {
      dial: link.dial,
      changes: CONTRACT_CHANGES.names,
    });
    at.events.emit("inf:cards", stack);
    await device.push((push) => push.seq === 1);
    // Nothing reaches the device while two hundred changes are made.
    link.slowTo(0);
    let cards = stack;
    for (let n = 0; n < 200; n++) {
      const which = n % stack.length;
      cards = cards.with(which, { ...(cards[which] as Card), title: `Harbour log at ${n}` });
      at.events.emit("inf:cards", cards);
    }
    link.slowTo(64 * 1024 * 1024);
    const newest = await device.push((push) => push.seq === 201);
    expect(newest.payload).toEqual(JSON.parse(JSON.stringify(cards)));
    const crossed = device.frames.slice(1).reduce((sum, frame) => sum + frame.bytes, 0);
    // Two hundred changes of 26 KB are 5.2 MB: at most one whole list and its like in changes cross.
    expect(crossed).toBeLessThan(2 * (device.frames[0]?.bytes ?? 0));
  } finally {
    await link.close();
  }
});
