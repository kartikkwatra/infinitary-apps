import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_RUN,
  deviceScript,
  instrumentPassed,
  readInstrumentOutput,
} from "../scripts/android-instrument.ts";
import { keepFailure } from "../scripts/android-journeys.ts";
import { scratchDir } from "./helpers/scratchDirs";

// Both captures are from hosted runners (tests/fixtures/android-journeys/README.md).
const sceneTier = "com.getinfinitary.app.journeys.SceneTierJourney";
const quitLog = fileURLToPath(
  new URL("./fixtures/android-journeys/bridge-port-taken.log", import.meta.url),
);
const ranAndFailed = readFileSync(
  new URL("./fixtures/android-journeys/scene-tier-instrument.txt", import.meta.url),
  "utf8",
);

// The ask (INF-23552): the bridge writes why it quit into bridge.log, since release run 52729544681 stopped on a bridge
// that left an empty one. The script runs here under this computer's `sh`, with the emulator's own commands stood in for
// by programs that write down what they were given.
describe("the class's script on the emulator", () => {
  const run = {
    testClass: sceneTier,
    arguments: { joinLink: "infinitary://join?at=127.0.0.1:23582&key=a'b", shape: "phone-mid" },
    ports: [23582, 21103],
    follow: [{ control: "http://127.0.0.1:21103/token", path: "standby-state" }],
  };
  /** Runs the script with `bridge` as the body of its `app_process` and answers what the run left in its folder. */
  const onEmulator = (bridge: string, starts = 1) => {
    const folder = scratchDir("android-device-run-");
    const program = (name: string, body: string) =>
      writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const record = (name: string) => `for word in "$@"; do echo "$word"; done >> "$RUN/${name}"`;
    program("app_process", `${record("bridge-args")}\n${bridge}`);
    program("am", `echo "ready: $(ls "$RUN" | grep -c bridge.ready)"\n${record("am-args")}`);
    writeFileSync(join(folder, "run.sh"), deviceScript(run).replaceAll(DEVICE_RUN, folder));
    const env = { ...process.env, RUN: folder, PATH: `${folder}:${process.env.PATH}` };
    for (let start = 0; start < starts; start++)
      spawnSync("sh", [join(folder, "run.sh")], { env, timeout: 20_000 });
    const kept = (name: string) =>
      existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : undefined;
    return { kept, lines: (name: string) => kept(name)?.trimEnd().split("\n") };
  };
  // Its arguments: the folder app_process takes, the class, the computer, the ready file, then the ports.
  const listens = 'sleep 0.3; touch "$4"; exec sleep 20';

  it("starts the class once, only after the bridge listens, however often the runner sends the start", () => {
    const { kept, lines } = onEmulator(listens, 2);
    expect(kept("instrument.txt")).toBe("ready: 1\n");
    expect(lines("am-args")!.filter((word) => word === "instrument")).toHaveLength(1);
    expect(kept("done")).toBe("");
  });

  it("hands the bridge the home's ports and the class each argument whole", () => {
    const { lines } = onEmulator(listens);
    const [, bridge, computer, ready, ...home] = lines("bridge-args")!;
    expect(bridge).toBe("com.getinfinitary.kit.EmulatorLoopbackBridge");
    expect(computer).toBe("10.0.2.2");
    expect(ready).toMatch(/\/bridge\.ready$/);
    expect(home).toEqual(["23582,21103", "http://127.0.0.1:21103/token", "standby-state"]);
    const given = lines("am-args")!;
    expect(given).toContain("infinitary://join?at=127.0.0.1:23582&key=a'b");
    expect(given[given.indexOf("class") + 1]).toBe(sceneTier);
    expect(given[given.indexOf("shape") + 1]).toBe("phone-mid");
  });

  it("ends without the class when the bridge quits, and the run's failure is the bridge's own words", () => {
    const { kept } = onEmulator(`cat "${quitLog}"; exit 1`);
    expect(kept("am-args")).toBeUndefined();
    expect(kept("done")).toBe("");
    const read = readInstrumentOutput(kept("instrument.txt")!);
    expect(read.neverStarted).toBe(true);
    expect(read.runFailure).toContain("Could not listen at 127.0.0.1:41999");
    expect(instrumentPassed(read)).toBe(false);
  });
});

// The ask (INF-23552): a start its bridge ended keeps the emulator's device log, since release run 52729544681 kept only
// an empty bridge.log and nothing said what had stopped it. `adb` is a program on the PATH that writes down its words.
describe("what a class that failed leaves beside its report", () => {
  afterEach(() => vi.unstubAllEnvs());
  const deviceLogAfter = async (output: string) => {
    const kept = scratchDir("android-failure-");
    const bin = scratchDir("android-adb-");
    writeFileSync(join(bin, "adb"), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const noPictures = async () => ({ status: 1, stdout: "", stderr: "", bytes: Buffer.alloc(0) });
    await keepFailure(
      "com.getinfinitary.app.journeys.CardJourney",
      readInstrumentOutput(output),
      kept,
      noPictures,
    );
    const log = join(kept, "device-log.txt");
    return existsSync(log) ? readFileSync(log, "utf8") : undefined;
  };

  it("holds every buffer of the device's log when the bridge ended before the class started", async () => {
    const ended = `The bridge ended before it listened\n${readFileSync(quitLog, "utf8")}`;
    expect(await deviceLogAfter(ended)).toBe("logcat -d -b all -v threadtime\n");
  });

  it("holds no device log for a class that ran and failed", async () => {
    expect(await deviceLogAfter(ranAndFailed)).toBeUndefined();
  });
});
