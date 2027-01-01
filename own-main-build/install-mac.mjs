#!/usr/bin/env node
// Installs a build of our copy on this Mac (docs/our-copy.md, "Installing the Mac app"):
// checks the download, signs it with this Mac's own certificate, starts it once on a
// throwaway profile, then hands the swap to swap-mac.sh, which nothing here needs to outlive.
//
//   node own-main-build/install-mac.mjs <zip> <sha256 file> [--applications <dir>] [--foreground]

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ID = "com.getinfinitary.infinitary";
const APP = "Infinitary.app";
const HERE = dirname(fileURLToPath(import.meta.url));

/** The SHA-256 a `shasum -a 256` file names for `name`, or null. */
export function checksumFor(text, name) {
  for (const line of text.split("\n")) {
    const [sum, file] = line.trim().split(/\s+\*?/);
    if (file && basename(file) === name && /^[0-9a-f]{64}$/.test(sum)) return sum;
  }
  return null;
}

/** The app bundle a program path is inside, or null. */
export function bundleOf(program) {
  const end = program.indexOf(`.app${sep}`);
  return end < 0 ? null : program.slice(0, end + 4);
}

/**
 * Which copies a build replaces. The first is the one the window opens; `fallback` takes its
 * place where macOS refuses to replace it. The rest are other copies the work's agent starts.
 */
export function targetsOn({ applications, home, exists, writable, agentProgram }) {
  const system = join(applications, APP);
  const own = join(home, "Applications", APP);
  const primary = exists(system) ? system : exists(own) ? own : writable(applications) ? system : own;
  const started = agentProgram ? bundleOf(agentProgram) : null;
  return {
    primary,
    fallback: primary === system ? own : null,
    also: started && started !== primary && basename(started) === APP ? [started] : [],
  };
}

const run = (file, args) => execFileSync(file, args, { encoding: "utf8" }).trim();

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}

function plist(path, key) {
  const result = spawnSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", path], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function writableDir(path) {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** A cask upgrade would put the makers' build back over ours. */
function refuseHomebrew() {
  const brew = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(existsSync);
  if (!brew) return;
  const casks = run(brew, ["list", "--cask"]).split("\n");
  const ours = casks.filter((cask) => /^(infinitary|firstmate-3000)(@alpha)?$/.test(cask));
  if (ours.length)
    throw new Error(
      `Homebrew owns ${ours.join(", ")} and its upgrade would replace our copy. ` +
        `Remove that cask first, without --zap (docs/mac-installation.md, "Move from a Homebrew installation").`,
    );
}

/** Signs inside-out with the certificate this Mac keeps, under the app's own identifier. */
async function signApp(app) {
  process.env.INFINITARY_LOCAL_CODESIGN_DIR ||= join(homedir(), ".infinitary", "patched-codesign");
  const local = await import("../scripts/local-codesign.mjs");
  const { releaseSignOptions } = await import("../scripts/sign-release-mac.mjs");
  const require = createRequire(import.meta.url);
  const electronBuilder = createRequire(require.resolve("electron-builder/package.json"));
  const appBuilderLib = createRequire(electronBuilder.resolve("app-builder-lib/package.json"));
  const { signAsync } = appBuilderLib("@electron/osx-sign");

  const identity = local.ensureLocalSigningIdentity({ log: console.log });
  const entitlements = join(HERE, "..", "packaging", "entitlements.plist");
  await local.withLocalKeychainOnSearchList(() =>
    signAsync({
      app,
      platform: "darwin",
      identity: identity.name,
      keychain: identity.paths.keychain,
      // Untrusted on purpose (docs/local-code-signing.md), so validating it would fail.
      identityValidation: false,
      preAutoEntitlements: false,
      // Only the release's rule for what is code: its requirement names the makers' teams.
      ignore: releaseSignOptions({ app }).ignore,
      // A certificate with no team fails the hardened runtime's library check.
      optionsForFile: () => ({ entitlements, hardenedRuntime: false, timestamp: "none" }),
    }),
  );
  const requirement = local.designatedRequirement(identity.certificateSha1, APP_ID);
  local.assertSatisfiesRequirement(app, requirement);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  console.log(`signed: ${requirement}`);
  return requirement;
}

/** Starts the signed build on a profile of its own, with no Keychain, and waits for its page. */
async function startsByItself(app) {
  const profile = mkdtempSync(join(tmpdir(), "infinitary-install-"));
  const program = join(app, "Contents", "MacOS", "Infinitary");
  const child = spawn(
    program,
    [`--user-data-dir=${profile}`, "--remote-debugging-port=0", "--use-mock-keychain"],
    { stdio: "ignore" },
  );
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  child.once("error", () => {
    exited = true;
  });
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  try {
    const port = join(profile, "DevToolsActivePort");
    for (let waited = 0; !existsSync(port) && !exited && waited < 60; waited += 1) await pause(1000);
    await pause(10_000);
    return existsSync(port) && !exited;
  } finally {
    child.kill("SIGTERM");
    for (let waited = 0; !exited && waited < 30; waited += 1) await pause(500);
    child.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

function options(argv) {
  const words = [];
  const flags = { applications: "/Applications", foreground: false };
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (word === "--foreground") flags.foreground = true;
    else if (word === "--applications") flags.applications = argv[++i];
    else words.push(word);
  }
  if (words.length !== 2) throw new Error("usage: install-mac.mjs <zip> <sha256 file>");
  return { zip: words[0], sums: words[1], ...flags };
}

async function main() {
  if (process.platform !== "darwin") throw new Error("This installs on a Mac only.");
  const { zip, sums, applications, foreground } = options(process.argv.slice(2));

  const expected = checksumFor(readFileSync(sums, "utf8"), basename(zip));
  if (!expected) throw new Error(`${sums} names no checksum for ${basename(zip)}`);
  if ((await sha256(zip)) !== expected) throw new Error(`${basename(zip)} does not match its checksum`);
  console.log("checksum matches");
  refuseHomebrew();

  const work = join(homedir(), "Library", "Caches", "infinitary-patched");
  const staging = join(work, "staged");
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  run("/usr/bin/ditto", ["-x", "-k", zip, staging]);
  const app = join(staging, APP);
  const info = join(app, "Contents", "Info.plist");
  if (plist(info, "CFBundleIdentifier") !== APP_ID) throw new Error(`${zip} does not hold ${APP}`);
  // With no installation receipt the app's own updater never replaces this copy
  // (docs/mac-installation.md, "Per-copy update ownership"); a build made on a runner has one.
  spawnSync("/usr/bin/xattr", ["-d", "com.getinfinitary.installation", info]);
  spawnSync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", app]);
  const requirement = await signApp(app);
  if (!(await startsByItself(app)))
    throw new Error("The build did not start on a throwaway profile, so nothing was changed.");
  console.log("the build starts by itself");

  const agent = join(homedir(), "Library", "LaunchAgents", `${APP_ID}.work.plist`);
  const targets = targetsOn({
    applications,
    home: homedir(),
    exists: existsSync,
    writable: writableDir,
    agentProgram: existsSync(agent) ? plist(agent, "ProgramArguments.0") : null,
  });
  // The working copy this runs from may be removed while the swap still waits.
  const swap = join(work, "swap-mac.sh");
  copyFileSync(join(HERE, "swap-mac.sh"), swap);
  const args = [
    swap,
    "--staged", app,
    "--target", targets.primary,
    ...(targets.fallback ? ["--fallback", targets.fallback] : []),
    ...targets.also.flatMap((path) => ["--also", path]),
    ...(existsSync(agent) ? ["--agent", agent] : []),
    "--requirement", requirement,
    "--keep", join(homedir(), "Library", "Application Support", "infinitary-patched"),
  ];
  const env = { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
  if (foreground) {
    process.exitCode = spawnSync("/bin/bash", args, { stdio: "inherit", env }).status ?? 1;
    return;
  }
  const log = join(homedir(), "Library", "Logs", "infinitary-patched-install.log");
  const out = openSync(log, "w");
  // A session of its own: stopping the work's agent ends every other process of its run.
  spawn("/usr/bin/caffeinate", ["-i", "/bin/bash", ...args], {
    detached: true,
    // Not the working copy, whose task ends whatever still holds it.
    cwd: work,
    stdio: ["ignore", out, out],
    env,
  }).unref();
  console.log(`Infinitary closes and reopens now. The result is the last line of ${log}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`nothing was changed: ${error.message}`);
    process.exitCode = 1;
  });
}
