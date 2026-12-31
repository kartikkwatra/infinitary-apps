import { spawn } from "node:child_process";
import { once } from "node:events";
import { crewPrograms, guardsCrewPrograms } from "../../src/core/placed/crewPrograms";
import type { RunningGroup } from "../../src/core/placed/loadLine";
import { processRoots } from "../../src/core/placed/processRoots";
import { ShellGroups } from "../../src/core/placed/shellGroups";
import { macMemory } from "../../src/core/silence/macMemory";
import { startServerGuard } from "../../src/core/silence/serverSide";
import { forkChildProcess } from "../../src/core/sql/forkChildProcess";

/**
 * A server with the app's own guard outside it, for a test to pause
 * (src/core/silence/guardProcess.integration.test.ts) or to run crew programs
 * in (memoryGuard.integration.test.ts): it answers each message by running
 * it, and says each line its guard has for Activity and each stop it has for
 * a crewmate. One given a program for Task Scheduler's is started again only
 * by asking that.
 */
const START_LABEL = "Infinitary guard's test";
const [, , guardEntry = "", dataDir = "", speed = "1", run = "", schtasks, reading] = process.argv;
const guard = startServerGuard({
  host: {
    spawner: forkChildProcess(guardEntry),
    speed: Number(speed),
    ...(reading ? { reading } : {}),
  },
  dataDir,
  run,
  startsAgain: schtasks ? { by: "asked", schtasks, label: START_LABEL } : { by: "itself" },
  log: `${dataDir}/guard.log`,
});
guard.tells(({ outcome, silentMs }) => process.send?.({ outcome, silentMs }) ?? false);
guard.tellsStops((stop) => process.send?.({ stop }) ?? false);

/** A program that holds `mb` until it is stopped, or ends itself after two minutes. */
const HOLDS = '$n = shift; $x = "x" x ($n << 20); sleep 120;';
/** The same as a group of its own under a program that never collects it once it ended. */
const NEVER_COLLECTS = `if ($pid = fork) { $| = 1; print "$pid\\n"; sleep 120; exit } setpgrp; ${HOLDS}`;

const shellGroups = new ShellGroups();
const running: RunningGroup[] = [];
let heardRuns: (now: readonly RunningGroup[]) => void = () => {};
guardsCrewPrograms({
  shellGroups,
  loadLine: {
    followRunning: (listener) => {
      heardRuns = listener;
      return () => {};
    },
  },
});

type Holds = {
  /** How the app knows it; `none` is a program the app started for no task. */
  as: "command" | "session" | "shell" | "run" | "none";
  owner: string;
  mb: number;
  declaredMb?: number;
  uncollected?: boolean;
};

/** Starts it as the app starts a crew program, in a process group of its own, and answers its number. */
async function holds({ as, owner, mb, declaredMb = 0, uncollected }: Holds): Promise<number> {
  const child = spawn("/usr/bin/perl", ["-e", uncollected ? NEVER_COLLECTS : HOLDS, String(mb)], {
    detached: true,
    stdio: ["ignore", uncollected ? "pipe" : "ignore", "ignore"],
  });
  const pid =
    uncollected && child.stdout ? Number((await once(child.stdout, "data"))[0]) : (child.pid ?? 0);
  const started = new Date(Number(macMemory().program(pid)?.birth) * 1_000).toISOString();
  if (as === "command") processRoots.add(pid, owner);
  else if (as === "session") processRoots.add(pid, owner, "session");
  else if (as === "shell") shellGroups.add(pid, owner, started);
  else if (as === "run") {
    const declaredBytes = declaredMb * 1024 ** 2;
    running.push({ id: `run-${pid}`, group: pid, started, owner, declaredBytes });
    heardRuns([...running]);
  }
  return pid;
}
Object.assign(globalThis, { holds, crewPrograms });

process.on("message", async (source) => {
  // biome-ignore lint/security/noGlobalEval: the test's own text, run in a program it made for that.
  const answer = await globalThis.eval(String(source));
  process.send?.({ answer });
});
// A real server's main thread is never without work of its own.
setInterval(() => {}, 100);
process.send?.({ answer: "ready" });
