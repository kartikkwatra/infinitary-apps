import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";

// 32 arguments of 40 KiB add 1.25 MiB to the list, past the 1 MiB that spawnSync and execFileSync read
// by default, while each stays under Linux's 128 KiB limit on one argument.
const SHELLS = 32;
const ARGUMENT_BYTES = 40 * 1024;

export type LongProcessList = { shells: ChildProcess[]; end: () => Promise<void> };

/**
 * Starts shells holding long arguments, so `ps`'s list of every process's command passes 1 MiB on any
 * computer, as a Mac mini running about 2,650 processes printed 1.4 MB (INF-16547). `ps` lists processes by
 * process id, so one started after these comes after them unless the computer's process ids wrapped around
 * in between. A shell `leadsGroup` picks by its index leads its own process group (`detached`), numbered by
 * its own pid; the others stay in the caller's group.
 */
export async function longProcessList(
  leadsGroup: (shell: number) => boolean = () => false,
): Promise<LongProcessList> {
  const shells: ChildProcess[] = [];
  for (let shell = 0; shell < SHELLS; shell++) {
    // `read` waits on this test's pipe, so a shell ends when `end` closes it or the test's worker exits.
    const child = spawn(
      "/bin/sh",
      ["-c", "read line", "sh", `--holder-${shell}=${"x".repeat(ARGUMENT_BYTES)}`],
      { stdio: ["pipe", "ignore", "ignore"], detached: leadsGroup(shell) },
    );
    shells.push(child);
    await once(child, "spawn");
  }
  const end = async () => {
    await Promise.all(
      shells.map(async (shell) => {
        if (shell.exitCode !== null || shell.signalCode !== null) return;
        const exited = once(shell, "exit");
        shell.stdin?.end();
        await exited;
      }),
    );
  };
  return { shells, end };
}
