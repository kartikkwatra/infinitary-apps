import { appToolWordsFor } from "../axi/appToolSwitch";
import { withAppToolWords } from "../axi/appToolWords";
import { type ContractChangeName, contractChange } from "../connection/contractChanges";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskRuntime } from "./crewRuntime";
import type { CrewmateSpec } from "./crewSession";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

/** A computer that runs work serves a crewmate its app tools as task commands (`app-tool-commands.md`). */
const APP_TOOL_COMMANDS_OPEN = contractChange("app-tool-commands");
/** A computer that runs work serves them through a command tool over the tools held (`app-command-tool.md`). */
const APP_COMMAND_TOOL_OPEN = contractChange("app-command-tool");

/** A computer that runs work answers the crewmate's guides from its own build (`crew-guides.md`). */
const CREW_GUIDES = contractChange("crew-guides");

type Reach = Pick<CrewSupervisorOptions, "appToolCommands" | "taskCommands" | "machines">;

/** Where a crewmate served commands runs them: its shell, or its command tool. */
export type AppCommandsCarrier = "shell" | "tool";

/** What the computer a crewmate runs on can serve it: here always, there as its contract lists. */
function servedOn(
  reach: Reach,
  machineId: string,
): { shell: boolean; commands: boolean; tool: boolean; guides: boolean } {
  if (machineId === LOCAL_MACHINE_ID)
    return {
      shell: reach.taskCommands?.grantAppTools !== undefined,
      commands: true,
      tool: true,
      guides: true,
    };
  const machines = reach.machines;
  const lists = (change: ContractChangeName) => machines?.listsChange?.(machineId, change) === true;
  return {
    shell: machines?.keepsTaskCommands?.(machineId) === true,
    commands: lists(APP_TOOL_COMMANDS_OPEN),
    tool: lists(APP_COMMAND_TOOL_OPEN),
    guides: lists(CREW_GUIDES),
  };
}

/**
 * Where a crewmate is served its bridged app tools as task commands, when
 * its runtime's switch is on (docs/axi-commands.md, "The switch"): in its
 * shell where a task channel grants them, here by this Mac's channel or there
 * by a computer that lists the change and supports task commands independently
 * of its browser; otherwise through its command tool over the tools it holds,
 * here or on a computer that lists that change ("With no task channel"). An
 * unsafe data reader has no shell, so it is served only the tool. Undefined
 * keeps its tools.
 */
export function servesAppCommands(
  reach: Reach,
  backend: string,
  crewmate: CrewmateSpec,
): AppCommandsCarrier | undefined {
  if (reach.appToolCommands?.(backend) !== true) return undefined;
  const serves = servedOn(reach, crewmate.machineId);
  if (!crewmate.fenced && serves.shell && serves.commands) return "shell";
  return serves.tool ? "tool" : undefined;
}

/**
 * Whether a crewmate can open its guides (`crewGuides.ts`): through the commands it is served, or
 * on tools through the shell its command-only tools ride, here or on a computer that lists the
 * change. Any other - an unsafe data reader, a session no channel reaches, an older computer -
 * reads each guide's text whole in its prompt instead.
 */
export function opensGuides(
  reach: Reach,
  crewmate: CrewmateSpec,
  carrier: AppCommandsCarrier | undefined,
): boolean {
  if (crewmate.fenced) return false;
  const serves = servedOn(reach, crewmate.machineId);
  return serves.guides && (carrier !== undefined || serves.shell);
}

/**
 * Opens a crewmate's conversation with everything served from its opening on
 * - the prompt, its runbooks and tools, and later its wakes - naming the
 * app's tools in the words its runtime's switch chose (docs/axi-commands.md,
 * "The switch"); the task's runtime keeps that choice for its later turns.
 */
export function openInWords<T>(
  reach: Reach,
  task: TaskRuntime,
  backend: string,
  asked: CrewmateSpec,
  open: (crewmate: CrewmateSpec) => Promise<T>,
): Promise<T> {
  const carrier = servesAppCommands(reach, backend, asked);
  const crewmate = opensGuides(reach, asked, carrier) ? { ...asked, guides: true as const } : asked;
  task.appToolWords = appToolWordsFor(carrier !== undefined);
  return withAppToolWords(task.appToolWords, () =>
    open(
      carrier === "tool"
        ? { ...crewmate, appCommands: true, appCommandTool: true }
        : carrier === "shell"
          ? { ...crewmate, appCommands: true }
          : crewmate,
    ),
  );
}
