import { describe, expect, it, vi } from "vitest";
import { bashQuote } from "../../../tests/helpers/generatedCalls";
import { seatCommandTool } from "../axi/seatCommands";
import { validateToolArgs } from "../session/toolArgs";
import type { BoundTool } from "../session/tools";
import { createEmitCardTool, type ReplyAlone } from "./cardTool";
import { piToolOf } from "./toolSpec";

/**
 * The rule, from INF-15553's evaluation follow-up: a first mate's reply alone on a card (id,
 * reply, answers_message, signs_off or settles, no body) runs without a title on commands and
 * typed tools, and a card with a body still needs one. In INF-15553's Pi evaluation every cut
 * sign-off run opened with a reply alone the command refused for its missing --title.
 *
 * A bounded check: every combination of the fields a first mate's emit_card call may give or
 * leave out below, sent through each door a first mate calls it by - the shared argument check
 * Claude, Antigravity and commands run, Pi's own, and a command line - on the real tool, with
 * the expected outcome worked out from the case's fields:
 * - a reply alone (no body, with id and reply) writes its line, title or not, and shows no card;
 * - a card with a body and no title shows nothing, and without a sign-off or settle mark, whose
 *   own refusal comes first, its refusal names title;
 * - a card with a body and a title, and no mark, is shown under that title;
 * - no case shows a card without the title it gave.
 */

type Mark = "none" | "signs_off" | "settles";
type Case = {
  title: boolean;
  body: boolean;
  reply: boolean;
  id: boolean;
  answersMessage: boolean;
  mark: Mark;
};

const TITLE = "The panels plan is already in your project";
const BODY = "<p>Both panels pieces you asked about are planned and building now.</p>";
const REPLY = "Closing it now; both pieces are building.";
const CARD_ID = "card-fm-panels-plan";
const ASKED = 5897;
const SETTLED = "Build both panels pieces";

function cases(): Case[] {
  const out: Case[] = [];
  const both = [true, false];
  for (const title of both)
    for (const body of both)
      for (const reply of both)
        for (const id of both)
          for (const answersMessage of both)
            for (const mark of ["none", "signs_off", "settles"] as const)
              out.push({ title, body, reply, id, answersMessage, mark });
  return out;
}

function argsOf(c: Case): Record<string, unknown> {
  return {
    ...(c.title ? { title: TITLE } : {}),
    ...(c.body ? { body: BODY } : {}),
    ...(c.id ? { id: CARD_ID } : {}),
    ...(c.reply ? { reply: REPLY } : {}),
    ...(c.answersMessage ? { answers_message: ASKED } : {}),
    ...(c.mark === "signs_off" ? { signs_off: true } : {}),
    ...(c.mark === "settles" ? { settles: SETTLED } : {}),
  };
}

function lineOf(c: Case): string {
  return [
    "infinitary-card-axi emit",
    ...(c.title ? ["--title", bashQuote(TITLE)] : []),
    ...(c.body ? ["--body", bashQuote(BODY)] : []),
    ...(c.id ? ["--id", CARD_ID] : []),
    ...(c.reply ? ["--reply", bashQuote(REPLY)] : []),
    ...(c.answersMessage ? ["--answers-message", String(ASKED)] : []),
    ...(c.mark === "signs_off" ? ["--signs-off"] : []),
    ...(c.mark === "settles" ? ["--settles", bashQuote(SETTLED)] : []),
  ].join(" ");
}

/** The first mate's real emit_card over a host that records what it was asked to show or write. */
function firstmateEmitCard() {
  const onCard = vi.fn(() => "card-fm-panels-plan");
  const onReplyAlone = vi.fn((_reply: ReplyAlone) => "Wrote your line.");
  const tool = createEmitCardTool(onCard, undefined, {
    role: "firstmate",
    onReplyAlone,
  }) as unknown as BoundTool;
  return { tool, onCard, onReplyAlone };
}

type Door = (c: Case, tool: BoundTool) => Promise<string>;

type PiTool = {
  prepareArguments: (args: unknown) => Record<string, unknown>;
  execute: (
    id: string,
    params: Record<string, unknown>,
  ) => Promise<{ content: { text: string }[] }>;
};

const DOORS: Record<string, Door> = {
  // Claude, Antigravity and the commands' own check share it (`validateToolArgs`).
  "typed tools": async (c, tool) => {
    const checked = validateToolArgs(tool, argsOf(c));
    if (!checked.ok) throw new Error(checked.message);
    return (await tool.run(checked.data)).text ?? "";
  },
  // Pi checks a call in prepareArguments, before execute runs it.
  "Pi's typed tools": async (c, tool) => {
    const pi = piToolOf(tool) as unknown as PiTool;
    const output = await pi.execute("call", pi.prepareArguments(argsOf(c)));
    return output.content.map((part) => part.text).join("");
  },
  commands: async (c, tool) =>
    (await seatCommandTool([tool]).run({ command: lineOf(c) })).text ?? "",
};

async function outcome(door: Door, c: Case) {
  const { tool, onCard, onReplyAlone } = firstmateEmitCard();
  let answer = "";
  let refused = "";
  try {
    answer = await door(c, tool);
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error);
  }
  return { answer, refused, shown: onCard.mock.calls, written: onReplyAlone.mock.calls };
}

describe("the first mate's emit_card title", () => {
  for (const [name, door] of Object.entries(DOORS)) {
    it(`needs no title on a reply alone and one on every card with a body, through ${name}`, async () => {
      const all = cases();
      expect(all).toHaveLength(96);
      for (const c of all) {
        const label = `${name}: ${lineOf(c)}`;
        const { answer, refused, shown, written } = await outcome(door, c);
        for (const [card] of shown as unknown as [{ title: string }][])
          expect(card.title, label).toBe(TITLE);
        if (!c.body && c.reply && c.id) {
          expect(refused, label).toBe("");
          expect(shown, label).toEqual([]);
          expect(written, label).toEqual([
            [
              {
                cardId: CARD_ID,
                text: REPLY,
                ...(c.answersMessage ? { answersMessage: ASKED } : {}),
                ...(c.mark === "signs_off" ? { signsOff: true } : {}),
                ...(c.mark === "settles" ? { settles: SETTLED } : {}),
              },
            ],
          ]);
          expect(answer, label).toContain("Wrote your line.");
        }
        if (c.body && !c.title) {
          expect(shown, label).toEqual([]);
          expect(written, label).toEqual([]);
          if (c.mark === "none") expect(`${refused}${answer}`, label).toContain("give title");
        }
        if (c.body && c.title && c.mark === "none") {
          expect(refused, label).toBe("");
          expect(shown, label).toHaveLength(1);
        }
      }
    });
  }
});
