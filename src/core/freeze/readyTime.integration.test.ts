import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { type FreezeLine, FreezeRecorder } from "./freezeRecorder";
import { armWatchdog } from "./watchdog";

// INF-17894: "Make each main-thread freeze record say how long that thread was
// ready to run but not running." These run the real threads against the real
// system; readyTime.test.ts holds the arithmetic and the unavailable answers.

const HOLD_MS = 800;

// Each case runs the recorder a second, then stalls it (docs/test-cohorts/ready-time.md).
vi.setConfig({ testTimeout: 10_000 });

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

/** The first stall of a recorder that has had time to start its threads, and what it says of the ready time. */
async function stallOf(hold: () => void) {
  armWatchdog();
  const path = join(scratchDir("infinitary-freeze-ready-"), "freezes.jsonl");
  let held = false;
  let tell: (line: FreezeLine) => void = () => {};
  const recorded = new Promise<FreezeLine>((resolve) => {
    tell = resolve;
  });
  const recorder = new FreezeRecorder({
    recordPath: path,
    childEnv: hostEnv(),
    onFreeze: (line) => {
      // A busy runner can stall the main thread before the hold does.
      if (held && "wallMs" in line && line.wallMs >= HOLD_MS) tell(line);
    },
  });
  undo.push(() => recorder.stop());
  recorder.start();
  await new Promise((done) => setTimeout(done, 1_000));
  held = true;
  hold();
  const line = await recorded;
  if (!line.ready || !("ms" in line.ready)) {
    throw new Error(`no ready time: ${JSON.stringify(line.ready)}`);
  }
  return { line, ready: line.ready };
}

function spin(): void {
  const until = performance.now() + HOLD_MS;
  while (performance.now() < until);
}

describe.runIf(process.platform !== "win32")("a real stall's ready time", () => {
  it("is next to none while the main thread waits for something else", async () => {
    const { ready } = await stallOf(() =>
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HOLD_MS),
    );
    expect(ready.ms).toBeLessThan(ready.overMs / 4);
  });

  it("and its processor time fill a stall that never waits", async () => {
    const { line, ready } = await stallOf(spin);
    expect(ready.ms + line.cpuMs).toBeGreaterThan(ready.overMs * 0.75);
  });
});

/** The main thread's time ready with no processor so far, as Linux itself counts it. */
const kernelReadyMs = () =>
  Number(readFileSync(`/proc/self/task/${process.pid}/schedstat`, "utf8").split(" ")[1]) / 1e6;

describe.runIf(process.platform === "linux")("a main thread kept from its processor", () => {
  it("was ready for as long as Linux's own count says", async () => {
    const taskset = (...args: string[]) =>
      execFileSync("taskset", args, { env: hostEnv(), encoding: "utf8" });
    const main = String(process.pid);
    const allowed = taskset("-cp", main).split(": ")[1]?.trim() ?? "";
    const one = allowed.split(/[-,]/)[0] ?? "";
    // The main thread alone shares one processor with three others that never rest.
    for (let each = 0; each < 3; each++) {
      const busy = spawn("taskset", ["-c", one, "sh", "-c", "while :; do :; done"], {
        env: hostEnv(),
        stdio: "ignore",
      });
      undo.push(() => busy.kill("SIGKILL"));
    }
    undo.push(() => taskset("-cp", allowed, main));
    taskset("-cp", one, main);
    let kernelMs = 0;
    const { line, ready } = await stallOf(() => {
      const before = kernelReadyMs();
      spin();
      kernelMs = kernelReadyMs() - before;
    });
    expect(kernelMs).toBeGreaterThan(line.wallMs / 3);
    const expected = (kernelMs * ready.overMs) / line.wallMs;
    expect(Math.abs(ready.ms - expected)).toBeLessThan(ready.overMs * 0.15);
  });
});
