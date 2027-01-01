import { mkdir } from "node:fs/promises";
import { backendEnters } from "@shared/providers";
import { CLOUD } from "@shared/runsIn";
import { SaidError } from "../../shared/i18n/saidError";
import { containedCrewSpec } from "../axi/crewCommandTool";
import { APP_COMMAND_TOOL_NAME } from "../axi/names";
import type { SessionSpec } from "../session/session";
import type { BoundTool, ToolOutput } from "../session/tools";
import { type BranchApart, syncTaskClone } from "../workspace/taskClone";
import { taskCloneAt } from "../workspace/taskCloneFile";
import { PROJECT_BRANCH_REF } from "../workspace/workspaceRefs";
import { notEntered } from "./runtimeFacts";
import type { InsideTaskFiles, TaskEnvironments } from "./taskEnvironments";

// i18n-exempt: said to the first mate and an agent as an open's failure
const NOT_HERE =
  "This computer's Infinitary cannot open a container or virtual machine, so this task's commands have nowhere to run";

/**
 * A crewmate's spec as this computer opens it: with the task's container open
 * and every command going into it, or as it came for a task in a working
 * copy. A container that cannot open fails the session's open, so no command
 * ever runs on the computer in its place.
 */
export async function containedOpen(
  environments: Pick<TaskEnvironments, "open" | "refusal"> | undefined,
  spec: SessionSpec,
  folders: readonly string[],
): Promise<SessionSpec> {
  const { runsIn: runtime } = spec;
  if (!runtime) return spec;
  if (!environments) throw new Error(NOT_HERE);
  if (!backendEnters(spec.binding.backend)) throw new SaidError(notEntered(runtime));
  // A runtime makes a missing shared folder itself, as root on some computers.
  for (const folder of folders) await mkdir(folder, { recursive: true, mode: 0o700 });
  const { name, enter, inside } = await environments
    .open({
      taskId: spec.owner,
      runtime,
      cwd: spec.cwd,
      folders,
      ...(spec.scratch ? { lent: [spec.scratch] } : {}),
    })
    .catch(async (caught: unknown) => {
      // A runtime that stopped since the task began, as with its computer, is named with what helps.
      const refused = await environments.refusal(runtime, spec.owner);
      throw refused ? new SaidError(refused) : caught;
    });
  const contained = containedCrewSpec(spec, {
    enter,
    ...(runtime === CLOUD ? { runtime, name } : { runtime }),
    ...(inside ? { inside: { start: inside.start, give: () => inside.files.give() } } : {}),
  });
  const withFiles = (tool: BoundTool) => (inside ? aroundFiles(tool, inside.files) : tool);
  return {
    ...contained,
    tools: contained.tools.map((tool) => afterSync(withFiles(tool), spec.cwd)),
  };
}

/**
 * The app reads a task's commits in the project's repository, so its clone's
 * go there before each of the app's commands. One that cannot be read stops
 * no command, a report that says so among them: each reading that needs the
 * commits brings them itself and fails there. While the project's branch
 * holds commits the clone's lacks, each command also tells the crewmate to
 * merge them, since only its clone can hold both.
 */
function afterSync(tool: BoundTool, cwd: string): BoundTool {
  if (tool.name !== APP_COMMAND_TOOL_NAME) return tool;
  return {
    ...tool,
    run: async (params, signal) => {
      const apart = await cloneApart(cwd);
      const output = await tool.run(params, signal);
      return apart ? withApartWords(output, apart) : output;
    },
  };
}

const cloneApart = (cwd: string) =>
  syncTaskClone(cwd).catch((caught: unknown) => {
    console.warn(`[environments] the commits of ${cwd} did not come home:`, caught);
    return undefined;
  });

/**
 * The same for a task whose clone is its working copy on the computer, as one
 * that left its cloud sandbox: its app commands run from its own shell, or its
 * command tool, and each brings the clone's commits to the project first. Any
 * other working copy shares the project's repository and is left as it is.
 */
export function withCloneCommits(spec: SessionSpec): SessionSpec {
  if (!taskCloneAt(spec.cwd)) return spec;
  return {
    ...spec,
    tools: spec.tools.map((tool) => afterSync(tool, spec.cwd)),
    ...(spec.appCommands
      ? {
          appCommands: spec.appCommands.map((tool) => ({
            ...tool,
            run: async (params: unknown, signal?: AbortSignal) => {
              const apart = await cloneApart(spec.cwd);
              const output = await tool.run(params, signal);
              return apart ? withApartWords(output, apart) : output;
            },
          })),
        }
      : {}),
  };
}

/** Any of the app's tools can name a file, and the task's are inside (`TaskFiles`). */
function aroundFiles(tool: BoundTool, files: InsideTaskFiles): BoundTool {
  return {
    ...tool,
    run: async (params, signal) => {
      let missed: string | undefined;
      const output = await files.around(
        JSON.stringify(params) ?? "",
        () => tool.run(params, signal),
        ({ text }) => text,
        (caught) => {
          missed = caught instanceof Error ? caught.message : String(caught);
          console.warn("[environments] a task's files did not cross:", caught);
        },
      );
      if (missed === undefined) return output;
      // i18n-exempt: said to the crewmate with its command's answer, never shown to a person
      const words = `Not every file crossed between this task's container or virtual machine and the computer (${missed}), so this command may have read or written an older one.`;
      return { ...output, text: `${output.text}\n\n${words}` };
    },
  };
}

// i18n-exempt: said to the crewmate with its command's answer, never shown to a person
const withApartWords = (output: ToolOutput, { branch, tip }: BranchApart): ToolOutput => ({
  ...output,
  text: `${output.text}

The project's own branch ${branch} holds commits your clone's ${branch} does not, up to ${tip.slice(0, 10)}, such as ones a person made in the project's folder. Your commits stay off that branch, and nothing can merge them, until you merge those in: run "git merge ${PROJECT_BRANCH_REF}" on ${branch} in your clone.`,
});
