/**
 * Formal verification, bounded check. Intent: an earlier card's answers reach
 * the next task as submitted only when the captain pressed a choice that goes
 * on with the work, or the app took one for them; after anything else, only
 * what the captain changed or wrote is listed. And no choice on an older card
 * hides what the captain turned down, wrote or picked on a later one, while a
 * yes to a side step answers for nothing.
 */
import { replyWithSettings } from "@shared/cardAnswerLines";
import type { Card, CardAnswer } from "@shared/cards";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";
import type { CardService } from "./cardService";
import { renderAnswerBasisSection, renderBasisSection } from "./intentBrief";
import { sourceFacts } from "./workShape";

afterEach(() => {
  vi.useRealTimers();
});

/** A question's state as the card form sends it, and whether the captain made it theirs. */
const STATES = [
  { answer: { values: ["d"], labels: ["Default"], changed: false, skipped: true }, own: false },
  { answer: { values: ["d"], labels: ["Default"], changed: false }, own: false },
  { answer: { values: [], changed: false }, own: false },
  { answer: { values: ["p"], labels: ["Picked"], changed: true }, own: true },
  { answer: { values: [], written: "my own words", changed: true }, own: true },
] satisfies { answer: Omit<CardAnswer, "name">; own: boolean }[];

const GO_ON = { id: "go", label: "Go on", default: true };
const OTHER_WAY = { id: "other", label: "Another way" };
const ACTIONS: Card["actions"] = [
  GO_ON,
  { id: "no", label: "Not now", declines: true },
  { id: "drop", label: "Drop it", effect: { kind: "settle", mode: "discard" } },
];

/** A captain's reply as the app saves it, its settings under the words (`CardReplies.replyToCard`). */
const reply = (cards: CardService, card: string, words: string, answers?: CardAnswer[]) =>
  cards.addMessage(card, "captain", replyWithSettings(words, answers), undefined, answers);

/** What happened on the card, in order, and which of its forms counts as submitted. */
const ENDINGS: {
  name: string;
  steps: ("reply" | "go" | "no" | "drop" | "app-decline" | "withdrawn" | "host")[];
  submits: boolean;
}[] = [
  { name: "a reply", steps: ["reply"], submits: false },
  { name: "go on", steps: ["go"], submits: true },
  { name: "decline", steps: ["no"], submits: false },
  { name: "the app's own Decline", steps: ["app-decline"], submits: false },
  { name: "discard", steps: ["drop"], submits: false },
  { name: "a reply, then go on", steps: ["reply", "go"], submits: true },
  { name: "a reply, then decline", steps: ["reply", "no"], submits: false },
  { name: "a reply, then its author's close", steps: ["reply", "withdrawn"], submits: false },
  { name: "the app's choice", steps: ["host"], submits: true },
];

it("submits a form only by a choice that goes on, in every ending and answer state", () => {
  const h = setup(fakeCrewmate());
  const options = { tasks: h.tasks, cardStore: h.cardStore, paths: h.paths };
  let cases = 0;
  for (const [e, ending] of ENDINGS.entries())
    for (const [a, first] of STATES.entries())
      for (const [b, second] of STATES.entries()) {
        const where = `${ending.name}, answers ${a} and ${b}`;
        const id = `t${e}${a}${b}`;
        const task = seedTask(h.tasks, { id, title: "Draw the page", status: "idle" });
        const card = h.supervisor.cards.emitCrewmateCard(
          id,
          {
            title: "Go on?",
            body: "<p>Two questions.</p>",
            // The app adds its Decline only to a card with no way out of its own.
            actions: ending.steps.includes("app-decline") ? [GO_ON, OTHER_WAY] : ACTIONS,
          },
          "Claude",
        );
        const answers: CardAnswer[] = [
          { name: "one", ...first.answer },
          { name: "two", ...second.answer },
        ];
        for (const step of ending.steps) {
          const cards = h.supervisor.cards;
          const shown = cards.get(card) as Card;
          if (step === "reply") {
            reply(cards, card, "Not like this.", answers);
          } else if (step === "withdrawn") {
            h.cardStore.resolve(card, "done here", undefined, {
              how: "author-withdrawal",
              by: "crewmate",
            });
          } else if (step === "host") {
            cards.resolve(shown, "go", "go", answers, "host");
          } else if (step === "app-decline") {
            cards.resolve(cards.shown(card) as Card, step, step, answers);
          } else cards.resolve(shown, step, step, answers);
        }
        const facts = sourceFacts(options, h.supervisor.cards, h.tasks.get(id) ?? task);
        const names = (lines: string[] | undefined) =>
          (lines ?? []).map((line) => /^- (\w+):/.exec(line)?.[1]);
        const own = [first.own && "one", second.own && "two"].filter(Boolean);
        expect(names(facts.answers), where).toEqual(ending.submits ? ["one", "two"] : []);
        expect(names(facts.settings), where).toEqual(ending.submits ? [] : own);
        // No reading of the source shows a default outside a submitted form.
        for (const brief of [
          renderBasisSection(facts),
          renderBasisSection(facts, "replacement"),
          renderAnswerBasisSection(facts),
        ]) {
          const heads = /submitted settings\/answers|answers the app took/.test(brief);
          expect(heads, where).toBe(ending.submits);
          if (!ending.submits) expect(brief, where).not.toMatch(/as proposed/);
        }
        cases++;
      }
  expect(cases).toBe(ENDINGS.length * STATES.length ** 2);
});

/**
 * What the captain does on one card of a sequence: `done` presses Done on an
 * answer, `side` says yes to a browser sign-in, `picks` replies with a changed
 * option and no words, and `leave` does nothing.
 */
const ACTS = ["go", "done", "no", "app-decline", "reply", "picks", "side", "leave"] as const;
type Act = (typeof ACTS)[number];
const GOES_ON: readonly Act[] = ["go", "done"];
const NO_SAY: readonly Act[] = ["side", "leave"];

/** The card each act happens on, where it is not the one with a Not now of its own. */
const SHOWN: Partial<Record<Act, Partial<Pick<Card, "actions" | "answering" | "attachment">>>> = {
  done: { actions: [], answering: true },
  "app-decline": { actions: [GO_ON, OTHER_WAY] },
  side: {
    actions: [GO_ON],
    attachment: {
      kind: "browser",
      label: "Sign in",
      taskId: "t",
      session: "s",
      generation: 1,
      handoff: true,
    },
  },
};

/** Every sequence of one to three acts, one card each. */
const SEQUENCES: Act[][] = [1, 2, 3].flatMap((length) =>
  Array.from({ length }).reduce<Act[][]>(
    (sequences) => sequences.flatMap((acts) => ACTS.map((act) => [...acts, act])),
    [[]],
  ),
);

it("hands over what the captain said after the last choice to go on, in every sequence of three cards", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const h = setup(fakeCrewmate());
  const options = { tasks: h.tasks, cardStore: h.cardStore, paths: h.paths };
  const { cards } = h.supervisor;
  for (const [s, acts] of SEQUENCES.entries()) {
    const id = `s${s}`;
    const task = seedTask(h.tasks, { id, title: "Draw the page", status: "idle" });
    for (const [c, act] of acts.entries()) {
      vi.setSystemTime(Date.now() + 1_000);
      const card = cards.emitCrewmateCard(
        id,
        {
          id: `page-${c}`,
          title: `Page ${c}`,
          body: `<p>Version ${c}.</p>`,
          actions: ACTIONS,
          ...SHOWN[act],
        },
        "Claude",
      );
      vi.setSystemTime(Date.now() + 1_000);
      if (act === "reply") reply(cards, card, "Not like this.");
      else if (act === "picks")
        reply(cards, card, "", [
          { name: "size", values: ["p"], labels: [`Pick ${c}`], changed: true },
        ]);
      else if (act === "done")
        h.cardStore.resolve(card, "close", undefined, { how: "answer-done", by: "captain" });
      else if (act !== "leave") {
        const pressed = act === "side" ? "go" : act;
        cards.resolve(cards.shown(card) as Card, pressed, pressed);
      }
    }
    const where = acts.join(", ");
    const brief = renderBasisSection(
      sourceFacts(options, cards, h.tasks.get(id) ?? task),
      "replacement",
    );
    const lastGo = acts.findLastIndex((act) => GOES_ON.includes(act));
    const open = acts.flatMap((act, c) =>
      c > lastGo && !GOES_ON.includes(act) && !NO_SAY.includes(act) ? [{ act, c }] : [],
    );
    expect(brief.includes("Build on it rather than re-deriving it"), where).toBe(open.length === 0);
    // A card turned down is no verdict on the whole work, which only its ending gives.
    expect(brief, where).not.toContain("so it is no spec and no approval");
    // Cards are shown and answered in order, so a higher number is a newer say.
    const first = Number(/Version (\d)\./.exec(brief)?.[1]);
    const firstSpoke = !NO_SAY.includes(acts[first] as Act);
    for (const { act, c } of open) {
      expect(brief, where).toContain(`Version ${c}.`);
      if (act === "picks") expect(brief, where).toContain(`"Pick ${c}"`);
      const newer = new RegExp(`newer say on .* is on another of its cards, "Page ${c}"`);
      expect(newer.test(brief), `${where}: page ${c}`).toBe(firstSpoke && c > first);
    }
    // A yes to a side step is never the card the work is read from beside a real one.
    if (acts.some((act) => act !== "side")) expect(acts[first], where).not.toBe("side");
  }
  expect(SEQUENCES).toHaveLength(8 + 64 + 512);
});
