import type { BuildMenu } from "@shared/buildMenu";
import { expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import { type MenuReadSlice, type MenuView, menuDrawing, menuReadSlice } from "./menuReads";

// Intent: the ask "right now the dropdown next to 'approve and build' seems to reload every single
// time i click it. why don't we cache it per card, so if i need to adjust several settings in a
// row, i don't need to wait for the reload every single time?", and the rules its task gives:
//
// 1. A menu opened again shows the rows it last read about the picked computer at once.
// 2. The models shown were read for the computer picked now, never for another.
// 3. Once the pointer has come onto a row, no row already drawn changes until the menu closes.
// 4. Until then the menu shows the answer to the newest reading answered, whatever order the
//    answers came in.
// 5. A reading that fails takes no row away.
//
// Bounded check: every order of up to STEPS steps of one person and one home, on the slice the
// window's store holds and the drawing every menu uses. The slice has a store of its own here: the
// window's runs every other slice's followers at each step, 20 seconds of them over these orders.
// Each reading's answer names the reading that brought it, so what is drawn says where it came from.
// Not reached: the menu's own React wiring, which ../../../../tests/browser/menu-keeps-rows.test.tsx
// drives in a real page, a third computer, and an answer that comes after its card left.

const STEPS = 7;
const COMPUTERS = ["automatic", "mini"] as const;
type Computer = (typeof COMPUTERS)[number];
type Outcome = "waits" | "rows" | "nothing" | "failed";
type Reading = { computer: Computer; outcome: Outcome; land: (outcome: Outcome) => void };

/** What a menu shows: the number of the reading each part came from, or why it has none. */
type Shown = { computer: Computer; models: number | Outcome; others: number | null };

const answerOf = (number: number): BuildMenu => ({
  ok: true,
  computers: [{ id: String(number), name: "Harbor mini" }],
  models: [{ key: String(number), name: "Opus 5.6", level: "high" }],
  merging: true,
});

function shownBy({ about, read, latest }: MenuView<BuildMenu>): Shown {
  return {
    computer: about as Computer,
    models:
      read === null
        ? "waits"
        : read.ok
          ? Number(read.models[0]?.key)
          : "error" in read
            ? "failed"
            : "nothing",
    others: latest && Number(latest.computers[0]?.id),
  };
}

/** One window and home, stepped as a person and the link would. */
function begin() {
  const store = createStore<MenuReadSlice>()((set) => menuReadSlice(set));
  const readings: Reading[] = [];
  const drawing = menuDrawing<BuildMenu>();
  let computer: Computer = "automatic";
  let open = false;
  let pointed = false;
  const kept = () => store.getState().menuReads.card?.build;
  const ask = () => {
    const number = readings.length + 1;
    store.getState().askMenu(
      { entry: "card", kind: "build", about: computer },
      () =>
        new Promise((answer, fail) => {
          const reading: Reading = {
            computer,
            outcome: "waits",
            land: (outcome) => {
              reading.outcome = outcome;
              if (outcome === "rows") answer(answerOf(number));
              else if (outcome === "nothing") answer({ ok: false, reason: "no-menu" });
              else fail(new Error("The connection went."));
            },
          };
          readings.push(reading);
        }),
    );
  };
  const other = () => {
    computer = computer === "automatic" ? "mini" : "automatic";
    if (readings.length > 0 && !readings.some((each) => each.computer === computer)) ask();
  };
  const steps: Record<string, () => void> = {
    open: () => {
      open = true;
      pointed = false;
      drawing.opened();
      ask();
    },
    point: () => {
      pointed = true;
      drawing.pointed();
    },
    close: () => {
      open = false;
    },
    "pick another computer": () => {
      open = false;
      other();
    },
    "another window picks a computer": other,
  };
  return {
    readings,
    draw: () => shownBy(drawing.draw(kept(), computer)),
    at: () => ({ computer, open, pointed }),
    /** Every step that can come next. */
    next: (): string[] => [
      ...(open ? ["close", "pick another computer", ...(pointed ? [] : ["point"])] : ["open"]),
      "another window picks a computer",
      ...readings.flatMap((reading, index) =>
        reading.outcome === "waits"
          ? ["rows", "nothing", "failed"].map((outcome) => `reading ${index + 1}: ${outcome}`)
          : [],
      ),
    ],
    take: async (step: string) => {
      const [, number, outcome] = /^reading (\d+): (\w+)$/.exec(step) ?? [];
      if (number) readings[Number(number) - 1]?.land(outcome as Outcome);
      else steps[step]?.();
      // An answer reaches the store within a few turns of the promise queue.
      for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    },
  };
}

/** The number of the newest reading that `counts`, or null. */
const newest = (readings: Reading[], counts: (reading: Reading) => boolean): number | null =>
  readings.findLastIndex(counts) + 1 || null;

/** What the rules let the menu show after these readings, `before` being what stood under the pointer. */
function allowed(readings: Reading[], computer: Computer, before: Shown | null): Shown {
  const lastAnswer = (about: Computer) =>
    newest(
      readings,
      (each) => each.computer === about && (each.outcome === "rows" || each.outcome === "nothing"),
    );
  const answered = lastAnswer(computer);
  const lastAsked = readings.findLast((each) => each.computer === computer)?.outcome ?? "waits";
  const models =
    answered === null
      ? lastAsked === "failed"
        ? "failed"
        : "waits"
      : readings[answered - 1]?.outcome === "rows"
        ? answered
        : "nothing";
  const stood = before?.computer === computer && typeof before.models === "number";
  return {
    computer,
    models: stood ? before.models : models,
    // A home that answers it lists nothing takes back the rows it gave about the same computer.
    others:
      before?.others ??
      newest(
        readings,
        (each) =>
          each.outcome === "rows" && readings.indexOf(each) + 1 === lastAnswer(each.computer),
      ),
  };
}

it(`keeps a menu's rows by the rules in every order of ${STEPS} steps`, async () => {
  let orders = 0;
  let stoodStill = 0;
  let atOnce = 0;
  const walk = async (path: readonly string[]): Promise<void> => {
    const world = begin();
    let before = world.draw();
    for (const [index, step] of path.entries()) {
      await world.take(step);
      const { open, pointed, computer } = world.at();
      const shown = world.draw();
      // Only the last step is new: a shorter order already checked the ones before it.
      if (index === path.length - 1 && open) {
        const expected = allowed(world.readings, computer, pointed ? before : null);
        expect(shown, path.join(", ")).toEqual(expected);
        if (pointed && allowed(world.readings, computer, null).models !== expected.models)
          stoodStill += 1;
        if (step === "open" && typeof shown.models === "number") atOnce += 1;
      }
      before = shown;
    }
    orders += 1;
    if (path.length === STEPS) return;
    for (const step of world.next()) await walk([...path, step]);
  };
  await walk([]);
  // The walk is not empty where it matters: rows stood still under a changed answer, and openings found rows.
  expect(orders).toBeGreaterThan(10_000);
  expect(stoodStill).toBeGreaterThan(100);
  expect(atOnce).toBeGreaterThan(100);
});
