import { followsWords } from "@shared/cardFollows";
import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import { type BoundTool, bindTool, type EmittedCardInput } from "../session/tools";
import { seedTask } from "../tasks/seedTask";

/**
 * The rule, from the approved plan of INF-22223 ("one line per button in its
 * tooltip", from the captain's "we can have a tooltip per button"): each
 * button a crewmate's card shows has exactly one line on what follows its
 * press, its own, after any revision; the line is the author's where the press
 * returns to the author and the app's where the app carries it out; and a card
 * whose author left a line out is refused naming each such button. A merge
 * and a kept write show none, since their card says what the press does.
 *
 * A bounded check: every ordered card of two or three buttons over the kinds
 * below, revised three ways, from the real emit_card call to the card the
 * core shows, with each expected line typed here and an author's line on
 * every button, the app's own presses too. A crewmate can declare neither a
 * merge without a change of its own nor a write without a kept one, so those
 * two are read from saved first mate cards.
 */

/** Each kind of button a crewmate may declare, and the app's line where the app owns one. */
const KINDS = {
  reply: {},
  no: { declines: true },
  task: { until: { kind: "close", task: "signing" } },
  date: { until: { kind: "date", at: "2031-05-02T09:00:00Z" } },
  word: { until: { kind: "word" } },
  settings: { effect: { kind: "open", target: "settings" } },
  folder: { effect: { kind: "open", target: "projects", folder: true } },
  discard: { effect: { kind: "settle", mode: "discard" } },
} as const satisfies Record<string, Record<string, unknown>>;
type Kind = keyof typeof KINDS;

const APP_LINES: Partial<Record<Kind, string>> = {
  task: "Puts this card off and keeps your picks. It comes back when the task it waits for closes.",
  date: "Puts this card off and keeps your picks. It comes back at the time set.",
  word: "Puts this card off and keeps your picks. It comes back when you ask for it.",
  settings:
    "Opens the place in Settings and closes this card. Nothing changes there until you act.",
  folder: "Opens the folder picker. The folder you choose is added as a project.",
  discard:
    "Drops this task unmerged once you confirm. Its unmerged work is saved first, and the card closes.",
};
const DECLINE_LINE =
  "Says no to every choice and closes this card. None of them starts; words you type say why.";

type Button = { id: string; kind: Kind; line: string };

const kinds = Object.keys(KINDS) as Kind[];
const cardsOf = (count: number): Kind[][] =>
  count === 0 ? [[]] : cardsOf(count - 1).flatMap((card) => kinds.map((kind) => [...card, kind]));

const buttons = (card: readonly Kind[], version: string): Button[] =>
  card.map((kind, at) => ({ id: `b${at}`, kind, line: `Starts step ${at} of ${version}.` }));

const REVISIONS: Record<string, (first: Button[]) => Button[]> = {
  "the same buttons in another order": (first) => [...first].reverse(),
  "every line reworded": (first) => first.map((b) => ({ ...b, line: `${b.line} The rest waits.` })),
  "each id on the next button": (first) =>
    first.map((b, at) => ({ ...b, id: (first[(at + 1) % first.length] as Button).id })),
};

const declared = (card: readonly Button[], lines = true) => ({
  id: "release-choice",
  title: "Choose how the release goes out",
  body: "<p>The release is built. It waits for your choice.</p>",
  actions: card.map((b, at) => ({
    id: b.id,
    label: `Choice ${b.id}`,
    ...(at === 0 ? { default: true } : {}),
    ...(lines ? { follows: b.line } : {}),
    ...KINDS[b.kind],
  })),
});

function crewmate() {
  const { tasks, make } = setup();
  const taskId = seedTask(tasks, {
    id: "release",
    title: "Release the site",
    status: "running",
  }).id;
  // The task a put-off waits for: the card tool refuses one that names no task.
  seedTask(tasks, { id: "signing", title: "Sign the release", status: "running" });
  const service = make();
  const tool = bindTool(EMIT_CARD_TOOL, {
    onCard: (card: EmittedCardInput) => service.emitCrewmateCard(taskId, card, "crewmate"),
  } as never) as unknown as BoundTool;
  const shown = (): Card => service.snapshot().find((card) => card.taskId === taskId) as Card;
  return { emit: (args: unknown) => tool.run(args as never), shown };
}

/** The lines the shown card must hold, by button id: worked out from the declaration alone. */
function expected(card: readonly Button[]): Record<string, string> {
  const lines = Object.fromEntries(card.map((b) => [b.id, APP_LINES[b.kind] ?? b.line]));
  return card.some((b) => b.kind === "no") ? lines : { ...lines, "app-decline": DECLINE_LINE };
}

const CARDS = [...cardsOf(2), ...cardsOf(3)];

describe("each button a card shows has one line, its own", () => {
  for (const [revision, revise] of Object.entries(REVISIONS))
    it(`holds as shown and after a revision: ${revision}`, async () => {
      const { emit, shown } = crewmate();
      for (const card of CARDS) {
        for (const version of [buttons(card, "one"), revise(buttons(card, "one"))]) {
          await emit(declared(version));
          const lines = shown().actions.map((action) => [action.id, followsWords(action)]);
          expect(Object.fromEntries(lines), `${card.join(", ")}`).toEqual(expected(version));
          expect(lines).toHaveLength(Object.keys(expected(version)).length);
        }
      }
    });

  it("holds on a saved first mate card with a merge or a kept write, which show no line", () => {
    const { cardStore, make } = setup();
    const saved = {
      reply: {},
      no: { declines: true },
      merge: { effect: { kind: "merge", after: "close" } },
      write: { effect: { kind: "request_write", ask: "ask-1" } },
    } as const;
    const names = Object.keys(saved) as (keyof typeof saved)[];
    const pairs = names.flatMap((a) => names.map((b) => [a, b]));
    for (const card of [...pairs, ...pairs.flatMap((pair) => names.map((c) => [...pair, c]))]) {
      const line = (at: number) => `Starts step ${at}.`;
      cardStore.upsert({
        id: "card-release",
        author: "firstmate",
        priority: 30,
        title: "Choose how the release goes out",
        meta: "",
        body: "<p>The release is built.</p>",
        status: "ready",
        createdAt: 1,
        actions: card.map((kind, at) => ({
          id: `b${at}`,
          label: `Choice b${at}`,
          follows: line(at),
          ...saved[kind],
        })),
      });
      // A service reads saved cards only as it starts.
      const shown = make()
        .snapshot()
        .find(({ id }) => id === "card-release") as Card;
      const lines = shown.actions.map((action) => [action.id, followsWords(action)]);
      const own = card.map((kind, at) => [
        `b${at}`,
        kind === "merge" || kind === "write" ? undefined : line(at),
      ]);
      const declines = card.includes("no") || card.includes("merge");
      expect(lines, card.join(", ")).toEqual(
        declines ? own : [...own, ["app-decline", DECLINE_LINE]],
      );
    }
  });

  it("refuses a card that leaves a line out, naming each button that owes one", async () => {
    const { emit, shown } = crewmate();
    for (const card of CARDS) {
      const given = buttons(card, "one");
      const owing = given.filter((b) => !APP_LINES[b.kind]);
      if (owing.length === 0) continue;
      const refusal = await emit(declared(given, false)).then(
        () => "",
        (error: Error) => error.message,
      );
      for (const b of given)
        expect(refusal.includes(`"Choice ${b.id}" (${b.id})`), `${card.join(", ")} ${b.id}`).toBe(
          owing.includes(b),
        );
    }
    expect(shown()).toBeUndefined();
  });
});
