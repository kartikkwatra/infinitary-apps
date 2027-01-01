/**
 * Installs the SDK packages the emulator action installs, before it runs, trying again when an install fails
 * (docs/testing.md, "The Android check on request"):
 *
 *   node scripts/android-sdk-install.ts [<API level>]
 *
 * With no API level it installs the one every shape runs; android.yml's older Android jobs name theirs.
 * The action (`reactivecircus/android-emulator-runner`) installs its packages with one sdkmanager call each and no second
 * try. A download that arrives cut short fails sdkmanager's unzip ("Error on ZipFile unknown archive", exit 1), and the
 * job with it, before the emulator boots. sdkmanager keeps nothing of the broken download, so the same call again fetches
 * the whole file. Once this has installed them, the action's own calls find each package current and download nothing.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SYSTEM_IMAGE, systemImage } from "./android-devices.ts";

/** The action android.yml runs, at the commit whose install list (its `src/sdk-installer.ts`) `EMULATOR_PACKAGES` copies. */
export const EMULATOR_ACTION = "reactivecircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d";

/**
 * What that action installs for android.yml's `api-level`, `target` and `arch`: its build tools (`BUILD_TOOLS_VERSION`),
 * platform tools, the API level's platform, the emulator and the system image, every one from the stable channel.
 */
export const EMULATOR_PACKAGES = [
  "build-tools;37.0.0",
  "platform-tools",
  "platforms;android-36",
  "emulator",
  SYSTEM_IMAGE,
] as const;

/** The same install list for an older Android version's emulator. */
export const emulatorPackages = (api: number): string[] =>
  EMULATOR_PACKAGES.map((name) =>
    name === SYSTEM_IMAGE ? systemImage(api) : name.startsWith("platforms;") ? `platforms;android-${api}` : name,
  );

/** A corrupt download has come one at a time, once in a run of 20 jobs; three tries cost at most two more downloads. */
export const TRIES = 3;

/** A moment for the download service between a failed try and the next. */
export const PAUSE_MS = 10_000;

/**
 * Runs `sdkmanager --install <packages> --channel=0` until it exits 0, at most `tries` times, and throws once every try
 * failed. sdkmanager's own output, its warning naming the package that failed among it, goes to the job's log.
 */
export async function installSdkPackages({
  sdkmanager,
  packages = EMULATOR_PACKAGES,
  tries = TRIES,
  pauseMs = PAUSE_MS,
  log = console.log,
}: {
  sdkmanager: string;
  packages?: readonly string[];
  tries?: number;
  pauseMs?: number;
  log?: (line: string) => void;
}): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const ran = spawnSync(sdkmanager, ["--install", ...packages, "--channel=0"], { stdio: ["ignore", "inherit", "inherit"] });
    if (ran.status === 0) return;
    const ended = ran.error ? ran.error.message : `exited with ${ran.status ?? ran.signal}`;
    if (attempt >= tries) throw new Error(`sdkmanager ${ended} on each of its ${tries} tries to install ${packages.join(" ")}`);
    log(`sdkmanager ${ended} on try ${attempt} of ${tries}; trying again in ${pauseMs / 1000} s.`);
    await sleep(pauseMs);
  }
}

async function main() {
  const api = process.argv[2];
  if (api !== undefined && !/^\d+$/.test(api)) throw new Error("usage: node scripts/android-sdk-install.ts [<API level>]");
  const root = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  if (!root) throw new Error("ANDROID_HOME names no Android SDK");
  const sdkmanager = join(root, "cmdline-tools/latest/bin/sdkmanager");
  execFileSync(sdkmanager, ["--licenses"], { input: "y\n".repeat(50), stdio: ["pipe", "ignore", "inherit"] });
  await installSdkPackages({ sdkmanager, packages: api === undefined ? EMULATOR_PACKAGES : emulatorPackages(Number(api)) });
}

if (process.argv[1] === import.meta.filename) await main();
