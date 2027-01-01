import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdbAnswer, AdbLink } from "../scripts/android-adb-link.ts";
import {
  capture,
  finishBoot,
  firstBootOver,
  readPictures,
  shareOf,
} from "../scripts/android-play-capture.ts";
import { CLAIMED_PORTS } from "./helpers/claimedPort";
import { loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

// The ask (INF-16913's answer, "fix six flakes nobody owns"): the Play listing capture failed twice in run 51301919616
// at a moment the hosted emulator's adb link closed. The foldable_1_1 job's Android CLI gave up its boot wait at
// "'closed' error on device serial #emulator-5554 executing service 'shell,v2:getprop sys.boot_completed'", and the
// medium_phone job's capture passed but its pictures arrived cut short ("tar: Unexpected EOF in archive").

const answer = (stdout: string | Buffer, status: number | null = 0): AdbAnswer => {
  const bytes = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  return {
    status,
    stdout: bytes.toString("utf8"),
    stderr: status === 0 ? "" : "error: closed",
    bytes,
  };
};

/** An emulator whose answers come in turn for each command, and a watch that saw a drop or not. */
function emulator(answers: Record<string, AdbAnswer[]>, dropped: boolean) {
  const asked: string[] = [];
  let clock = 0;
  const link: AdbLink = {
    run: async (args) => {
      const command = args.join(" ");
      asked.push(command);
      const key = Object.keys(answers).find((start) => command.startsWith(start));
      const queue = key === undefined ? undefined : answers[key];
      if (queue === undefined || queue.length === 0)
        throw new Error(`No answer for adb ${command}`);
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next === undefined) throw new Error(`No answer for adb ${command}`);
      return next;
    },
    droppedSince: () => dropped,
    now: () => (clock += 1000),
  };
  return { link, asked };
}

// One language's pictures as `PlayListingCapture` leaves them, a PNG and its caption (tests/fixtures/android-play-capture).
const archive = readFileSync(
  new URL("./fixtures/android-play-capture/pictures.tar", import.meta.url),
);
const digest = `${createHash("sha256").update(archive).digest("hex")}  -\n`;
// The picture inside that archive (its README).
const picture = readFileSync(new URL("../packaging/build/linux-icons/48x48.png", import.meta.url));
const cutShort = archive.subarray(0, 2048);

const listed = {
  "shell run-as com.getinfinitary.app sh -c 'if [ -d": [answer("yes\n")],
  "shell run-as com.getinfinitary.app sh -c 'tar": [answer(digest)],
};

describe("the Play capture's pictures through the adb link", () => {
  it("reads them again once the emulator is back when they arrived cut short during a drop", async () => {
    const { link, asked } = emulator(
      {
        ...listed,
        "exec-out": [answer(cutShort), answer(archive)],
        "wait-for-device": [answer("")],
      },
      true,
    );
    expect(await readPictures(link)).toEqual(archive);
    expect(asked.filter((command) => command.startsWith("exec-out"))).toHaveLength(2);
    expect(asked).toContain("wait-for-device");
  });

  it("fails, naming what arrived, when they arrived cut short while the link held", async () => {
    const { link, asked } = emulator(
      { ...listed, "exec-out": [answer(cutShort), answer(archive)] },
      false,
    );
    await expect(readPictures(link)).rejects.toThrow(
      `The pictures arrived as 2048 bytes with digest ${createHash("sha256").update(cutShort).digest("hex")}`,
    );
    expect(asked.filter((command) => command.startsWith("exec-out"))).toHaveLength(1);
  });

  it("reads them only once when they arrive whole", async () => {
    const { link, asked } = emulator({ ...listed, "exec-out": [answer(archive)] }, false);
    expect(await readPictures(link)).toEqual(archive);
    expect(asked.filter((command) => command.startsWith("exec-out"))).toHaveLength(1);
  });

  it("answers none when the capture left no pictures", async () => {
    const { link, asked } = emulator(
      { "shell run-as com.getinfinitary.app sh -c 'if [ -d": [answer("no\n")] },
      false,
    );
    expect(await readPictures(link)).toBeUndefined();
    expect(asked).toHaveLength(1);
  });
});

describe("the emulator's boot after the Android CLI gave up its wait", () => {
  it("finishes once the emulator says it booted, through a closed link", async () => {
    const { link, asked } = emulator(
      { "shell getprop sys.boot_completed": [answer("", 1), answer("\n"), answer("1\n")] },
      false,
    );
    await finishBoot(link, async () => {});
    expect(asked).toEqual(new Array(3).fill("shell getprop sys.boot_completed"));
  });

  it("fails when the emulator never says it booted within the CLI's own wait", async () => {
    const { link } = emulator({ "shell getprop sys.boot_completed": [answer("", 1)] }, false);
    await expect(finishBoot(link, async () => {}, 240_000)).rejects.toThrow(
      "The emulator did not finish booting within 240 s",
    );
  });
});

// The ask (INF-22998): the foldable_4_3 capture's first start ended in "Process crashed" in run 52607056632. Run
// 52614777213 met it again with its records kept: Android ended the app, which "failed to complete startup" on an
// emulator still busy with its first boot.
describe("the end of a new emulator's first boot", () => {
  // `/proc/stat` every four seconds from a hosted foldable_4_3, 91 to 156 s after the installs (run 52621326400). The
  // processors were half idle at 104 and 108 s, busy again until 132 s, and idle from 136 s on.
  const readings = [
    "cpu  8175 8144 24077 8216 2322 0 1163 27594 0 0",
    "cpu  8608 8258 24528 8287 2394 0 1217 28067 0 0",
    "cpu  8802 8366 24953 8549 2511 0 1290 28630 0 0",
    "cpu  8813 8450 25244 9451 2515 0 1349 29047 0 0",
    "cpu  8998 8701 25500 10262 2533 0 1362 29136 0 0",
    "cpu  9070 9795 25670 10490 2543 0 1365 29178 0 0",
    "cpu  9084 10819 25782 10869 2550 0 1366 29272 0 0",
    "cpu  9169 11697 25995 11271 2567 0 1372 29308 0 0",
    "cpu  9364 11873 26422 11380 2603 0 1403 29994 0 0",
    "cpu  9576 12350 26833 11590 2622 0 1427 30281 0 0",
    "cpu  9874 12605 27109 12178 2658 0 1436 30455 0 0",
    "cpu  9917 12664 27189 13588 2665 0 1441 30467 0 0",
    "cpu  9936 12700 27233 15080 2673 0 1443 30483 0 0",
    "cpu  9973 12761 27287 16515 2678 0 1445 30505 0 0",
    "cpu  9981 12774 27308 18086 2678 0 1446 30506 0 0",
    "cpu  9989 12776 27345 19653 2678 0 1447 30507 0 0",
    "cpu  9999 12778 27358 21244 2678 0 1447 30507 0 0",
  ].map((line) => answer(`${line}\n`));

  it("is when the processors stay idle, not at a lull between two waves of its work", async () => {
    const { link, asked } = emulator({ "shell head -n 1 /proc/stat": [...readings] }, false);
    await firstBootOver(link, async () => {});
    // The fifth idle reading in a row, 152 s after the installs.
    expect(asked).toHaveLength(16);
  });

  it("fails the capture when its work outlasts the limit", async () => {
    // The stand-in's clock moves a second a reading, so the limit falls inside the busy stretch.
    const { link } = emulator({ "shell head -n 1 /proc/stat": [...readings] }, false);
    await expect(firstBootOver(link, async () => {}, 8_000)).rejects.toThrow(
      "The emulator's first boot still held its processors after 8 s",
    );
  });
});

// The ask: the Play listing's pictures in all 14 of its languages, taken by several jobs side by side.
describe("the jobs of a capture", () => {
  it("take every language once between them", () => {
    const { jobs } = loadYamlFile(".github/workflows/android-play-pictures.yml") as {
      jobs: { capture: { strategy: { matrix: { share: number[] } }; steps: { env?: object }[] } };
    };
    const { share: shares } = jobs.capture.strategy.matrix;
    const asked = jobs.capture.steps.flatMap(({ env = {} }) =>
      Object.entries(env).filter(([name]) => name === "SHARE"),
    )[0]?.[1] as string;
    const taken = shares.flatMap((share) => shareOf(workflowString(asked, { matrix: { share } })));
    // One folder of words a language is what the listing holds (packaging/play-store/listings).
    expect(taken.toSorted()).toEqual(readdirSync("packaging/play-store/listings").toSorted());
  });
});

// The ask (INF-22998): "a failed capture keeps the evidence to say why". The foldable_4_3 job of run 52607056632 ended
// at its first language with only "INSTRUMENTATION_RESULT: shortMsg=Process crashed." to go on.
describe("what a failed capture keeps", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  const crashed = "INSTRUMENTATION_RESULT: shortMsg=Process crashed.\nINSTRUMENTATION_CODE: 0\n";
  // Read from hosted run 52614777213, which met the same end in its fourth round.
  const processEnds = [
    "        ApplicationExitInfo #0:",
    "          process=com.getinfinitary.app reason=6 (ANR) subreason=0 (UNKNOWN) status=0",
    "          importance=400 pss=0.00 rss=0.00 description=bg anr: Process ProcessRecord{4653bde 3593:com.getinfinitary.app/u0a217} failed to complete startup state=empty trace=/data/system/procexitstore/anr_2026-12-29-21-41-53-804.gz",
    "",
  ].join("\n");
  const deviceLog =
    "12-29 21:41:53.697   685  4048 I am_anr  : [0,3593,com.getinfinitary.app,553139782,Process ProcessRecord{4653bde 3593:com.getinfinitary.app/u0a217} failed to complete startup]\n";
  const crashTrace =
    "--------- beginning of crash\n12-29 21:40:26.416   233   233 F libc    : Unwind request: crash_dump helper failed to exec, or was killed\n";
  const crashRecords =
    "2026-12-29 21:42:00 data_app_anr (compressed text, 11378 bytes)\nSystemUptimeMs: 271137\nProcess: com.getinfinitary.app\nPID: 3593\n";
  const windows =
    "  mCurrentFocus=Window{1d43251 u0 Application Not Responding: com.google.android.apps.nexuslauncher}\n";
  const readings: Record<string, string> = {
    "logcat -d -b all": deviceLog,
    "logcat -d -b crash": crashTrace,
    "shell dumpsys activity exit-info": processEnds,
    "shell dumpsys dropbox": crashRecords,
    "shell dumpsys window displays": windows,
  };
  const failing = (instrumented: string, over: Record<string, AdbAnswer[]> = {}) =>
    emulator(
      {
        "shell pm clear": [answer("Success\n")],
        "shell cmd locale": [answer("")],
        "shell cmd uimode": [answer("Night mode: yes\n")],
        "shell wm user-rotation": [answer("")],
        "shell am broadcast": [answer("Broadcast completed: result=0\n")],
        "shell rm -rf": [answer("")],
        push: [answer("")],
        "shell setsid": [answer("")],
        "shell if [ -e /data/local/tmp/journey/done": [answer("done\n")],
        "shell cat": [answer(instrumented)],
        "shell run-as com.getinfinitary.app sh -c 'if [ -d files/play-listing": [answer("no\n")],
        "shell run-as com.getinfinitary.app sh -c 'if [ -d files/play-failure": [answer("no\n")],
        ...Object.fromEntries(
          Object.entries(readings).map(([start, said]) => [start, [answer(said)]]),
        ),
        "exec-out screencap": [answer(picture)],
        ...over,
      },
      false,
    );
  // The test home's answers, whose addresses the capture gives the app to join, on ports the emulator gives no app.
  const home = {
    link: `infinitary://phone?at=127.0.0.1:${CLAIMED_PORTS.first}`,
    control: `http://127.0.0.1:${CLAIMED_PORTS.first + 1}`,
    panel: "Club miles",
    stop: async () => {},
  };
  const run = async (link: AdbLink) => {
    const output = mkdtempSync(join(tmpdir(), "play-capture-"));
    folders.push(output);
    await expect(
      capture(link, output, output, { shape: "phone" }, ["en-US"], async () => home),
    ).rejects.toThrow("en-US's phone capture did not pass");
    return join(output, "failure", "en-US-phone");
  };
  const text = (folder: string, name: string) => readFileSync(join(folder, name), "utf8");

  it("keeps the log, crash trace, process ends and screen of an app that crashed before its test", async () => {
    const kept = await run(failing(crashed).link);
    expect(text(kept, "device-log.txt")).toBe(deviceLog);
    expect(text(kept, "crash-trace.txt")).toBe(crashTrace);
    expect(text(kept, "process-ends.txt")).toBe(processEnds);
    expect(text(kept, "crash-records.txt")).toBe(crashRecords);
    expect(text(kept, "windows.txt")).toBe(windows);
    expect(readFileSync(join(kept, "screen.png"))).toEqual(picture);
    expect(text(kept, "moment.unread.txt")).toContain("left no picture of its failure");
  });

  it("keeps the picture the test itself took as it failed", async () => {
    const { link } = failing(crashed, {
      "shell run-as com.getinfinitary.app sh -c 'if [ -d files/play-failure": [answer("yes\n")],
      "shell run-as com.getinfinitary.app sh -c 'tar -C files/play-failure": [answer(digest)],
      "exec-out run-as": [answer(archive)],
    });
    expect(readFileSync(join(await run(link), "moment", "1_home.png"))).toEqual(picture);
  });

  it("keeps the rest, and the capture's own failure, when one reading fails", async () => {
    const { link } = failing(crashed, { "logcat -d -b all": [answer("", 1)] });
    const kept = await run(link);
    expect(text(kept, "device-log.txt.unread.txt")).toContain("exited 1: error: closed");
    expect(text(kept, "crash-trace.txt")).toBe(crashTrace);
    expect(existsSync(join(kept, "screen.png"))).toBe(true);
  });
});
