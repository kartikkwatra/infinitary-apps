import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import { stopsWithoutWaiting } from "./stopWithoutWaiting";

// Outside bug #524: on a Mac, Electron's utilityProcess.kill() holds the main thread until the
// helper exits, 2 s or more for a helper stuck in a read. These helpers are real processes; the
// stand-in for Electron's handle only exposes its pid the way Electron does (cleared on exit)
// and records whether its own waiting kill() was reached.

const GRACE_MS = 300;
const started: ChildProcess[] = [];

afterEach(() => {
  for (const child of started.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
});

async function helper(ignoresSigterm: boolean) {
  const script = ignoresSigterm
    ? "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000);"
    : "process.stdout.write('ready'); setInterval(() => {}, 1000);";
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"] });
  started.push(child);
  await once(child.stdout, "data");
  const exited = once(child, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  let gone = false;
  void exited.then(() => {
    gone = true;
  });
  const electron = {
    waitingKills: 0,
    get pid() {
      return gone ? undefined : child.pid;
    },
    kill() {
      electron.waitingKills++;
      return false;
    },
  };
  return { electron, exited };
}

it("stops a helper that ignores SIGTERM without Electron's waiting kill, then SIGKILLs it after the grace", async () => {
  const { electron, exited } = await helper(true);
  const stoppable = stopsWithoutWaiting(electron, GRACE_MS);
  const from = performance.now();
  expect(stoppable.kill()).toBe(true);
  expect(performance.now() - from).toBeLessThan(GRACE_MS);
  const ended = await exited;
  expect(electron.waitingKills).toBe(0);
  expect(ended).toEqual([null, "SIGKILL"]);
  expect(performance.now() - from).toBeGreaterThanOrEqual(GRACE_MS);
});

it("stops a helper that ends on SIGTERM with SIGTERM alone", async () => {
  const { electron, exited } = await helper(false);
  expect(stopsWithoutWaiting(electron, GRACE_MS).kill()).toBe(true);
  expect(await exited).toEqual([null, "SIGTERM"]);
  expect(electron.waitingKills).toBe(0);
});

it("SIGKILLs a helper at once with a grace of 0, ignoring SIGTERM or not", async () => {
  const { electron, exited } = await helper(true);
  expect(stopsWithoutWaiting(electron, 0).kill()).toBe(true);
  expect(await exited).toEqual([null, "SIGKILL"]);
  expect(electron.waitingKills).toBe(0);
});

it("hands a helper with no pid, one already gone, to Electron's own kill", async () => {
  const { electron, exited } = await helper(false);
  const stoppable = stopsWithoutWaiting(electron, GRACE_MS);
  expect(stoppable.kill()).toBe(true);
  await exited;
  expect(stoppable.kill()).toBe(false);
  expect(electron.waitingKills).toBe(1);
});
