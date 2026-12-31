/**
 * Captures the Play listing's screens in one of Google's Play emulator profiles, for `android-play-pictures.yml`
 * (docs/android.md, "The listing"):
 *
 *   node scripts/android-play-capture.ts <profile> <output folder> <share>/<shares>
 *
 * It takes one share of the listing's languages, so that several jobs take them all. Each language joins a disposable test home of its own, which carries the launch video's made-up work in that language
 * (tests/helpers/phoneLaunchWorld.ts), as a journey joins one (scripts/android-journeys.ts). A tablet or foldable screen
 * is a finished listing picture; a phone's screens are kept under `screens/<locale>` of the output folder, for
 * scripts/play-store-pictures.ts to put their headlines above.
 *
 * The hosted emulator's adb link drops for a moment now and then, and each step reads through a drop as the journeys do
 * (scripts/android-adb-link.ts): the Android CLI gives up its boot wait at a closed link, so the wait is finished here;
 * no capture starts until the new emulator's first boot has let go of its processors (`firstBootOver`);
 * each language's `PlayListingCapture` runs on the emulator detached from the link (scripts/android-instrument.ts); and its pictures arrive as one tar
 * stream that must match the digest the emulator takes of the same stream, read again only when the watch saw a drop.
 *
 * A capture that fails keeps what says why under `failure/<locale>-<shape>` of the output folder, which the workflow
 * uploads with the pictures as `play-partial-<profile>-<share>-attempt-<n>` (`keepFailure`).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEVICE_BRIDGE_APK, DEVICE_RUN, deviceScript } from "./android-instrument.ts";
import { portsOf, startHome, stopHome } from "./android-journeys.ts";
import { type AdbLink, adbAsync, adbLink, BACK_MS, throughDrop, watchLink } from "./android-adb-link.ts";
import { LISTING_LANGUAGES } from "./android-release.ts";

const PACKAGE = "com.getinfinitary.app";
/** Where `PlayListingCapture` leaves a language's pictures, under the app's own data folder. */
const PICTURES = "files/play-listing";
/** Where a failed `PlayListingCapture` leaves the screen and its nodes as they stood when it failed. */
const MOMENT = "files/play-failure";
/** How long a new emulator may take over its first boot's work, which took 73 to 205 s on hosted machines. */
const FIRST_BOOT_MS = 600_000;
/** How many readings in a row, four seconds apart, find the processors idle once that work is over. */
const QUIET_READINGS = 5;
/** The Android CLI's own boot wait, which the capture finishes when the CLI gave up at a drop. */
export const BOOT_MS = 240_000;

/** One word for the emulator's `sh`, quoted whole. */
const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Waits until the emulator says it has booted (`sys.boot_completed` is 1), through any drop, within `limitMs`. The
 * Android CLI's `emulator start` fails its wait at the first closed link while the emulator boots on, so after that
 * failure this answer is the boot's receipt.
 */
export async function finishBoot(
  link: Pick<AdbLink, "run" | "now">,
  pause: (ms: number) => Promise<unknown> = sleep,
  limitMs = BOOT_MS,
): Promise<void> {
  const until = link.now() + limitMs;
  while (link.now() < until) {
    const answer = await link.run(["shell", "getprop", "sys.boot_completed"], 30_000);
    if (answer.status === 0 && answer.stdout.trim() === "1") return;
    await pause(2000);
  }
  throw new Error(`The emulator did not finish booting within ${limitMs / 1000} s`);
}

/** The emulator's processor time since it started, in ticks: all of it, and the idle part, which includes waits on its disk. */
async function processorTime(link: AdbLink): Promise<{ all: number; idle: number }> {
  const read = (await throughDrop(link, ["shell", "head -n 1 /proc/stat"])).stdout;
  // `cpu user nice system idle iowait irq softirq steal`, then guest time that user already counts (proc_stat(5)).
  const ticks = /^cpu +(\d+(?: \d+){7})/.exec(read)?.[1]?.split(" ").map(Number);
  if (ticks === undefined) throw new Error(`The emulator's processor time was ${JSON.stringify(read)}`);
  return { all: ticks.reduce((sum, part) => sum + part, 0), idle: (ticks[3] ?? 0) + (ticks[4] ?? 0) };
}

/**
 * Waits until a new emulator has done its first boot's work. `sys.boot_completed` comes before it: Play services, the
 * other system apps and their compiler then hold every processor for up to three and a half minutes more. An app started
 * under them gets too little time to start, and Android ends one that takes too long ("failed to complete startup"),
 * which the test runner reports as "Process crashed". The work comes in waves, so one idle reading is no end of it: the
 * processors have to stay half idle or more through `QUIET_READINGS` readings in a row.
 */
export async function firstBootOver(
  link: AdbLink,
  pause: (ms: number) => Promise<unknown> = sleep,
  limitMs = FIRST_BOOT_MS,
): Promise<void> {
  const began = link.now();
  let before = await processorTime(link);
  for (let quiet = 0; quiet < QUIET_READINGS; ) {
    if (link.now() - began >= limitMs)
      throw new Error(`The emulator's first boot still held its processors after ${limitMs / 1000} s`);
    await pause(4000);
    const now = await processorTime(link);
    quiet = (now.idle - before.idle) / (now.all - before.all) >= 0.5 ? quiet + 1 : 0;
    before = now;
  }
  console.log(`The emulator's first boot was over ${Math.round((link.now() - began) / 1000)} s after the app was installed`);
}

/**
 * Reads the pictures one language's capture left in `folder`, as a tar archive, or none when it left none. The emulator
 * first takes the SHA-256 of the same archive, which tar writes the same way each time for files that have not changed;
 * an archive that arrived cut short or changed is read again only when the watch saw a drop since it was asked for, and
 * otherwise fails the capture.
 */
export async function readPictures(link: AdbLink, folder = PICTURES): Promise<Buffer | undefined> {
  const there = await throughDrop(link, [
    "shell",
    `run-as ${PACKAGE} sh -c ${quoted(`if [ -d ${folder} ]; then echo yes; else echo no; fi`)}`,
  ]);
  if (there.stdout.trim() !== "yes") return undefined;
  const digest = await throughDrop(link, [
    "shell",
    `run-as ${PACKAGE} sh -c ${quoted(`tar -C ${folder} -cf - . | sha256sum`)}`,
  ]);
  const expected = /^[0-9a-f]{64}\b/.exec(digest.stdout.trim())?.[0];
  if (expected === undefined) throw new Error(`The emulator's digest of the pictures was ${JSON.stringify(digest.stdout)}`);
  for (let read = 1; ; read += 1) {
    const sent = link.now();
    const archive = await link.run(["exec-out", "run-as", PACKAGE, "tar", "-C", folder, "-cf", "-", "."]);
    const got = createHash("sha256").update(archive.bytes).digest("hex");
    if (archive.status === 0 && got === expected) return archive.bytes;
    const why = `${archive.bytes.length} bytes with digest ${got}, not the emulator's ${expected} (adb exited ${archive.status})`;
    if (read > 1 || !link.droppedSince(sent)) throw new Error(`The pictures arrived as ${why} while the adb link held`);
    console.log(`The adb link dropped while the pictures were read: ${why}; reading them again once it is back`);
    if ((await link.run(["wait-for-device"], BACK_MS)).status !== 0)
      throw new Error(`The emulator was not back within ${BACK_MS / 60_000} minutes of a drop`);
  }
}

/**
 * Runs one language's capture on the emulator detached from the adb link, as a journey class runs
 * (scripts/android-instrument.ts), and answers its raw output once it is done; a drop only fails a question about it.
 */
async function instrumentDetached(link: AdbLink, scratch: string, run: Parameters<typeof deviceScript>[0]): Promise<string> {
  const script = join(scratch, "run.sh");
  writeFileSync(script, deviceScript(run));
  await throughDrop(link, ["shell", `rm -rf ${DEVICE_RUN} && mkdir -p ${DEVICE_RUN}`]);
  await throughDrop(link, ["push", script, `${DEVICE_RUN}/run.sh`]);
  await throughDrop(link, ["shell", `setsid sh ${DEVICE_RUN}/run.sh < /dev/null > /dev/null 2>&1 &`]);
  for (;;) {
    const asked = await link.run(["shell", `if [ -e ${DEVICE_RUN}/done ]; then echo done; else echo running; fi`], 60_000);
    if (asked.status === 0 && asked.stdout.trim() === "done") break;
    if (asked.status !== 0 && (await link.run(["wait-for-device"], BACK_MS)).status !== 0)
      throw new Error(`The emulator was not back within ${BACK_MS / 60_000} minutes of a drop`);
    await sleep(1000);
  }
  return (await throughDrop(link, ["shell", `cat ${DEVICE_RUN}/instrument.txt`])).stdout;
}

/** The emulator's display id at `index` (from 1) in SurfaceFlinger's list, which names the inner display first. */
export function displayAt(listing: string, index: number): string {
  const display = listing.split(/\r?\n/)[index - 1]?.trim().split(/\s+/)[1];
  if (display === undefined || !/^\d+$/.test(display))
    throw new Error(`SurfaceFlinger lists no display ${index}: ${JSON.stringify(listing)}`);
  return display;
}

function cli(...args: string[]) {
  const result = spawnSync("android", args, { stdio: "inherit" });
  return result.status === 0;
}

/** Unpacks a tar archive the emulator sent into `target`. */
function unpack(archive: Buffer, target: string) {
  mkdirSync(target, { recursive: true });
  const unpacked = spawnSync("tar", ["-xf", "-", "-C", target], { input: archive, stdio: ["pipe", "inherit", "inherit"] });
  if (unpacked.status !== 0) throw new Error(`tar could not unpack ${target}`);
}

/** `screencap`'s arguments for the display a capture reads, or for the only one. */
const onDisplay = (display: string) => (display === "none" ? [] : ["-d", display]);

/**
 * Keeps what a failed capture leaves behind in `folder`: the screen and its nodes as the test failed, which only the
 * test can read since its activity closes with it, then the emulator's log, crash trace, reason for each end of the
 * app's process, crash records, windows and screen. A process that crashed leaves no moment of its own. A reading that
 * fails leaves its error beside the others, so the capture's own failure is still the one the job ends with. The crash
 * trace and the process's ends go to the job's log too, which outlasts the artifact.
 */
export async function keepFailure(link: AdbLink, folder: string, display: string): Promise<void> {
  mkdirSync(folder, { recursive: true });
  const missed = (name: string, why: string) => writeFileSync(join(folder, `${name}.unread.txt`), `${why}\n`);
  try {
    const moment = await readPictures(link, MOMENT);
    if (moment === undefined) missed("moment", "The test left no picture of its failure, as when its process ended first");
    else unpack(moment, join(folder, "moment"));
  } catch (error) {
    missed("moment", String(error));
  }
  const readings: [name: string, args: string[], logged?: "logged"][] = [
    ["device-log.txt", ["logcat", "-d", "-b", "all", "-v", "threadtime"]],
    ["crash-trace.txt", ["logcat", "-d", "-b", "crash", "-v", "threadtime"], "logged"],
    ["process-ends.txt", ["shell", `dumpsys activity exit-info ${PACKAGE}`], "logged"],
    ["crash-records.txt", ["shell", "dumpsys dropbox --print"]],
    ["windows.txt", ["shell", "dumpsys window displays"]],
    ["screen.png", ["exec-out", "screencap", "-p", ...onDisplay(display)]],
  ];
  for (const [name, args, logged] of readings) {
    const read = await link.run(args, 120_000);
    writeFileSync(join(folder, name), read.bytes);
    if (read.status !== 0) missed(name, `adb ${args.join(" ")} exited ${read.status}: ${read.stderr}`);
    if (logged) console.log(`${name}\n${read.stdout}`);
  }
  console.log(`The failed capture's log, crash trace and pictures are kept under ${folder}`);
}

/** A test home one language's capture joins: its join link, its control address, the panel's own words, and its end. */
export type LaunchHome = { link: string; control: string; panel: string; stop: () => Promise<void> };

/** Starts a disposable test home on the launch video's made-up work, in the catalog's `language`. */
export async function launchHome(scratch: string, language: string): Promise<LaunchHome> {
  const { child, control } = await startHome(scratch, false, ["--launch"]);
  try {
    const ask = async (command: string, body?: string) => {
      const answer = await fetch(`${control}/${command}`, { method: "POST", body });
      const said = await answer.text();
      if (!answer.ok) throw new Error(`The test home refused ${command} with ${answer.status}: ${said}`);
      return JSON.parse(said) as { link: string; panel: string };
    };
    const { panel } = await ask("launch-world", language);
    const { link } = await ask("link");
    return { link, control, panel, stop: () => stopHome(child) };
  } catch (error) {
    await stopHome(child);
    throw error;
  }
}

/** A picture set of one emulator: the shape the test captures, where its pictures go, and what the display is set to. */
export type PictureSet = {
  shape: string;
  /** The listing's graphics folder, or none for a phone's screens, which still want their headlines. */
  folder?: string;
  /** The display's place in SurfaceFlinger's list, for a foldable's two. */
  display?: number;
};

/** The listing languages of one share, such as `2/3`: every language falls in exactly one of a whole set of shares. */
export function shareOf(share: string): string[] {
  const [, part = 0, parts = 0] = (/^(\d+)\/(\d+)$/.exec(share) ?? []).map(Number);
  if (part < 1 || part > parts) throw new Error(`${share} is no share of the languages, such as 1/3`);
  return LISTING_LANGUAGES.map(([locale]) => locale).filter((_, index) => index % parts === part - 1);
}

/** Captures one shape in each of `locales`, one language after another. */
export async function capture(
  link: AdbLink,
  scratch: string,
  output: string,
  { shape, folder, display: index }: PictureSet,
  locales: readonly string[],
  start: (scratch: string, language: string) => Promise<LaunchHome> = launchHome,
) {
  const shell = (command: string) => throughDrop(link, ["shell", command]);
  const display = index === undefined ? "none" : displayAt((await shell("dumpsys SurfaceFlinger --display-id")).stdout, index);
  for (const [locale, language, catalog] of LISTING_LANGUAGES) {
    if (!locales.includes(locale)) continue;
    const home = await start(scratch, catalog);
    try {
      await shell(`pm clear ${PACKAGE}`);
      await shell(`cmd locale set-app-locales ${PACKAGE} --user 0 --locales ${language}`);
      // The journeys' own teardown puts the emulator back in light with its rotation free, so each language sets them.
      await shell("cmd uimode night yes");
      await shell("wm user-rotation lock 0");
      const result = await instrumentDetached(link, scratch, {
        testClass: "com.getinfinitary.app.store.PlayListingCapture",
        arguments: {
          joinLink: home.link,
          control: home.control,
          listingShape: shape,
          catalogLanguage: catalog,
          panelWords: home.panel,
          captureDisplay: display,
        },
        ports: portsOf(home.link, home.control),
        follow: [],
      });
      console.log(`${locale} ${shape}\n${result}`);
      const pictures = await readPictures(link);
      if (pictures !== undefined)
        unpack(pictures, folder ? join(output, "listings", locale, "graphics", folder) : join(output, "screens", locale));
      // ADB can return success for a failed instrumentation case; the runner's completed case is the receipt.
      if (!/^OK \(1 test\)$/m.test(result)) throw new Error(`${locale}'s ${shape} capture did not pass`);
    } catch (error) {
      await keepFailure(link, join(output, "failure", `${locale}-${shape}`), display);
      throw error;
    } finally {
      await home.stop();
    }
  }
}

async function main() {
  const [profile, output, share] = process.argv.slice(2);
  if (!profile || !output || !share)
    throw new Error("Usage: node scripts/android-play-capture.ts <profile> <output folder> <share>/<shares>");
  const locales = shareOf(share);
  const apks = join(process.env.RUNNER_TEMP ?? tmpdir(), "play-apks");
  const scratch = join(tmpdir(), `play-capture-${profile}`);
  mkdirSync(scratch, { recursive: true });
  if (!cli("emulator", "create", profile)) throw new Error(`The Android CLI could not create ${profile}`);
  try {
    if (!cli("emulator", "start", "--headless", "--cold", profile)) {
      console.log("The Android CLI's boot wait failed; waiting for the boot through the adb link");
      await finishBoot({ run: adbAsync, now: Date.now });
    }
    const watch = watchLink();
    const link = adbLink(watch);
    const shell = (command: string) => throughDrop(link, ["shell", command]);
    try {
      // The emulator's own log buffers hold a few minutes; a failure in a sweep's last language still reads from its boot.
      await throughDrop(link, ["logcat", "-G", "16M"]);
      // A locale sweep can outlast the emulator's idle screen timeout between fold postures.
      await shell("svc power stayon true");
      await throughDrop(link, ["install", join(apks, "app-debug.apk")]);
      await throughDrop(link, ["install", join(apks, "app-debug-androidTest.apk")]);
      await throughDrop(link, ["push", join(apks, "app-debug-androidTest.apk"), DEVICE_BRIDGE_APK]);
      // Drawn through OpenGL, this emulator's software GPU repeats a strip of a card's page 768 pixels further down, or
      // leaves a line out. The app takes the renderer as it starts, and every language starts it afresh.
      await shell("setprop debug.hwui.renderer skiavk");
      await shell("settings put global sysui_demo_allowed 1");
      await shell("settings put global window_animation_scale 0");
      await shell("settings put global transition_animation_scale 0");
      await shell("settings put global animator_duration_scale 0");
      await shell("settings put system fold_lock_behavior_setting stay_awake_on_fold_key");
      try {
        await firstBootOver(link);
      } catch (error) {
        await keepFailure(link, join(output, "failure", "first-boot"), "none");
        throw error;
      }
      const take = (set: PictureSet) => capture(link, scratch, output, set, locales);
      switch (profile) {
        // Google features listings whose phone pictures are 9:16 and whose tablet pictures are 16:9, so these two draw
        // on a display of that shape.
        case "medium_phone":
          await shell("wm size 1080x1920");
          await take({ shape: "phone" });
          break;
        case "medium_tablet":
          await shell("wm size 2560x1440");
          // At the profile's own 320 the 16:9 display is too low for a whole card beside the message box.
          await shell("wm density 272");
          await take({ shape: "tablet", folder: "ten-inch-screenshots" });
          break;
        case "foldable_1_1":
          await throughDrop(link, ["emu", "unfold"]);
          await take({ shape: "square-inner", folder: "foldable-screenshots", display: 1 });
          break;
        case "foldable_4_3":
          await throughDrop(link, ["emu", "unfold"]);
          await take({ shape: "wide-inner", folder: "foldable-screenshots", display: 1 });
          await throughDrop(link, ["emu", "fold"]);
          await shell("input keyevent KEYCODE_WAKEUP");
          await shell("wm dismiss-keyguard");
          await take({ shape: "wide-outer", folder: "foldable-screenshots", display: 2 });
          break;
        default:
          throw new Error(`Unknown Play screenshot profile: ${profile}`);
      }
    } finally {
      await watch.stop();
    }
  } catch (error) {
    const emulatorLog = join(homedir(), ".android", profile, "emulator.log");
    if (existsSync(emulatorLog)) {
      mkdirSync(join(output, "failure"), { recursive: true });
      copyFileSync(emulatorLog, join(output, "failure", "emulator.log"));
    }
    throw error;
  } finally {
    cli("emulator", "stop", profile);
  }
}

if (process.argv[1] === import.meta.filename) await main();
