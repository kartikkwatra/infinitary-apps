/**
 * Gives a task the one copy of the Android tools this Mac keeps, making it first when there is none
 * (docs/android-build.md, "The tools on a Mac"):
 *
 *   eval "$(node scripts/android-tools.ts --own <folder>)"
 *
 * It prints the shell lines that name the copy's JDK and SDK, and `<folder>` as the task's own place for its virtual
 * devices and Android settings. What it does meanwhile goes to stderr.
 *
 * A copy is named by what is in it and never changes once it is made, so another list of tools makes another copy beside
 * it. Its files are read-only, which also makes sdkmanager and Gradle fail rather than add to it. `<folder>` stands for
 * the task that uses the copy: a task's temporary folder goes when the task closes, so a copy whose folders are all gone
 * has no user left.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { processTable } from "../tests/helpers/processTable.ts";
import { SYSTEM_IMAGE } from "./android-devices.ts";
import { SHARED_TOOLS } from "./android-emulator-stop.ts";
import { installSdkPackages } from "./android-sdk-install.ts";
import { withLock } from "./bench/lock.ts";

const ROOT = resolve(import.meta.dirname, "..");

/**
 * sdkmanager has no way to ask for a version of `emulator` or `platform-tools`: a copy holds the newest of the day it was
 * made. Raise this to have the next task make a copy with newer ones.
 */
const EDITION = 1;

type Download = { url: string; sha256: string };

const JDK: Download = {
  url: "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.13.1_2.tar.gz",
  sha256: "48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14",
};

const COMMAND_LINE_TOOLS: Download = {
  url: "https://dl.google.com/android/repository/commandlinetools-mac_arm64-17093898_latest.zip",
  sha256: "ad8b5eb52d4c3138caa7cc23533d6ac2fb2768276c4c2ccf903965e89a39bb9a",
};

/** The Android check's system image, for an Apple chip. */
export const MAC_SYSTEM_IMAGE = SYSTEM_IMAGE.replace(/x86_64$/, "arm64-v8a");

/** The SDK packages a build and an emulator of this checkout read, so raising a version in either makes a new copy. */
export function toolPackages(root = ROOT): string[] {
  const build = readFileSync(join(root, "android/app/build.gradle.kts"), "utf8");
  const compile = /release\((\d+)\)\s*\{\s*minorApiLevel\s*=\s*(\d+)/.exec(build);
  if (!compile) throw new Error("android/app/build.gradle.kts names no compileSdk release and minorApiLevel");
  const ndk = execFileSync("bash", [join(root, "scripts/build-android-tailscale.sh"), "--print-ndk-version"], { encoding: "utf8" });
  return [
    `platforms;android-${compile[1]}.${compile[2]}`,
    // The build tools the pinned Android Gradle plugin asks for when a module names none.
    "build-tools;36.0.0",
    "platform-tools",
    "emulator",
    MAC_SYSTEM_IMAGE,
    `ndk;${ndk.trim()}`,
  ];
}

/** An old copy no task uses stays this long, since a task on an older checkout may ask for it next. */
export const UNUSED_MS = 3 * 24 * 60 * 60 * 1000;

export type Take = {
  /** The folder that keeps every copy, and the record of who uses which. */
  root: string;
  /** What the copy holds; the same words always name the same copy. */
  contents: readonly string[];
  /** The task's own folder. */
  own: string;
  /** Puts the tools into an empty folder. */
  install: (folder: string) => Promise<void>;
  now?: number;
  /** The whole command of every program running now. */
  commands?: () => string[];
  log?: (line: string) => void;
};

/** Answers the folder of the copy holding `contents`, recorded as used by `own`, and removes old copies nobody uses. */
export async function takeTools({
  root,
  contents,
  own,
  install,
  now = Date.now(),
  commands = () => processTable().map(({ command }) => command),
  log = console.error,
}: Take): Promise<string> {
  const copies = join(root, "copies");
  const uses = join(root, "uses");
  mkdirSync(copies, { recursive: true });
  mkdirSync(own, { recursive: true });
  const user = realpathSync(own);
  const key = digest(contents.join("\n"));
  const copy = join(copies, key);
  return withLock(join(root, "lock"), async () => {
    for (const name of readdirSync(copies)) if (name.includes(".")) removeTree(join(copies, name));
    // Recorded before the copy is made, so a copy never stands without its user.
    mkdirSync(join(uses, key), { recursive: true });
    writeFileSync(join(uses, key, digest(user)), user);
    utimesSync(join(uses, key), new Date(now), new Date(now));
    if (existsSync(copy)) log(`Using the Android tools in ${copy}`);
    else {
      log(`Making this Mac's copy of the Android tools in ${copy}: ${contents.join(" ")}`);
      const partial = `${copy}.${process.pid}.partial`;
      mkdirSync(partial);
      await install(partial);
      setModes(partial, (mode) => mode & ~0o222);
      // A rename onto its own parent needs no write access to the folder moved; its name says the copy is whole.
      renameSync(partial, copy);
    }
    for (const name of readdirSync(copies)) {
      if (name === key) continue;
      const old = join(copies, name);
      const record = join(uses, name);
      if (now - (statSync(record, { throwIfNoEntry: false })?.mtimeMs ?? 0) < UNUSED_MS) continue;
      if (usersOf(record).some((folder) => existsSync(folder))) continue;
      if (commands().some((command) => command.includes(`${old}/`))) continue;
      log(`Removing the older Android tools in ${old}, which no task uses`);
      renameSync(old, `${old}.removing`);
      removeTree(`${old}.removing`);
      rmSync(record, { recursive: true, force: true });
    }
    return copy;
  });
}

function usersOf(record: string): string[] {
  return existsSync(record) ? readdirSync(record).map((name) => readFileSync(join(record, name), "utf8")) : [];
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Removes a copy: `rm` cannot empty a read-only folder. */
export function removeTree(folder: string): void {
  setModes(folder, (mode) => mode | 0o200);
  rmSync(folder, { recursive: true, force: true });
}

/** Changes the mode of everything in a tree but its links, which may point out of it. */
function setModes(path: string, change: (mode: number) => number): void {
  const found = lstatSync(path);
  if (found.isSymbolicLink()) return;
  if (found.isDirectory()) for (const name of readdirSync(path)) setModes(join(path, name), change);
  chmodSync(path, change(found.mode));
}

async function download({ url, sha256 }: Download, to: string): Promise<void> {
  execFileSync("curl", ["-fsSL", "--retry", "3", "-o", to, url], { stdio: ["ignore", "ignore", "inherit"] });
  const got = createHash("sha256").update(readFileSync(to)).digest("hex");
  if (got !== sha256) throw new Error(`${url} has SHA-256 ${got}, not ${sha256}`);
}

async function installTools(folder: string, packages: readonly string[]): Promise<void> {
  const archive = join(folder, "download");
  const jdk = join(folder, "jdk");
  mkdirSync(jdk);
  await download(JDK, archive);
  execFileSync("tar", ["-xzf", archive, "-C", jdk, "--strip-components=1"]);
  const tools = join(folder, "sdk/cmdline-tools");
  mkdirSync(tools, { recursive: true });
  await download(COMMAND_LINE_TOOLS, archive);
  execFileSync("unzip", ["-q", archive, "-d", tools]);
  rmSync(archive);
  renameSync(join(tools, "cmdline-tools"), join(tools, "latest"));
  const settings = join(folder, "settings");
  mkdirSync(settings);
  process.env.JAVA_HOME = join(jdk, "Contents/Home");
  process.env.ANDROID_USER_HOME = settings;
  const sdkmanager = join(tools, "latest/bin/sdkmanager");
  execFileSync(sdkmanager, ["--licenses"], { input: "y\n".repeat(50), stdio: ["pipe", "ignore", "inherit"] });
  await installSdkPackages({ sdkmanager, packages });
  rmSync(settings, { recursive: true, force: true });
}

const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The shell lines that point the Android tools at the shared copy, and at `own` for everything they write. */
export function shellLines(copy: string, own: string): string {
  const sdk = join(copy, "sdk");
  const jdk = join(copy, "jdk/Contents/Home");
  const path = [join(jdk, "bin"), ...["cmdline-tools/latest/bin", "platform-tools", "emulator"].map((name) => join(sdk, name))];
  return [
    `export JAVA_HOME=${quoted(jdk)}`,
    `export ANDROID_HOME=${quoted(sdk)}`,
    `export ANDROID_SDK_ROOT=${quoted(sdk)}`,
    `export ANDROID_USER_HOME=${quoted(own)}`,
    `export ANDROID_AVD_HOME=${quoted(join(own, "avd"))}`,
    `export PATH=${quoted(path.join(":"))}:"$PATH"`,
  ].join("\n");
}

async function main() {
  const [flag, folder, ...rest] = process.argv.slice(2);
  if (flag === "--install-into" && folder) return installTools(folder, rest);
  if (flag !== "--own" || !folder || rest.length > 0) {
    throw new Error('usage: eval "$(node scripts/android-tools.ts --own <a folder in your task\'s temporary folder>)"');
  }
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("The shared Android tools are for a Mac with an Apple chip; elsewhere, name an SDK in ANDROID_HOME");
  }
  const own = resolve(folder);
  const packages = toolPackages();
  const copy = await takeTools({
    root: SHARED_TOOLS,
    contents: [`edition ${EDITION}`, JDK.url, COMMAND_LINE_TOOLS.url, ...packages],
    own,
    // A process of its own, whose output goes to stderr: the shell runs what this one prints.
    install: async (into) => {
      execFileSync(process.execPath, [import.meta.filename, "--install-into", into, ...packages], { stdio: ["ignore", 2, 2] });
    },
  });
  mkdirSync(join(own, "avd"), { recursive: true });
  console.log(shellLines(copy, own));
}

if (process.argv[1] === import.meta.filename) await main();
