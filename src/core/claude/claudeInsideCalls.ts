import type { CanUseTool, HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_INSIDE_TOOL_PREFIX, CLAUDE_SEAT_TOOL_PREFIX } from "../storage/sessionReader";

/**
 * Which calls a Claude crewmate may make while its working copy is inside an
 * environment (docs/claude-client.md, "A working copy inside its
 * environment"), and the name each goes to the action gate, the safe stop and
 * the hooks under. The client serves Claude its own Read, Edit, Write and Bash
 * and runs each call of one as the tool that stands in for it, whose name
 * here is the stand-in's.
 */

/** The client's own tools the app stands in for. */
// i18n-exempt: the client's own tool names
export const CLAUDE_INSIDE_TOOLS = ["Read", "Edit", "Write", "Bash"] as const;
export type ClaudeInsideTool = (typeof CLAUDE_INSIDE_TOOLS)[number];

/** The SDK's `toolAliases`: the tool that runs each of those calls. */
export const CLAUDE_INSIDE_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
  CLAUDE_INSIDE_TOOLS.map((tool) => [tool, `${CLAUDE_INSIDE_TOOL_PREFIX}${tool}`]),
);

const STANDS_FOR: ReadonlyMap<string, string> = new Map(
  Object.entries(CLAUDE_INSIDE_ALIASES).map(([tool, alias]) => [alias, tool]),
);

/**
 * The client's own tools that touch no file and start no program here. What a
 * later client adds is on no list, so it is refused until it is read.
 */
// i18n-exempt: the client's own tool names
const TOUCHES_NO_FILE: ReadonlySet<string> = new Set([
  "Agent",
  "Task",
  "Skill",
  "ToolSearch",
  "TodoWrite",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskUpdate",
  "TaskOutput",
  "TaskStop",
  "SendMessage",
  "ListAgents",
  "ReportFindings",
  "ScheduleWakeup",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "WebFetch",
  "WebSearch",
  "CronCreate",
  "CronDelete",
  "CronList",
  "PushNotification",
  "RemoteTrigger",
]);

/** What to use in place of a tool that only reads or runs something, where there is a better word than Bash alone. */
// i18n-exempt: served to a crewmate's model in English
const INSTEAD: Readonly<Record<string, string>> = {
  Grep: "Search with grep or rg in Bash.",
  Glob: "Find files with find or git ls-files in Bash.",
  NotebookEdit: "Change a notebook's JSON with a short script in Bash.",
  Monitor: "Run a command that waits in Bash with run_in_background.",
};

/** Why this call may not run, or undefined where it may. */
export function insideCallRefusal(tool: string, input: unknown): string | undefined {
  if (STANDS_FOR.has(tool) || tool.startsWith(CLAUDE_SEAT_TOOL_PREFIX)) return undefined;
  // i18n-exempt: served to a crewmate's model in English
  if (Object.hasOwn(CLAUDE_INSIDE_ALIASES, tool))
    return `This ${tool} call did not run: Claude's client would have run it on the computer, and this task's working copy is inside its container or virtual machine.`;
  if (!TOUCHES_NO_FILE.has(tool))
    // i18n-exempt: served to a crewmate's model in English
    return `${tool} works on the computer, and this task's working copy is inside its container or virtual machine, so it did not run. ${INSTEAD[tool] ?? "Use Read, Edit, Write or Bash, which work inside."}`;
  if (
    (tool === "Agent" || tool === "Task") &&
    typeof input === "object" &&
    input !== null &&
    "isolation" in input &&
    input.isolation
  )
    // i18n-exempt: served to a crewmate's model in English
    return "An agent with isolation would work in a copy on the computer or elsewhere, so it was not started. Leave isolation out: it then works in this task's container or virtual machine.";
  return undefined;
}

/** The first of an inside session's gates: only what works inside, or touches no file, runs. */
export const claudeInsideGate: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const refused = insideCallRefusal(input.tool_name, input.tool_input);
  return refused
    ? {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: refused,
        },
      }
    : {};
};

/** The client's own name of a call the app stands in for, or the name as it came. */
export const clientToolName = (tool: string): string => STANDS_FOR.get(tool) ?? tool;

/**
 * A hook that hears each call the app stands in for as the client's own: its
 * name, and after it ran what the client's own tool would have answered
 * (`answered`, by the call's id).
 */
export function asClientHook(
  hook: HookCallback,
  answered: (callId: string) => unknown = () => undefined,
): HookCallback {
  const translated = (input: HookInput): HookInput => {
    if (input.hook_event_name === "PostToolBatch")
      return {
        ...input,
        tool_calls: input.tool_calls.map((call) => ({
          ...call,
          tool_name: clientToolName(call.tool_name),
        })),
      };
    if (!("tool_name" in input) || !STANDS_FOR.has(input.tool_name)) return input;
    const named = { ...input, tool_name: clientToolName(input.tool_name) };
    if (named.hook_event_name !== "PostToolUse") return named;
    const response = answered(named.tool_use_id);
    return response === undefined ? named : { ...named, tool_response: response };
  };
  return (input, callId, options) => hook(translated(input), callId, options);
}

/** The client's permission question about a call, under the same name. */
export const asClientPrompt =
  (answer: CanUseTool): CanUseTool =>
  (tool, input, options) =>
    answer(clientToolName(tool), input, options);
