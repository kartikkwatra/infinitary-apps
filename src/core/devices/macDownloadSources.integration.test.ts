import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { HOME_COPY_BYTES_PER_SECOND, worthMoving } from "../update/updateSource";
import { DOWNLOAD_IDLE_SECONDS, MAC_DOWNLOAD, macDownloadWords } from "./remoteDownload";
import { shellWord } from "./shellWord";

// The approved plan "app updates on networks that reach Cloudflare badly",
// for paired computers: a Mac's own download that crawls or fails goes on
// from GitHub's copy, and ends when that is no better, so the first mate's
// computer sends its copy; only a file matching the published checksum is
// kept, whichever place sent it. The Mac's own sh, awk, stat, shasum and
// ditto run; curl, the clock and codesign are the test's.

// Each download runs up to a hundred of the script's seconds, a few real ones.
vi.setConfig({ testTimeout: 60_000 });

const HOST = "https://downloads.getinfinitary.com/releases/v0.8.22/Infinitary-0.8.22-universal.zip";
const GITHUB =
  "https://github.com/infinitary-labs/infinitary-apps/releases/download/v0.8.22/Infinitary-0.8.22-universal.zip";

const ANSWERS = [
  "whole",
  "altered",
  "crawls",
  "stalls",
  "unreachable",
  "refuses",
  "breaks off",
] as const;
type Answer = (typeof ANSWERS)[number] | "cannot write" | "says nothing";
/** What a speed test hears: 2 MB in two seconds, or 1,000 bytes a second until its limit. */
type Speed = "fast" | "slow";

describe.runIf(process.platform === "darwin")("a Mac's own download and its two places", () => {
  let zip = "";
  let altered = "";
  let sha256 = "";

  beforeAll(() => {
    const dir = scratchDir("inf-mac-sources-release-");
    const app = join(dir, "Infinitary.app");
    mkdirSync(app);
    // Incompressible, so a crawl of 400 bytes a second takes over 12 minutes.
    writeFileSync(join(app, "payload"), randomBytes(300_000));
    zip = join(dir, "app.zip");
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zip]);
    const bytes = readFileSync(zip);
    sha256 = createHash("sha256").update(bytes).digest("hex");
    bytes[1000] = (bytes[1000] ?? 0) ^ 1;
    altered = join(dir, "altered.zip");
    writeFileSync(altered, bytes);
  });

  /**
   * Runs the script to its end with each place's answer. Its clock moves only
   * in `sleep`, one second a call, once each download it started has sent all
   * it sends without waiting; a crawling one gets its bytes there.
   */
  async function download(options: {
    host: Answer;
    github?: Answer;
    speed?: Speed;
    words?: string[];
  }) {
    const dir = scratchDir("inf-mac-sources-");
    const bin = join(dir, "bin");
    const into = join(dir, "into");
    mkdirSync(bin);
    mkdirSync(into);
    const clock = join(dir, "clock");
    const asked = join(dir, "asked");
    writeFileSync(clock, "1000\n");
    writeFileSync(asked, "");
    const program = (name: string, lines: string[]) => {
      writeFileSync(
        join(bin, name),
        ["#!/bin/sh", `cd ${shellWord(dir)}`, ...lines, ""].join("\n"),
      );
      chmodSync(join(bin, name), 0o755);
    };
    program("date", ["cat clock"]);
    program("sleep", [
      // Each program the script started has ended or said it only waits now.
      'while :; do busy=""; for p in $(pgrep -P "$PPID"); do if [ "$p" != $$ ] && [ ! -f "waits.$p" ]; then busy=1; fi; done; [ -z "$busy" ] && break; /bin/sleep 0.01; done',
      "echo $(($(cat clock) + 1)) > clock",
      'for w in waits.*; do [ -f "$w" ] || continue; kill -0 "${w#waits.}" 2>/dev/null || continue; f="$(cat "$w")"; [ -n "$f" ] && head -c 400 /dev/zero >> "$f"; done; :',
    ]);
    const answers = { [HOST]: options.host, [GITHUB]: options.github ?? "unreachable" };
    program("curl", [
      'out=""; head=""; range=""; while [ $# -gt 1 ]; do case "$1" in -o) out="$2"; shift;; -D) head="$2"; shift;; -r) range="$2"; shift;; esac; shift; done',
      'printf "%s %s %s\\n" "$(($(cat clock) - 1000))" "$1" "$range" >> asked',
      `if [ -n "$range" ]; then ${options.speed === "slow" ? 'printf "15000 15.000"; exit 28' : 'printf "2000000 2.000"; exit 0'}; fi`,
      `case "$1" in ${Object.entries(answers)
        .map(([url, how]) => `${shellWord(url)}) how=${shellWord(how)};;`)
        .join(" ")} esac`,
      `headers() { printf "HTTP/2 200\\r\\ncontent-length: %s\\r\\n\\r\\n" "$(stat -f %z ${shellWord(zip)})" > "$head"; }`,
      'waits() { headers; : > "$out"; printf "%s" "$1" > "waits.$$"; exec /bin/sleep 1000; }',
      `case "$how" in whole) headers; cat ${shellWord(zip)} > "$out";; altered) headers; cat ${shellWord(altered)} > "$out";; crawls) waits "$out";; stalls) waits "";; unreachable) exit 7;; refuses) exit 22;; "breaks off") headers; head -c 1000 ${shellWord(zip)} > "$out"; exit 18;; "cannot write") exit 23;; "says nothing") : > "waits.$$"; exec /bin/sleep 1000;; esac`,
    ]);
    const script = MAC_DOWNLOAD.split("/usr/bin/curl")
      .join(shellWord(join(bin, "curl")))
      .split("/usr/bin/codesign")
      .join("/usr/bin/true");
    const words =
      options.words ??
      macDownloadWords(into, { url: HOST, sha256 }, { idleSeconds: DOWNLOAD_IDLE_SECONDS });
    const child = spawn("/bin/sh", ["-c", script, "infinitary", ...words.map((w) => w || "")], {
      env: { ...hostEnv(), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
      stdio: ["ignore", "ignore", "inherit"],
    });
    // One the test's time limit cut off would otherwise crawl on after it.
    onTestFinished(() => void child.kill());
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    const kept = join(into, "Infinitary.app", "payload");
    return {
      code,
      kept: existsSync(kept),
      // Nothing it fetched or unpacked is left beside a kept app.
      left: readdirSync(into).filter((entry) => entry !== "Infinitary.app"),
      asked: readFileSync(asked, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.replace(HOST, "host").replace(GITHUB, "github").trim()),
      seconds: Number(readFileSync(clock, "utf8")) - 1000,
    };
  }

  /** Every combination's outcome, a few at a time. */
  async function each<T>(cases: T[], run: (one: T) => Promise<void>) {
    const waiting = [...cases];
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let one = waiting.shift(); one !== undefined; one = waiting.shift()) await run(one);
      }),
    );
  }

  it("leaves a crawl after 30 seconds and one 2 MB test, and keeps GitHub's file", async () => {
    const run = await download({ host: "crawls", github: "whole" });
    expect(run).toMatchObject({ code: 0, kept: true, left: [] });
    expect(run.asked).toEqual(["0 host", "30 github 0-1999999", "31 github"]);
  });

  it("ends a crawl GitHub does not better, for the first mate's computer to send its copy", async () => {
    const run = await download({ host: "crawls", github: "whole", speed: "slow" });
    expect(run).toMatchObject({ code: 6, kept: false, left: [] });
    expect(run.asked).toEqual(["0 host", "30 github 0-1999999"]);
  });

  it("tries no other place when this Mac cannot write the file", async () => {
    const run = await download({ host: "cannot write", github: "whole" });
    expect(run).toMatchObject({ code: 6, asked: ["0 host"] });
  });

  // A pasted command's link lasts only so long: GitHub's copy, whose size is
  // not known yet, gets no more of it than the first place did.
  it("keeps the time a copy from the first mate's computer needs after it moved", async () => {
    // 300 KB at 10,000 bytes a second needs 30 of the 70 seconds left.
    const [into, ...words] = macDownloadWords(scratchDir("inf-mac-sources-late-"), {
      url: HOST,
      sha256,
    });
    const run = await download({
      host: "crawls",
      github: "says nothing",
      words: [into ?? "", ...words.slice(0, 3), "1070", "10000", ...words.slice(5)],
    });
    expect(run).toMatchObject({ code: 6, left: [] });
    expect(run.asked.at(-1)).toBe("31 github");
    // Nine seconds after the move, not once its silence counts as a crawl.
    expect(run.seconds).toBe(40);
  });

  // Every way each place can answer, with GitHub tested fast or slow: 98 in
  // all. Exit 0 kept the published app, 7 did not match, 6 failed.
  it.each<{ host: Answer; fast: number[]; slow: number[] }>([
    { host: "whole", fast: [0, 0, 0, 0, 0, 0, 0], slow: [0, 0, 0, 0, 0, 0, 0] },
    { host: "altered", fast: [7, 7, 7, 7, 7, 7, 7], slow: [7, 7, 7, 7, 7, 7, 7] },
    { host: "crawls", fast: [0, 7, 6, 6, 6, 6, 6], slow: [6, 6, 6, 6, 6, 6, 6] },
    // Any speed betters none, and a place that failed is left with no test.
    { host: "stalls", fast: [0, 7, 6, 6, 6, 6, 6], slow: [0, 7, 6, 6, 6, 6, 6] },
    { host: "unreachable", fast: [0, 7, 6, 6, 6, 6, 6], slow: [0, 7, 6, 6, 6, 6, 6] },
    { host: "refuses", fast: [0, 7, 6, 6, 6, 6, 6], slow: [0, 7, 6, 6, 6, 6, 6] },
    { host: "breaks off", fast: [0, 7, 6, 6, 6, 6, 6], slow: [0, 7, 6, 6, 6, 6, 6] },
  ])(
    "keeps only the published app, and always ends, when our host first answers: $host",
    async ({ host, ...ends }) => {
      const cases = ANSWERS.flatMap((github, at) =>
        (["fast", "slow"] as const).map((speed) => ({ github, speed, code: ends[speed][at] })),
      );
      let tried = 0;
      await each(cases, async ({ github, speed, code }) => {
        const run = await download({ host, github, speed });
        const which = `${host}, ${github}, ${speed}: ${run.asked.join(", ")}`;
        expect(run.code, which).toBe(code);
        expect(run.kept, which).toBe(code === 0);
        expect(run.left, which).toEqual([]);
        // Never back and forth: each place is downloaded from once at most.
        expect(run.asked.filter((line) => /(host|github)$/.test(line)).length, which).toBeLessThan(
          3,
        );
        tried++;
      });
      expect(tried).toBe(14);
    },
  );

  it("judges a move as the app's own update does, at every speed, size and count tried", () => {
    const worth = MAC_DOWNLOAD.split("\n").find((line) => line.startsWith("worth()")) ?? "";
    const speeds = [0, 1, 400, 83_333, 83_334, 249_999];
    const others = [0, 1, 1_199, 1_200, 250_000, HOME_COPY_BYTES_PER_SECOND];
    const cases = speeds.flatMap((speed) =>
      others.flatMap((otherSpeed) =>
        [0, 30_000_000, 449_000_000].flatMap((bytes) =>
          [undefined, 450_000_000].map((total) => ({ speed, otherSpeed, bytes, total })),
        ),
      ),
    );
    const said = execFileSync(
      "/bin/sh",
      [
        "-c",
        [
          worth,
          ...cases.map(
            ({ speed, otherSpeed, bytes, total }) =>
              `S=${speed}; N=${bytes}; Z=${total ?? 0}; if worth ${otherSpeed}; then echo true; else echo false; fi`,
          ),
        ].join("\n"),
      ],
      { encoding: "utf8", env: hostEnv() },
    )
      .trim()
      .split("\n");
    expect(said).toEqual(
      cases.map(({ speed, otherSpeed, bytes, total }) =>
        String(
          worthMoving({
            speed,
            otherSpeed,
            received: { bytes, ...(total === undefined ? {} : { total }) },
          }),
        ),
      ),
    );
    expect(new Set(said)).toEqual(new Set(["true", "false"]));
  });
});
