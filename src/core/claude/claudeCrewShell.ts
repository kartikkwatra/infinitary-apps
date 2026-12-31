import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CREW_ENTER_ENV, CREW_SHELL_PATH_ENV, CREW_SHELL_PROGRAM } from "../axi/names";
import { hostPlatform } from "../platform";
import type { TaskShell } from "../session/session";
import type { ClaudeModePolicy } from "./claudePermissionMode";

/**
 * A Claude crewmate's shell commands run through the app's crew shell
 * program (docs/axi-commands.md, "Never the crew's"; docs/claude-client.md,
 * "A crewmate's shell"). The client starts each command's shell in a
 * process group of its own, which the app would never learn; with
 * `CLAUDE_CODE_SHELL_PREFIX` naming the program, the client runs
 * `'<program>' '<command>'` in that shell, and the program tells the task
 * channel its process number before it runs the command, so the command
 * door refuses what the command leaves running until its task closes.
 *
 * The program runs the command in `CLAUDE_CODE_SHELL`, so that variable
 * names the shell the client itself chooses first: its own setting when it
 * names a bash or zsh that runs, then the person's login shell when it is
 * one, then the system's zsh or bash, in the client's order, and where the
 * system's folders hold neither, NixOS's system profile or the search path's
 * (INF-10275). On Windows the client runs every command in Git Bash, so the variable is left alone and
 * the program runs the command in Git Bash's own bash. A prefix the person
 * set for their own client is theirs, and stays; a program path the client
 * would split at ` -` gets no prefix.
 *
 * Elsewhere the program also puts the client's search path back ahead of
 * the command (`CREW_SHELL_PATH_ENV`): the command's shell runs the person's
 * start-up files first, which may set another, and the client's shell
 * snapshot that sets it again can lack that line, since the client stops
 * writing the snapshot after 10 s when start-up files run slowly, as when
 * many sessions start at once after the app restarts (INF-16408).
 *
 * A task whose commands run in a container (`TaskShell.enter`) has only this
 * way in, so the program is used whatever prefix the person set, and a
 * client it cannot be given to opens no session.
 */
export function withCrewShell(
  env: NodeJS.ProcessEnv,
  shell: Pick<TaskShell, "path" | "enter"> | undefined,
  runs: (path: string) => boolean = isProgram,
): NodeJS.ProcessEnv {
  if (!shell || (env.CLAUDE_CODE_SHELL_PREFIX && !shell.enter)) return env;
  const program = shell.path
    .map((dir) => join(dir, CREW_SHELL_PROGRAM))
    .find((path) => !path.includes(" -") && runs(path));
  if (program && hostPlatform() === "win32") return { ...env, CLAUDE_CODE_SHELL_PREFIX: program };
  const clientShell = program ? crewClientShell(env, runs) : undefined;
  if (!program || !clientShell) {
    if (shell.enter) throw new Error(NO_WAY_IN);
    return env;
  }
  return {
    ...env,
    CLAUDE_CODE_SHELL: clientShell,
    CLAUDE_CODE_SHELL_PREFIX: program,
    ...(shell.enter
      ? { [CREW_ENTER_ENV]: shell.enter }
      : { [CREW_SHELL_PATH_ENV]: env.PATH ?? "" }),
  };
}

// i18n-exempt: why a session did not open, said to the first mate
const NO_WAY_IN =
  "This task's commands run in a container or virtual machine, and Infinitary's shell program for the Claude client is not available here, so its session did not open.";

/**
 * Refuses a container's task a client whose managed policy its calls would
 * escape: one that runs every command through a program of its own, or, with
 * the working copy inside, one that judges single calls, since the client
 * skips its rules about a call the app's tools run and gives its hooks
 * another tool's name for it.
 */
export function refusePolicyEscape(
  shell: Pick<TaskShell, "path" | "enter" | "inside"> | undefined,
  policy: Pick<ClaudeModePolicy, "shellPrefix" | "judgesCalls">,
): void {
  if (shell?.enter && policy.shellPrefix) throw new Error(POLICY_PREFIX);
  if (shell?.inside && policy.judgesCalls) throw new Error(POLICY_JUDGES);
}

// i18n-exempt: why a session did not open, said to the first mate
const POLICY_PREFIX =
  "A Claude Code policy on this computer runs every command through its own program (CLAUDE_CODE_SHELL_PREFIX), so this task's commands could not enter its container or virtual machine. Start this task with another provider's model, or set its project to run in a working copy.";

// i18n-exempt: why a session did not open, said to the first mate
const POLICY_JUDGES =
  "A Claude Code policy on this computer has rules, hooks or a sandbox for single file and command calls, and Claude's client skips some of them for calls that run inside this task's container or virtual machine and gives the hooks another tool's name. Start this task with another provider's model, or set its project to run in a working copy.";

/** The shell the Claude client picks first for its commands, in its own order. */
function crewClientShell(
  env: NodeJS.ProcessEnv,
  runs: (path: string) => boolean,
): string | undefined {
  const named = [env.CLAUDE_CODE_SHELL, env.SHELL].filter(
    (path): path is string => !!path && (path.includes("bash") || path.includes("zsh")),
  );
  const names = env.SHELL?.includes("bash") ? ["bash", "zsh"] : ["zsh", "bash"];
  const fixed = ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
  // NixOS keeps its shells in its system profile, in none of the fixed folders.
  const elsewhere = [
    "/run/current-system/sw/bin",
    ...(env.PATH ?? "").split(delimiter).filter((dir) => dir.startsWith("/")),
  ];
  const system = [fixed, elsewhere].flatMap((dirs) =>
    names.flatMap((name) => dirs.map((dir) => join(dir, name))),
  );
  return [...named, ...system].find(runs);
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
