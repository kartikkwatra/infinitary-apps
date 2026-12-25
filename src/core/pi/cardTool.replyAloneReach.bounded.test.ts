import { describe, expect, it, vi } from "vitest";
import { bashQuote } from "../../../tests/helpers/generatedCalls";
import type { RequiredAction } from "../../shared/requiredActions";
import { seatCommandTool } from "../axi/seatCommands";
import { validateToolArgs } from "../session/toolArgs";
import type { BoundTool } from "../session/tools";
import { createEmitCardTool, type ReplyAlone } from "./cardTool";
import { piToolOf } from "./toolSpec";

/**
 * The rule, from INF-16935 (filed from INF-16754's report) for reads, sql and files, from
 * INF-16945 for actions, from INF-17076 for required_actions and validation_request, and from
 * INF-17102 for holds_place, width and asks_again: a first mate emit_card with no body that names
 * reads, sql, files, actions, required_actions, validation_request, holds_place, width or
 * asks_again is refused in words naming them and writes nothing, instead of writing only the
 * thread line and dropping them with no word. One that names none still writes its line as before.
 *
 * A bounded check: each of reads, sql, files, actions and required_actions left out, given as an
 * empty list or naming entries, and validation_request left out or given (486 combinations), with
 * holds_place, width and asks_again left out; then holds_place left out, false or true, width left
 * out, wide or full, and asks_again left out or given (17 combinations past all three left out),
 * with each of the six earlier fields left out or naming entries (64 combinations). Each is sent
 * on every reply alone shape - answers_message or not, and no mark, signs_off, settles or
 * puts_off - through each door a first mate calls emit_card by: the shared argument check Claude,
 * Antigravity and commands run, Pi's own, and a command line. A command line's repeated list flag
 * cannot give an empty list, so there an empty reads, sql or files is left out; actions and
 * required_actions are one JSON flag each, which gives an empty list as `[]`.
 */

type Reach = "absent" | "empty" | "named";
type HoldsPlace = "absent" | "false" | "true";
type Width = "absent" | "wide" | "full";
type Mark = "none" | "signs_off" | "settles" | "puts_off";
type Case = {
  reads: Reach;
  sql: Reach;
  files: Reach;
  actions: Reach;
  requiredActions: Reach;
  validationRequest: boolean;
  holdsPlace: HoldsPlace;
  width: Width;
  asksAgain: boolean;
  answersMessage: boolean;
  mark: Mark;
};

const REPLY = "Both proofs are on the card above; the crew's run log is there to save.";
const CARD_ID = "card-fm-crew-proof";
const ASKED = 5897;
const SETTLED = "Keep the live proof card";
/** The captain's "show me this tomorrow at 9" on a Pacific-time computer, as the first mate puts it off. */
const PUTS_OFF = { kind: "date", at: "2026-12-24T09:00:00-08:00" };
/** That moment as the host keeps it, in milliseconds since 1970. */
const PUT_OFF_AT = 1798131600000;
const READS = ["tasks.board", "feed.recent"];
const SQL = ["v_tasks_v1"];
const FILES = [
  "/Users/someone/Library/Application Support/infinitary/crewmates/r7/evidence/run.log",
];
/** A first mate decision's two buttons, as a recorded first mate session declared them. */
const ACTIONS = [
  { id: "start-check", label: "Start the check", default: true },
  { id: "wait", label: "Leave it waiting" },
];
/** The step issue #1353's reporter met: publishing a release only they could publish. */
const REQUIRED_ACTIONS: RequiredAction[] = [
  {
    id: "publish-release",
    target: "the project's GitHub releases",
    title: "Publish the 2.4.0 release on GitHub",
    consequence: "Nobody can download 2.4.0.",
    whyOnlyYou: "Only a maintainer can publish a release.",
    instructions: ["Open the 2.4.0 draft release.", "Press Publish release."],
    criterion: "The 2.4.0 release is published.",
    prerequisites: [],
    completion: { kind: "manual", label: "I published it" },
  },
];
/** The first mate's gap card over INF-10458's three checks the wrap-up left without a live run. */
const VALIDATION_REQUEST = {
  request: "gap-outgoing-off",
  action: "accept-gaps",
  gaps: ["gap-live-suspension", "gap-local-only-start"],
};
/** A deliberate re-ask of the first mate's decision, as INF-6523 part 4's refusal asks for one. */
const ASKS_AGAIN = { card: "card-fm-crew-proof-1", why: "The builder changed the words since." };

type Earlier = Pick<
  Case,
  "reads" | "sql" | "files" | "actions" | "requiredActions" | "validationRequest"
>;
type Later = Pick<Case, "holdsPlace" | "width" | "asksAgain">;

const LEFT_OUT: Later = { holdsPlace: "absent", width: "absent", asksAgain: false };

/** Each state of the six earlier fields whose lists take `reach`. */
function earlierStates(reach: readonly Reach[]): Earlier[] {
  const out: Earlier[] = [];
  for (const reads of reach)
    for (const sql of reach)
      for (const files of reach)
        for (const actions of reach)
          for (const requiredActions of reach)
            for (const validationRequest of [true, false])
              out.push({ reads, sql, files, actions, requiredActions, validationRequest });
  return out;
}

/** Each state of holds_place, width and asks_again but the one that leaves all three out. */
function laterStates(): Later[] {
  const out: Later[] = [];
  for (const holdsPlace of ["absent", "false", "true"] as const)
    for (const width of ["absent", "wide", "full"] as const)
      for (const asksAgain of [true, false])
        if (holdsPlace !== "absent" || width !== "absent" || asksAgain)
          out.push({ holdsPlace, width, asksAgain });
  return out;
}

/**
 * Every state of the six earlier fields with the later three left out (486), then every state of
 * the later three (17 besides all left out) with each earlier field left out or naming entries
 * (64), each on all eight reply alone shapes.
 */
function cases(): Case[] {
  const fields = [
    ...earlierStates(["absent", "empty", "named"]).map((earlier) => ({ ...earlier, ...LEFT_OUT })),
    ...earlierStates(["absent", "named"]).flatMap((earlier) =>
      laterStates().map((later) => ({ ...earlier, ...later })),
    ),
  ];
  return fields.flatMap((state) =>
    [true, false].flatMap((answersMessage) =>
      (["none", "signs_off", "settles", "puts_off"] as const).map((mark) => ({
        ...state,
        answersMessage,
        mark,
      })),
    ),
  );
}

function listOf<Item>(reach: Reach, items: Item[]): Item[] | undefined {
  if (reach === "absent") return undefined;
  return reach === "empty" ? [] : items;
}

function argsOf(c: Case): Record<string, unknown> {
  const reads = listOf(c.reads, READS);
  const sql = listOf(c.sql, SQL);
  const files = listOf(c.files, FILES);
  const actions = listOf(c.actions, ACTIONS);
  const requiredActions = listOf(c.requiredActions, REQUIRED_ACTIONS);
  return {
    id: CARD_ID,
    reply: REPLY,
    ...(reads ? { reads } : {}),
    ...(sql ? { sql } : {}),
    ...(files ? { files } : {}),
    ...(actions ? { actions } : {}),
    ...(requiredActions ? { required_actions: requiredActions } : {}),
    ...(c.validationRequest ? { validation_request: VALIDATION_REQUEST } : {}),
    ...(c.holdsPlace === "absent" ? {} : { holds_place: c.holdsPlace === "true" }),
    ...(c.width === "absent" ? {} : { width: c.width }),
    ...(c.asksAgain ? { asks_again: ASKS_AGAIN } : {}),
    ...(c.answersMessage ? { answers_message: ASKED } : {}),
    ...(c.mark === "signs_off" ? { signs_off: true } : {}),
    ...(c.mark === "settles" ? { settles: SETTLED } : {}),
    ...(c.mark === "puts_off" ? { puts_off: PUTS_OFF } : {}),
  };
}

function lineOf(c: Case): string {
  const repeated = (flag: string, reach: Reach, items: string[]) =>
    reach === "named" ? items.flatMap((item) => [flag, bashQuote(item)]) : [];
  const json = (flag: string, reach: Reach, items: unknown[]) =>
    reach === "absent" ? [] : [flag, bashQuote(JSON.stringify(reach === "empty" ? [] : items))];
  return [
    "infinitary-card-axi emit",
    "--id",
    CARD_ID,
    "--reply",
    bashQuote(REPLY),
    ...repeated("--reads", c.reads, READS),
    ...repeated("--sql", c.sql, SQL),
    ...repeated("--files", c.files, FILES),
    ...json("--actions", c.actions, ACTIONS),
    ...json("--required-actions", c.requiredActions, REQUIRED_ACTIONS),
    ...(c.validationRequest
      ? ["--validation-request", bashQuote(JSON.stringify(VALIDATION_REQUEST))]
      : []),
    ...(c.holdsPlace === "true" ? ["--holds-place"] : []),
    ...(c.holdsPlace === "false" ? ["--no-holds-place"] : []),
    ...(c.width === "absent" ? [] : ["--width", c.width]),
    ...(c.asksAgain ? ["--asks-again", bashQuote(JSON.stringify(ASKS_AGAIN))] : []),
    ...(c.answersMessage ? ["--answers-message", String(ASKED)] : []),
    ...(c.mark === "signs_off" ? ["--signs-off"] : []),
    ...(c.mark === "settles" ? ["--settles", bashQuote(SETTLED)] : []),
    ...(c.mark === "puts_off" ? ["--puts-off", bashQuote(JSON.stringify(PUTS_OFF))] : []),
  ].join(" ");
}

/** The fields a case names, in the order the refusal names them. */
function namedOf(c: Case): string[] {
  return [
    ...(c.reads === "named" ? ["reads"] : []),
    ...(c.sql === "named" ? ["sql"] : []),
    ...(c.files === "named" ? ["files"] : []),
    ...(c.actions === "named" ? ["actions"] : []),
    ...(c.requiredActions === "named" ? ["required_actions"] : []),
    ...(c.validationRequest ? ["validation_request"] : []),
    ...(c.holdsPlace === "true" ? ["holds_place"] : []),
    ...(c.width === "absent" ? [] : ["width"]),
    ...(c.asksAgain ? ["asks_again"] : []),
  ];
}

/** The first mate's real emit_card over a host that records what it was asked to show or write. */
function firstmateEmitCard() {
  const onCard = vi.fn(() => CARD_ID);
  const onReplyAlone = vi.fn((_reply: ReplyAlone) => "Wrote your line.");
  const tool = createEmitCardTool(onCard, undefined, {
    role: "firstmate",
    onReplyAlone,
  }) as unknown as BoundTool;
  return { tool, onCard, onReplyAlone };
}

/** A door opened once on one tool, so its schema is compiled once rather than for every case. */
type Door = (tool: BoundTool) => (c: Case) => Promise<string>;

type PiTool = {
  prepareArguments: (args: unknown) => Record<string, unknown>;
  execute: (
    id: string,
    params: Record<string, unknown>,
  ) => Promise<{ content: { text: string }[] }>;
};

const DOORS: Record<string, Door> = {
  "typed tools": (tool) => async (c) => {
    const checked = validateToolArgs(tool, argsOf(c));
    if (!checked.ok) throw new Error(checked.message);
    return (await tool.run(checked.data)).text ?? "";
  },
  "Pi's typed tools": (tool) => {
    const pi = piToolOf(tool) as unknown as PiTool;
    return async (c) => {
      const output = await pi.execute("call", pi.prepareArguments(argsOf(c)));
      return output.content.map((part) => part.text).join("");
    };
  },
  commands: (tool) => {
    const seat = seatCommandTool([tool]);
    return async (c) => (await seat.run({ command: lineOf(c) })).text ?? "";
  },
};

async function outcome(
  call: (c: Case) => Promise<string>,
  host: ReturnType<typeof firstmateEmitCard>,
  c: Case,
) {
  host.onCard.mockClear();
  host.onReplyAlone.mockClear();
  let answer = "";
  let refused = "";
  try {
    answer = await call(c);
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error);
  }
  return { answer, refused, shown: host.onCard.mock.calls, written: host.onReplyAlone.mock.calls };
}

describe("the first mate's emit_card without a body", () => {
  for (const [name, door] of Object.entries(DOORS)) {
    it(`refuses reads, sql, files, actions, required_actions, validation_request, holds_place, width or asks_again in words and writes its line when it names none, through ${name}`, async () => {
      const all = cases();
      expect(all).toHaveLength(12592);
      const host = firstmateEmitCard();
      const call = door(host.tool);
      for (const c of all) {
        const label = `${name}: ${lineOf(c)} (${JSON.stringify(argsOf(c))})`;
        const { answer, refused, shown, written } = await outcome(call, host, c);
        const named = namedOf(c);
        expect(shown, label).toEqual([]);
        if (named.length) {
          expect(`${refused}${answer}`, label).toContain(
            `Card refused: a write without body only adds reply to the card's thread, so it would drop the ${named.join(", ")} it names. To change them on your own card, send it again with title and body; leave them out to write reply alone. Nothing was written.`,
          );
          expect(written, label).toEqual([]);
        } else {
          expect(refused, label).toBe("");
          expect(written, label).toEqual([
            [
              {
                cardId: CARD_ID,
                text: REPLY,
                ...(c.answersMessage ? { answersMessage: ASKED } : {}),
                ...(c.mark === "signs_off" ? { signsOff: true } : {}),
                ...(c.mark === "settles" ? { settles: SETTLED } : {}),
                ...(c.mark === "puts_off" ? { putsOff: { kind: "date", at: PUT_OFF_AT } } : {}),
              },
            ],
          ]);
          expect(answer, label).toContain("Wrote your line.");
        }
      }
    });
  }
});
