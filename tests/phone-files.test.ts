import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { editsSince } from "../scripts/affected-phone";
import { checkCommands } from "../scripts/check";
import {
  isPhoneFile,
  PHONE_FILE_RUNS,
  PHONE_FILES_RECORD,
  phoneChange,
  phoneVersion,
  writtenPhoneFiles,
} from "../scripts/phone-files";
import { readPhoneFiles } from "./helpers/phoneFiles";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * The captain's approved plan for the phone's generated files ("Nowhere: every build writes them and git ignores
 * them"): no version holds them, and a chooser still reads which of them a change alters.
 */
const REPO = join(__dirname, "..");
const STRINGS = "ios/en.lproj/Localizable.strings";
const KOTLIN = "android/kit/Words.generated.kt";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    encoding: "utf8",
  });

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/**
 * A project whose generators are small stand-ins for the project's own: the message compiler writes one iPhone and one
 * Android file from `words.txt`, the second only while `android.txt` is there, and none for an install's `--compiled`.
 */
function project(): string {
  const root = scratchDir("phone-files-");
  git(root, "init", "--quiet", "--initial-branch=main");
  mkdirSync(join(root, "scripts/bench"), { recursive: true });
  mkdirSync(join(root, "tests/helpers"), { recursive: true });
  for (const script of [
    "scripts/phone-files.ts",
    "scripts/command-scratch.ts",
    "tests/helpers/removeFolder.ts",
    "scripts/clone-or-copy.ts",
    "scripts/bench/lock.ts",
  ])
    copyFileSync(join(REPO, script), join(root, script));
  for (const [script] of PHONE_FILE_RUNS) write(root, script!, "");
  write(
    root,
    "scripts/generate-messages.ts",
    `import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
if (process.argv.includes("--compiled")) process.exit();
mkdirSync("ios/en.lproj", { recursive: true });
mkdirSync("android/kit", { recursive: true });
writeFileSync("${STRINGS}", readFileSync("words.txt"));
if (existsSync("android.txt")) writeFileSync("${KOTLIN}", readFileSync("android.txt"));
`,
  );
  write(root, "package.json", '{ "type": "module" }\n');
  write(root, ".gitignore", "node_modules\n*.strings\n*.generated.kt\n/.phone-files*\n");
  write(root, "words.txt", "send = Send\n");
  write(root, "android.txt", "val send = 1\n");
  mkdirSync(join(root, "node_modules"));
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "base");
  return root;
}

function change(root: string, edit: () => void): string {
  const base = git(root, "rev-parse", "HEAD").trim();
  edit();
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "--allow-empty", "-m", "change");
  return base;
}

/** The project's own command, as a build or check runs it there. */
const run = (root: string, ...args: string[]) =>
  spawnSync(process.execPath, ["scripts/phone-files.ts", ...args], { cwd: root, encoding: "utf8" });

describe("the phone's generated files", () => {
  it("are ignored and held by no version of this project, unlike the Tailscale notice", () => {
    const notice = "android/app/src/main/assets/licenses/tailscale-NOTICE.txt";
    const generated = [
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneContract.generated.swift",
      "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhoneWords.generated.json",
      "ios/Infinitary/InfinitaryApp/de.lproj/Localizable.strings",
      "ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js",
      "android/app/src/main/res/values-night/colors.xml",
      "android/app/src/main/assets/cards/spacegrotesk-latin.woff2",
    ];
    const ignored = spawnSync(
      "git",
      ["-C", REPO, "check-ignore", "--no-index", ...generated, notice],
      { encoding: "utf8" },
    );
    expect(ignored.stdout.split("\n").filter(Boolean)).toEqual(generated);
    expect(
      git(REPO, "ls-files", "--", ...generated, notice)
        .split("\n")
        .filter(Boolean),
    ).toEqual([notice]);
    // What a phone build or check wrote here is all untracked and ignored.
    const written = writtenPhoneFiles(REPO);
    const shown = git(
      REPO,
      "ls-files",
      "--others",
      "--exclude-standard",
      "--",
      "ios",
      "android",
    ).split("\n");
    expect(written.filter((path) => shown.includes(path))).toEqual([]);
  });

  it("leave git holding no file a build would take for one it wrote", () => {
    // A tracked file under a generated name would pass for a version's own phone files, and the choosers would
    // compare that one file in place of everything the version's generators write.
    expect(
      git(REPO, "ls-files", "-z", "--", "ios", "android").split("\0").filter(isPhoneFile),
    ).toEqual([]);
  });

  // The desktop needs none of these files, so writing them must not lengthen an install and a generator that fails must
  // not stop one: the project's own install step, run with stand-ins for every other script it names.
  it("are written by no install, which a generator that fails cannot stop", {
    timeout: 60_000,
  }, () => {
    const root = project();
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: { postinstall: string };
    };
    for (const [script] of scripts.postinstall.matchAll(/scripts\/[\w./-]+/g))
      if (!existsSync(join(root, script))) write(root, script, "");
    const install = () =>
      spawnSync("sh", ["-c", scripts.postinstall], { cwd: root, encoding: "utf8" });
    expect(install()).toMatchObject({ status: 0, stderr: "" });
    expect(writtenPhoneFiles(root)).toEqual([]);
    write(root, "scripts/generate-phone-settings.ts", "process.exit(1);\n");
    expect(install()).toMatchObject({ status: 0, stderr: "" });
  });

  it("are all left unwritten by a generator that fails, which fails the command", {
    timeout: 60_000,
  }, () => {
    const root = project();
    write(root, "scripts/generate-phone-settings.ts", "process.exit(1);\n");
    for (const args of [[], ["--if-none"]]) expect(run(root, ...args).status).not.toBe(0);
    expect(writtenPhoneFiles(root)).toEqual([]);
    expect(existsSync(join(root, PHONE_FILES_RECORD))).toBe(false);
  });

  it("are written whole for what needs them, over a writing stopped partway", {
    timeout: 60_000,
  }, () => {
    const root = project();
    // What a writing leaves when its process is ended between two generators.
    write(root, STRINGS, "send = Old\n");
    expect(run(root, "--if-none").status).toBe(0);
    expect(writtenPhoneFiles(root)).toEqual([KOTLIN, STRINGS]);
    expect(readFileSync(join(root, STRINGS), "utf8")).toBe("send = Send\n");
  });

  it("are kept by what needs them while the set is whole, and written again once one is gone", {
    timeout: 60_000,
  }, () => {
    const root = project();
    expect(run(root).status).toBe(0);
    write(root, STRINGS, "send = Kept\n");
    expect(run(root, "--if-none").status).toBe(0);
    expect(readFileSync(join(root, STRINGS), "utf8")).toBe("send = Kept\n");
    rmSync(join(root, KOTLIN));
    expect(run(root, "--if-none").status).toBe(0);
    expect(readFileSync(join(root, KOTLIN), "utf8")).toBe("val send = 1\n");
    expect(readFileSync(join(root, STRINGS), "utf8")).toBe("send = Send\n");
  });

  // The phone Macs unpack a set the Linux job packed, and need none of the generators' packages.
  it("are packed for another computer with the record that says the set is whole", {
    timeout: 60_000,
  }, () => {
    const root = project();
    write(root, STRINGS, "send = Old\n");
    expect(run(root, "--list").stdout).toBe(`${STRINGS}\0`);
    expect(run(root).status).toBe(0);
    const packed = run(root, "--list").stdout.split("\0").filter(Boolean);
    expect(packed).toEqual([KOTLIN, STRINGS, PHONE_FILES_RECORD]);
    const other = project();
    write(other, "scripts/generate-messages.ts", "process.exit(1);\n");
    for (const path of packed) write(other, path, readFileSync(join(root, path), "utf8"));
    expect(run(other, "--if-none").status).toBe(0);
  });

  // Two test runs started together each ask for the files, and a second writing would first remove the first one's.
  it("are written once for two that need them at the same time", { timeout: 60_000 }, async () => {
    const root = project();
    const generator = join(root, "scripts/generate-messages.ts");
    writeFileSync(
      generator,
      `${readFileSync(generator, "utf8")}
import { appendFileSync } from "node:fs";
appendFileSync("writings", "one\\n");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
`,
    );
    const ended = () =>
      new Promise<number | null>((resolve) => {
        spawn(process.execPath, ["scripts/phone-files.ts", "--if-none"], { cwd: root }).once(
          "close",
          resolve,
        );
      });
    expect(await Promise.all([ended(), ended()])).toEqual([0, 0]);
    expect(readFileSync(join(root, "writings"), "utf8")).toBe("one\n");
    expect(writtenPhoneFiles(root)).toEqual([KOTLIN, STRINGS]);
  });

  it("are written past the lock a stopped writing left", { timeout: 60_000 }, () => {
    const root = project();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    write(root, `${PHONE_FILES_RECORD}.lock`, String(gone));
    expect(run(root, "--if-none").status).toBe(0);
    expect(writtenPhoneFiles(root)).toEqual([KOTLIN, STRINGS]);
  });

  // The global setup writes the files before the workers start only for a run that holds such a test.
  it("are asked for by each test file that reads them, and by no other", () => {
    expect(readPhoneFiles(["tests/phone-phrase-parity.test.ts"])).toBe(true);
    expect(readPhoneFiles(["src/core/phoneGlance.test.ts"])).toBe(true);
    expect(readPhoneFiles(["tests/phone-ci.test.ts", "tests/phone-files.test.ts"])).toBe(false);
  });

  // An install writes none, so pnpm check is what refuses a generator that fails. It
  // is all a held batch's fix runs on a batch's version (INF-16542).
  it.each([
    [".github/workflows/ci.yml", "code-checks"],
    [".github/workflows/verify.yml", "lane"],
  ])("are written by pnpm check, which %s runs after its install", (file, job) => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: { check: string };
    };
    expect(checkCommands(scripts.check).map((words) => words.join(" "))).toContain(
      "node scripts/phone-files.ts --if-none",
    );
    const { jobs } = loadYamlFile(file) as { jobs: Record<string, { steps: { run?: string }[] }> };
    const runs = (jobs[job]?.steps ?? []).map((step) => step.run ?? "");
    expect(runs.indexOf("pnpm check")).toBeGreaterThan(
      runs.indexOf("pnpm install --frozen-lockfile"),
    );
  });

  // The captain's approved plan: the choosers see what they see today. A chooser that reads a change may write both
  // versions' phone files, which fails in a job with nothing installed and then answers that the change reaches the app.
  it("have their generators' packages installed in every job that runs a phone or Android chooser", () => {
    const chooser = /scripts\/affected-(phone|android)\.ts/;
    const bare: string[] = [];
    let found = 0;
    for (const file of readdirSync(".github/workflows").filter((name) => name.endsWith(".yml"))) {
      const { jobs } = loadYamlFile(`.github/workflows/${file}`) as {
        jobs: Record<string, { steps?: { run?: string; uses?: string }[] }>;
      };
      for (const [id, job] of Object.entries(jobs)) {
        const steps = job.steps ?? [];
        const runs = steps.findIndex((step) => chooser.test(step.run ?? ""));
        if (runs < 0) continue;
        found += 1;
        if (!steps.slice(0, runs).some((step) => step.uses === "./.github/actions/phone-files"))
          bare.push(`${file}:${id}`);
      }
    }
    expect(found).toBeGreaterThan(0);
    expect(bare).toEqual([]);
  });

  it("are compared between two versions by what each version's generators write", {
    timeout: 60_000,
  }, () => {
    const root = project();
    const base = change(root, () => write(root, "words.txt", "send = Send it\n"));
    expect(phoneChange(root, base).paths).toEqual([STRINGS]);
  });

  it("show one a version no longer writes, though an earlier build left it behind", {
    timeout: 60_000,
  }, () => {
    const root = project();
    write(root, KOTLIN, "val send = 1\n");
    const base = change(root, () => rmSync(join(root, "android.txt")));
    expect(phoneChange(root, base).paths).toEqual([KOTLIN]);
  });

  it("count a word edited after a pass, in the phone file it is written into", {
    timeout: 60_000,
  }, () => {
    const root = project();
    const base = change(root, () => write(root, "notes.md", "Passed.\n"));
    const passed = change(root, () => write(root, "words.txt", "send = Send it\n"));
    const version = (head: string) => phoneVersion(root, base, head, { sincePass: true });
    const since = editsSince((args) => git(root, ...args), version(passed), version("HEAD"));
    expect(since.files).toEqual([STRINGS, "words.txt"]);
  });

  // phone.yml's release call compares HEAD with HEAD, beside tests that read the project's phone files.
  it("are not written to compare a version with itself", () => {
    const root = project();
    const version = phoneVersion(root, "HEAD", "HEAD");
    expect(version.head).toBe(version.point);
    expect(writtenPhoneFiles(root)).toEqual([]);
  });

  it("are unchanged by a change no generator reads", { timeout: 60_000 }, () => {
    const root = project();
    const base = change(root, () => write(root, "notes.md", "A note.\n"));
    expect(phoneChange(root, base).paths).toEqual([]);
  });
});
