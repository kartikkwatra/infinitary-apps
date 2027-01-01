import { SEAT_COMMAND_TOOL_NAME } from "../../src/core/axi/seatCommands";
import { type SpawnIntent, undeclaredWorkRefusal } from "../../src/core/orchestrator/intentBrief";
import { CLAUDE_SEAT_TOOL_PREFIX } from "../../src/core/storage/sessionReader";
import { isAnswerKind } from "../../src/shared/routingPolicy";
import { appCommandLine, type ScriptedCall } from "../helpers/scriptedCalls";
import { requestToolNames } from "./providerRequest";

/** Claude's client serves its own shell to a coding session as `Bash`, where Pi serves `bash`. */
const CLAUDE_SHELL = "Bash";

/**
 * The name a scripted call goes out under: the way the request serves the
 * tool. Claude's client serves an in-process tool under a prefix: the app's
 * tool server is named `infinitary`, so `emit_card` reaches the model as
 * `mcp__infinitary__emit_card` (docs/claude-client.md). The scripts name
 * tools as the app does; the Anthropic dialect adds the prefix where the
 * request declared it, so one marker drives a Pi turn and a Claude turn.
 */
export function servedToolName(body: string, name: string): string {
  const prefixed = `${CLAUDE_SEAT_TOOL_PREFIX}${name}`;
  if (body.includes(`"name":"${prefixed}"`)) return prefixed;
  if (name === "bash" && body.includes(`"name":"${CLAUDE_SHELL}"`)) return CLAUDE_SHELL;
  return name;
}

/**
 * A scripted call as the request serves it (docs/axi-commands.md): an app tool
 * the script names goes out as its command's line, through the command tool
 * where the request offers one and the crewmate's shell otherwise. A crewmate
 * under a sandbox policy is offered both, and its shell cannot reach the app.
 * The one translation of a journey's typed script; a call of any other tool,
 * and one the request offers by its own name, go out as they are.
 */
export function asServed(
  body: string,
  call: ScriptedCall,
  isFirstmate: boolean,
): Pick<ScriptedCall, "args"> & { name: string } {
  if (offersTool(body, call.name)) return call;
  const command = appCommandLine(call, isFirstmate);
  return (command && commandCall(body, command)) || call;
}

/**
 * A scripted filing that names neither a kind nor the read-only or operation
 * constraint goes out as `implement`. Both filing tools refuse it otherwise
 * (#3364), and an undeclared change routed as `implement` does with no
 * verified basis, so a journey about something else needs no kind of its own.
 * A script that declares an answer kind goes out as written.
 */
export function withDeclaredKind(call: ScriptedCall): ScriptedCall {
  if (call.name !== "spawn_crewmate" && call.name !== "create_task") return call;
  const filed = call.name === "spawn_crewmate" ? (call.args.shape ?? {}) : call.args;
  const intent = {
    goal: "",
    userWords: "",
    constraints: call.args.constraints as SpawnIntent["constraints"],
    ...("personal_ui" in call.args && call.args.personal_ui
      ? { kind: "personal-ui" as const }
      : {}),
  };
  if (isAnswerKind(filed.kind) || !undeclaredWorkRefusal(intent, filed)) return call;
  return (
    call.name === "spawn_crewmate"
      ? { ...call, args: { ...call.args, shape: { ...filed, kind: "implement" } } }
      : { ...call, args: { ...call.args, kind: "implement" } }
  ) as ScriptedCall;
}

function offersTool(body: string, name: string): boolean {
  const served = requestToolNames(body);
  return served.includes(name) || served.includes(`${CLAUDE_SEAT_TOOL_PREFIX}${name}`);
}

/** An app command's line as the request offers to run it; undefined where it offers no way. */
export function commandCall(body: string, command: string) {
  const carrier = ([SEAT_COMMAND_TOOL_NAME, "bash", CLAUDE_SHELL] as const).find((name) =>
    offersTool(body, name),
  );
  return carrier && ({ name: carrier, args: { command } } as ScriptedCall);
}
