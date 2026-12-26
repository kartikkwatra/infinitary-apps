import { spawn } from "node:child_process";
import { accessSync, constants, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { withTaskShell } from "../hostEnv";
import { withCrewShell } from "./claudeCrewShell";

/**
 * INF-16408: after the app ended unexpectedly, and again after it restarted
 * for an update (INF-16252), Claude crewmates that resumed together got
 * "command not found" for the app's task commands, Node and pnpm in every
 * command. The client writes each session's
 * shell snapshot from the person's login shell and stops that shell after
 * 10 s; under that load the snapshot was cut before its last line, which sets
 * the client's search path again after the command's shell has run the
 * person's start-up files. Those reset it on the computer it happened on
 * (nix-darwin's /etc/zshenv), so the commands ran on the system's folders.
 *
 * Here one command runs the client's way (docs/claude-client.md, "A
 * crewmate's shell"): in the environment a Claude crewmate's session hands
 * its client, the shell runs the crew shell program with the client's
 * command line, which sources a snapshot cut where one was cut then, in a
 * shell whose start-up file sets the system's folders. The command still
 * runs on the search path the session handed its client.
 */

const BIN_DIR = resolve(__dirname, "../../../resources/axi-bin");

/** A snapshot the client cut after 10 s, as the computer it happened on kept it. */
const CUT_SNAPSHOT = [
  "# Snapshot file",
  "# Unset all aliases to avoid conflicts with functions",
  "unalias -a 2>/dev/null || true",
  "# Functions",
  "",
].join("\n");

/** What nix-darwin's /etc/zshenv leaves on the search path, less its own profiles. */
const SYSTEM_FOLDERS = "/usr/bin:/bin:/usr/sbin:/sbin";

const quoted = (text: string) => `'${text.split("'").join(`'\\''`)}'`;

function shellNamed(name: string): string | undefined {
  return ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/run/current-system/sw/bin"]
    .map((dir) => join(dir, name))
    .find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/**
 * Each shell's start-up file that every `-c` shell reads: zsh's `.zshenv`,
 * and for bash, which reads none for `-c`, the file `BASH_ENV` names.
 */
const SHELLS = [
  {
    name: "zsh",
    path: shellNamed("zsh"),
    startUp: (dir: string) => {
      writeFileSync(join(dir, ".zshenv"), `export PATH=${SYSTEM_FOLDERS}\n`);
      return { ZDOTDIR: dir };
    },
  },
  {
    name: "bash",
    path: shellNamed("bash"),
    startUp: (dir: string) => {
      const file = join(dir, "bash-env.sh");
      writeFileSync(file, `export PATH=${SYSTEM_FOLDERS}\n`);
      return { BASH_ENV: file };
    },
  },
];

function runAsTheClient(
  shellPath: string,
  startUp: Record<string, string>,
  dir: string,
): Promise<{ stdout: string; clientPath: string }> {
  const shell = { env: {}, path: [BIN_DIR] };
  const env = withCrewShell(
    withTaskShell(
      {
        PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
        HOME: dir,
        CLAUDE_CODE_SHELL: shellPath,
        ...startUp,
      },
      shell,
    ),
    shell,
  );
  const { CLAUDE_CODE_SHELL: clientShell, CLAUDE_CODE_SHELL_PREFIX: prefix } = env;
  if (!clientShell || !prefix) throw new Error("the session gave its client no crew shell");
  const snapshot = join(dir, "snapshot-cut.sh");
  writeFileSync(snapshot, CUT_SNAPSHOT);
  const command = `printf '%s\\n' "$PATH"; command -v infinitary-task-axi; command -v node`;
  // The client's command line, as a crewmate's `ps` read it on the installed 2.1.346.
  const line = [
    `source ${quoted(snapshot)} 2>/dev/null || true`,
    "{ \\builtin shopt -u extglob failglob || \\builtin setopt NO_EXTENDED_GLOB NO_BARE_GLOB_QUAL NO_BRACE_CCL NO_MAGIC_EQUAL_SUBST NO_RC_QUOTES NO_EQUALS; } >/dev/null 2>&1 || true",
    "{ \\builtin unalias -- 'which'; \\builtin unset -f -- 'which'; } >/dev/null 2>&1 || true",
    "{ \\builtin unalias -- 'unsetenv'; \\builtin unset -f -- 'unsetenv'; } >/dev/null 2>&1 || true",
    `eval ${quoted(command)} < /dev/null`,
    `pwd -P >| ${quoted(join(dir, "client-cwd"))}`,
  ].join(" && ");
  return new Promise((done, fail) => {
    const child = spawn(clientShell, ["-c", `${quoted(prefix)} ${quoted(line)}`], {
      cwd: dir,
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.on("error", fail);
    child.on("exit", () => done({ stdout, clientPath: env.PATH ?? "" }));
  });
}

describe("a Claude crewmate's command whose shell snapshot the client cut short", () => {
  for (const one of SHELLS) {
    it.skipIf(!one.path)(`runs in ${one.name} on its client's search path`, async () => {
      const dir = scratchDir(`infinitary-crew-shell-path-${one.name}-`);
      const { stdout, clientPath } = await runAsTheClient(one.path ?? "", one.startUp(dir), dir);
      expect(stdout.split("\n")).toEqual([
        clientPath,
        join(BIN_DIR, "infinitary-task-axi"),
        process.execPath,
        "",
      ]);
    });
  }
});
