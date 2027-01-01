import type { CrewmateCardArgs } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { answering, sinceLastUser } from "../providerRequest";

/**
 * A ready plan card whose every button says what its press does. A first
 * mate turn carrying `BUTTON_LINES_MARKER` spawns a planning task; its mock
 * planner first emits the card with one button's line left empty, which the
 * real emit_card refuses, then emits it with every line. The captain's reply
 * `BUTTON_LINES_REPLY` gets the same card back with other lines and a button
 * that opens Settings, and `LATER_REPLY` gets one that puts the card off in
 * its place, since a card takes three choices.
 */
export const BUTTON_LINES_MARKER = "plan the export page:";
export const BUTTON_LINES_TITLE = "Plan: one export button for both lists";
export const BUTTON_LINES_REPLY = "Can the docs part wait for a release?";
export const BUTTON_LINES_ANSWER = "Yes, the docs part now waits for the next release.";
export const LATER_REPLY = "Can the whole plan wait until I ask?";
export const LATER_ANSWER = "Yes, one button now puts the plan off until you ask.";

export const BUILD = { id: "build", label: "Build the export button" };
export const KEEP = { id: "keep", label: "Keep the two buttons" };
export const LATER = { id: "later", label: "Ask me again when I say so" };
export const SETTINGS = { id: "inbox", label: "Turn on build notes first" };

export const FIRST_LINES = {
  build: "Both parts start now. The two old buttons stay until the new one merges.",
  keep: "Nothing is built, and this plan stays saved until you ask for it.",
};
export const REVISED_LINES = {
  build: "The button starts now. The docs part waits for the next release.",
  keep: "Nothing is built, and the docs stay as they are.",
};
/** Its author's lines on the buttons whose press the app carries out, which no person ever sees. */
export const PROMISED = {
  settings: "Build notes are on once you press this.",
  later: "The plan starts by itself next week.",
};

const BODY =
  "<p>The orders page and the customers page each have an export button of their own, so a fix to one misses the other.</p>" +
  "<p>The plan gives both pages one button, then says so in the docs.</p>";

const PARTS = [
  {
    id: "one-button",
    title: "Give both lists one export button",
    goal: "The orders and customers pages export through one button.",
    kind: "implement",
    needs: [],
  },
  {
    id: "docs-page",
    title: "Say in the docs how exporting works",
    goal: "The docs page on exports names the one button.",
    kind: "implement",
    needs: [{ on: "one-button" }],
  },
];

const card = (lines: { build: string; keep: string }): CrewmateCardArgs => ({
  id: "plan-export-button",
  title: BUTTON_LINES_TITLE,
  body: BODY,
  parts: PARTS,
  actions: [
    { ...BUILD, default: true, follows: lines.build },
    { ...KEEP, follows: lines.keep },
  ],
});

/** Only the revisions have these: a plan card with a button the app carries out offers no Critique. */
const PUTS_OFF = { ...LATER, follows: PROMISED.later, until: { kind: "word" } } as const;
const OPENS_SETTINGS = {
  ...SETTINGS,
  follows: PROMISED.settings,
  effect: { kind: "open", target: "settings", section: "integrations", item: "inbox" },
} as const;

export const buttonLines: Scenario = () => {
  return ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;
    if (isFirstmate) {
      if (hasToolResults || !latestUserTail.includes(BUTTON_LINES_MARKER)) return undefined;
      return {
        calls: [
          {
            name: "spawn_crewmate",
            args: {
              title: "Plan one export button",
              goal: "Plan one export button and put the plan up for approval.",
              user_words: `${BUTTON_LINES_MARKER} one button for both lists`,
              constraints: [{ kind: "read-only" }],
              shape: { kind: "plan" },
            },
          },
        ],
      };
    }
    const asksLater = latestUserTail.includes(LATER_REPLY);
    if (asksLater || latestUserTail.includes(BUTTON_LINES_REPLY)) {
      if (hasToolResults) return { text: "done" };
      const revised = card(REVISED_LINES);
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              ...revised,
              actions: [...(revised.actions ?? []), asksLater ? PUTS_OFF : OPENS_SETTINGS],
              reply: asksLater ? LATER_ANSWER : BUTTON_LINES_ANSWER,
              ...answering(latestUserTail),
            },
          },
        ],
      };
    }
    if (!latestUserTail.includes(BUTTON_LINES_MARKER)) return undefined;
    const answered = sinceLastUser(body).results.length;
    if (answered === 0)
      return { calls: [{ name: "emit_card", args: card({ ...FIRST_LINES, keep: "" }) }] };
    if (answered === 1)
      return {
        calls: [
          { name: "emit_card", args: card(FIRST_LINES) },
          {
            name: "report",
            args: { text: "The plan card is up: one button, then its docs page." },
          },
        ],
      };
    return { text: "done" };
  };
};
