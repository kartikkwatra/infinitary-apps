import type { ScriptedArgs, ScriptedCall } from "../helpers/scriptedCalls";

/**
 * The risk every mock crewmate declares on its completion decision
 * (FI3-1128; docs/card-authoring.md "The risk chart"): the real emit_card
 * refuses a merge card without one, so a scripted crewmate call that
 * merges and names none is given this one on the wire, as a crewmate is
 * told to give its own. A saved-story card takes its risk from that story instead.
 */
export const MOCK_RISK = {
  blast: { level: "medium", why: "The meter and its settings row" },
  behavior: { level: "low", why: "Corrects how the meter reads" },
  undo: { level: "low", why: "A revert restores the old meter" },
  evidence: { level: "medium", why: "The meter test" },
  sensitivity: { level: "low", why: "No sign-in, data or release code" },
  novelty: { level: "low", why: "Edits the existing reading" },
  deps: { level: "low", why: "Nothing added" },
} as const;

function withDeclaredRisk(call: ScriptedCall): ScriptedCall {
  if (call.name !== "emit_card") return call;
  // Named, not narrowed: the live tool set is a union too wide for the
  // compiler to narrow by name alone.
  const args = call.args as ScriptedArgs<"emit_card">;
  const merges = args.actions?.some((action) => action.effect?.kind === "merge");
  return merges && (!("presentation" in args) || args.presentation === undefined)
    ? ({
        ...call,
        args: {
          ...args,
          risk: ("risk" in args ? args.risk : undefined) ?? MOCK_RISK,
          required_actions: args.required_actions ?? [],
        },
      } as ScriptedCall)
    : call;
}

/**
 * The line every choice of a scripted card is given on the wire when its
 * script names none: the real emit_card refuses a choice that returns to its
 * author without one, and a model is told to write it. A journey about the
 * line itself scripts its own, and one about the refusal scripts an empty one.
 */
const mockFollows = (label: string): string => `${label} goes to its author.`;

export function withFollowsLines(call: ScriptedCall): ScriptedCall {
  if (call.name !== "emit_card") return call;
  const args = call.args as ScriptedArgs<"emit_card">;
  if (!args.actions) return call;
  return {
    ...call,
    args: {
      ...args,
      actions: args.actions.map((action) =>
        action.effect || action.until || action.follows !== undefined
          ? action
          : { ...action, follows: mockFollows(action.label ?? action.id) },
      ),
    },
  } as ScriptedCall;
}

/** A scripted crewmate call with the card fields the real emit_card asks of it, where its script leaves them out. */
export const asDeclared = (call: ScriptedCall): ScriptedCall =>
  withFollowsLines(withDeclaredRisk(call));
