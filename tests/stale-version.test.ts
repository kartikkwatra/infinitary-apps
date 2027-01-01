import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BATCH_GENERATORS } from "../scripts/batch-regenerate.ts";
import { WORDING_FILE, WORDING_RECORDS } from "../scripts/generate-review-fingerprints.ts";
import { generatedJson, recordLine, textFingerprint } from "../scripts/review-records.ts";
import { LEFT_MAIN_REF } from "../scripts/stale-version.ts";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";
import { provideSetsid, stepCommand } from "./helpers/stepShell";

/**
 * The first mate's follow-up to INF-16989: a test step that a version's stale
 * generated file fails gets the same second try as `pnpm check`
 * (tests/batch-regenerate.test.ts). The project is run 52480261359's: a change
 * on the version rewords the served card text with a record, the version keeps
 * the older fingerprint, and the test that compares them reads a file the
 * branch changes. tests/unit-repeats.test.ts holds every way both tries can end.
 */
describe("a test step on a branch built on a version with a stale generated file", () => {
  const TEXT = "src/core/prompts/cardContract.ts";
  const READER = "src/core/pi/piResources.test.ts";
  const RESOURCES = "src/core/pi/piResources.ts";
  const words = {
    left: "Name the outcome first.\n",
    reworded: "Name the outcome first.\nAsk once.\n",
  };
  const fingerprint = (text: string) =>
    generatedJson({ CARD_AUTHORING: textFingerprint(text) }).trimEnd();

  /** What the branch leaves wrong for the languages checks, beside any stale file. */
  type Wrong = "nothing" | "a missing word" | "an out-of-step page";

  function branch({
    brokenToo = false,
    stale = true,
    wrong = "nothing",
  }: {
    brokenToo?: boolean;
    stale?: boolean;
    wrong?: Wrong;
  } = {}) {
    // A Mac reaches its temp folder through a link, and a run's report is matched by its files' real paths.
    const dir = realpathSync(scratchDir("infinitary-stale-version-"));
    const root = join(dir, "work");
    const gitEnv = {
      PATH: [join(dir, "bin"), process.env.PATH].join(delimiter),
      HOME: dir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=batch", "-c", "user.email=batch@localhost", ...args], {
        cwd: root,
        env: gitEnv,
        encoding: "utf8",
      }).trim();
    const write = (folder: string, path: string, text: string) => {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    };
    mkdirSync(root);
    git("init", "-q", "-b", "main");
    for (const file of ["tsconfig.node.json", "tsconfig.web.json"])
      cpSync(resolve(file), join(root, file));
    write(root, ".gitattributes", `${WORDING_FILE} linguist-generated\n`);
    write(root, TEXT, words.left);
    write(root, WORDING_FILE, fingerprint(words.left));
    write(root, RESOURCES, "export const resources = 1;\n");
    write(root, READER, 'import { resources } from "./piResources";\nvoid resources;\n');
    mkdirSync(join(root, "tests"));
    for (const script of BATCH_GENERATORS) write(root, script, "");
    // The fingerprints' generator as the batch runs it, reading the project's review records since main.
    write(
      root,
      "scripts/generate-review-fingerprints.ts",
      `import { readFileSync, writeFileSync } from "node:fs";
import { addedRecords, changeBase, generatedJson, reviewed, textAt, textFingerprint } from ${JSON.stringify(resolve("scripts/review-records.ts"))};
const root = process.cwd();
const base = changeBase(root);
const now = readFileSync(${JSON.stringify(TEXT)}, "utf8");
if (process.argv.includes("--check"))
  process.exit(JSON.parse(readFileSync(${JSON.stringify(WORDING_FILE)}, "utf8")).CARD_AUTHORING === textFingerprint(now) ? 0 : 1);
if (base && reviewed("CARD_AUTHORING", textAt(root, base, ${JSON.stringify(TEXT)}), now, addedRecords(root, ${JSON.stringify(WORDING_RECORDS)}, base)))
  writeFileSync(${JSON.stringify(WORDING_FILE)}, generatedJson({ CARD_AUTHORING: textFingerprint(now) }).trimEnd());
`,
    );
    // The languages step's other checks: a word each language needs, and a page each translation follows. The first of
    // its commands notes the try.
    const languageTries = join(dir, "language-tries");
    write(
      root,
      "scripts/generate-messages.ts",
      `import { appendFileSync, readFileSync } from "node:fs";
if (process.argv.includes("--compiled")) appendFileSync(${JSON.stringify(languageTries)}, "tried\\n");
const lines = (tag) => readFileSync("words/" + tag + ".txt", "utf8").split("\\n").length;
if (process.argv.includes("--check") && lines("de") < lines("en")) process.exit(1);
`,
    );
    write(root, "scripts/docs-site-keyboard.ts", "");
    write(
      root,
      "scripts/docs-site-languages.ts",
      `import { readFileSync } from "node:fs";
const steps = (page) => readFileSync(page, "utf8").match(/^\\d\\./gm).length;
process.exit(steps("docs-site/install.md") === steps("docs-site/de/install.md") ? 0 : 1);
`,
    );
    write(root, "words/en.txt", "Accounts\n");
    write(root, "words/de.txt", "Konten\n");
    write(root, "docs-site/install.md", "1. Download the app.\n");
    write(root, "docs-site/de/install.md", "1. Lade die App herunter.\n");
    const commit = (subject: string) => {
      git("add", "-A");
      git("commit", "-q", "-m", subject);
      return git("rev-parse", "HEAD");
    };
    const left = commit("chore: start");
    write(root, TEXT, words.reworded);
    write(
      root,
      `${WORDING_RECORDS}/ask-once.md`,
      `${recordLine("CARD_AUTHORING", words.left, words.reworded)}\n`,
    );
    if (!stale) write(root, WORDING_FILE, fingerprint(words.reworded));
    const version = commit(
      "feat(cards): ask once, beside a change that kept the older fingerprint",
    );
    write(root, RESOURCES, `export const resources = ${brokenToo ? "'broken'" : 2};\n`);
    if (wrong === "a missing word") write(root, "words/en.txt", "Accounts\nProjects\n");
    if (wrong === "an out-of-step page")
      write(root, "docs-site/install.md", "1. Download the app.\n2. Open it.\n");
    const head = commit("feat(forge): the change on the version");

    // Vitest, however pnpm starts it: the reader's comparison, in its exit status and JSON report. It notes what the
    // tests see of the checkout's history.
    const tries = join(dir, "tries");
    write(
      dir,
      "bin/pnpm",
      `#!${process.execPath}
const { execFileSync, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const main = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]).status === 0;
const commits = execFileSync("git", ["rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim();
appendFileSync(${JSON.stringify(tries)}, \`\${commits} commit, \${main ? "main" : "no main"}\n\`);
const { CARD_AUTHORING } = JSON.parse(readFileSync(${JSON.stringify(WORDING_FILE)}, "utf8"));
const now = createHash("sha256").update(readFileSync(${JSON.stringify(TEXT)}, "utf8")).digest("hex").slice(0, 16);
const passed = CARD_AUTHORING === now && !readFileSync(${JSON.stringify(RESOURCES)}, "utf8").includes("broken");
const report = process.argv.find((arg) => arg.startsWith("--outputFile.json="));
const status = passed ? "passed" : "failed";
if (report) writeFileSync(report.split("=")[1], JSON.stringify({ testResults: [{ name: resolve(${JSON.stringify(READER)}), status, assertionResults: [{ status }] }] }));
process.exit(passed ? 0 : 1);
`,
    );
    chmodSync(join(dir, "bin/pnpm"), 0o755);
    provideSetsid(join(dir, "bin"));

    const noted = (log: string) =>
      existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    /** A job's test step after its base step, which keeps where a branch built on a version left main. */
    const ran = (
      base: string,
      [program = "", ...args]: string[],
      env: Record<string, string> = {},
    ) => {
      if (base !== left) git("update-ref", LEFT_MAIN_REF, left);
      const { status, stdout, stderr } = spawnSync(program, args, {
        cwd: root,
        env: { ...gitEnv, CHANGE_BASE: base, ...env },
        encoding: "utf8",
      });
      return {
        status,
        stdout,
        said: stdout + stderr,
        tries: noted(tries),
        head: git("rev-parse", "HEAD"),
        wording: readFileSync(join(root, WORDING_FILE), "utf8"),
      };
    };
    // Its job hides main's ref first, so the fixture has none.
    const reached = (base: string) =>
      ran(base, [
        process.execPath,
        resolve("scripts/unit-repeats.ts"),
        ...["--reach", "--root", root, "--base", base, "--end-history", "--run"],
      ]);
    // As GitHub runs a step: its script in a file, handed to its shell, with main's ref still there.
    const browser = (base: string, env: Record<string, string> = {}) => {
      const { jobs } = loadYamlFile(".github/workflows/ci.yml") as {
        jobs: Record<string, { steps: { name?: string; run?: string; shell?: string }[] }>;
      };
      const step = jobs["browser-tests"]?.steps.find(({ name }) => name === "Browser tests");
      write(dir, "step.sh", String(step?.run));
      git("update-ref", "refs/remotes/origin/main", left);
      // The step names its shell's script from the project's folder, which this checkout stands in for.
      const command = stepCommand(step?.shell, join(dir, "step.sh")).map((word) =>
        word === "scripts/stale-version.ts" ? resolve(word) : word,
      );
      return ran(base, command, { GROUP: "1", GROUPS: "3", ...env });
    };
    // The step reads the branch merged onto main, which moved after the branch left it.
    const languages = (base: string) => {
      git("checkout", "-q", "-b", "moved", left);
      write(root, "docs/sharing.md", "A link stands until its sharer ends it.\n");
      git("update-ref", "refs/remotes/origin/main", commit("docs: say how long a link stands"));
      git("checkout", "-q", "main");
      const step = ran(base, ["bash", resolve("scripts/languages-on-main.sh"), "origin/main"], {
        TMPDIR: dir,
      });
      return { ...step, tries: noted(languageTries), left: git("status", "--porcelain") };
    };
    return { left, version, head, reached, browser, languages };
  }

  it("passes the tests a change reaches once the generators wrote the file again, in the same checkout as the first try, and commits nothing", () => {
    const { version, head, reached } = branch();
    const ran = reached(version);
    expect(ran.status, ran.said).toBe(0);
    expect(ran.stdout).toContain(`- \`${READER}\``);
    expect(ran.stdout).toContain(`changed ${WORDING_FILE}, and 1 of those test runs passed`);
    expect(ran.wording).toBe(fingerprint(words.reworded));
    expect(ran.tries).toEqual(["1 commit, no main", "1 commit, no main"]);
    expect(ran.head).toBe(head);
  });

  it("passes the browser tests the same way", () => {
    const { version, head, browser } = branch();
    const ran = browser(version);
    expect(ran.status, ran.said).toBe(0);
    expect(ran.stdout).toContain(`changed ${WORDING_FILE}, and 1 of those steps passed`);
    expect(ran.head).toBe(head);
  });

  // Run 52493335962: a test ran a check of its own in the job's checkout, which wrote the files there, so the job's own
  // second try found none to change and never ran.
  it("writes nothing from a check one of the job's tests starts", () => {
    const { version, browser } = branch();
    const ran = browser(version, { VITEST: "true" });
    expect(ran.status).toBe(1);
    expect(ran.tries).toHaveLength(1);
    expect(ran.wording).toBe(fingerprint(words.left));
  });

  it.each(["reached", "browser"] as const)(
    "still fails a %s test the change itself broke",
    (step) => {
      const { version, ...steps } = branch({ brokenToo: true });
      const ran = steps[step](version);
      expect(ran.status).toBe(1);
      expect(ran.tries).toHaveLength(2);
      expect(ran.stdout).toMatch(new RegExp(`changed ${WORDING_FILE}, and 0 of those .* passed`));
    },
  );

  it.each(["reached", "browser"] as const)(
    "still fails a %s test on a branch measured from where it left main, and writes nothing",
    (step) => {
      const { left, ...steps } = branch();
      const ran = steps[step](left);
      expect(ran.status).toBe(1);
      expect(ran.tries).toHaveLength(1);
      expect(ran.wording).toBe(fingerprint(words.left));
    },
  );

  /**
   * The follow-up from INF-22314, whose run 52515305143 failed Languages on main on 45 stale lines of its version once
   * main had moved. Bounded check of the step's rule over every pairing of where the branch is measured from, whether a
   * generated file is stale and what the branch itself leaves wrong, 12 in all: the step passes only when nothing is
   * wrong beside a stale file, and that one only on a branch built on a version.
   */
  describe("Languages on main", () => {
    const cases = (["the version", "where it left main"] as const).flatMap((from) =>
      [true, false].flatMap((stale) =>
        (["nothing", "a missing word", "an out-of-step page"] as const).map((wrong) => ({
          from,
          stale,
          wrong,
          passes: wrong === "nothing" && (!stale || from === "the version"),
          tries: stale && from === "the version" ? 2 : 1,
        })),
      ),
    );

    it.each(cases)(
      "measured from $from, stale file $stale, $wrong wrong: passes $passes in $tries tries",
      ({ from, stale, wrong, passes, tries }) => {
        const { left, version, head, languages } = branch({ stale, wrong });
        const ran = languages(from === "the version" ? version : left);
        expect(ran.status, ran.said).toBe(passes ? 0 : 1);
        expect(ran.tries).toHaveLength(tries);
        expect(ran.stdout.includes(`changed ${WORDING_FILE}, and `)).toBe(tries === 2);
        // It wrote the file in the merged checkout alone, and committed nothing.
        expect(ran).toMatchObject({ head, left: "" });
      },
    );
  });
});
