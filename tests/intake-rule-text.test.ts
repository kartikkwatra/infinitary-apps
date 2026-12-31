/**
 * The list step's closed check of its own prompts (docs/outside-intake.md, "The rule").
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { extractRulePrompt, loadIntakePage } from "../scripts/evals/intakeFixture.ts";
import { directionMismatches } from "../scripts/intake/rule-text.mjs";

const RULE_CLI = fileURLToPath(new URL("../scripts/intake/rule-text.mjs", import.meta.url));
const PAGE = fileURLToPath(new URL("../docs/outside-intake.md", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

// The intake prompts are short pointers whose one home is rule-text.mjs, which prints the text to
// save with a closing `Rule text <hash>` line, and the page quotes them from the script, never a
// hand copy (INF-9438's approved plan, part prompt-pointer).
describe("rule-text.mjs, the intake prompts' one home", () => {
  const RULE_LINE = /^Rule text ([0-9a-f]{12})$/;
  const printed = (rule: string) =>
    execFileSync(process.execPath, [RULE_CLI, "--rule", rule], { encoding: "utf8" })
      .trimEnd()
      .split("\n");

  it("prints each prompt ending with the hash of every line above it, as the page quotes it", () => {
    const page = readFileSync(PAGE, "utf8");
    for (const [rule, first] of [
      ["round", "Outside intake round."],
      ["thank-yous", "Outside intake thank-yous."],
    ] as const) {
      const lines = printed(rule);
      expect(lines[0]).toBe(first);
      const hash = lines.at(-1)?.match(RULE_LINE)?.[1];
      expect(hash, rule).toBe(
        createHash("sha256").update(lines.slice(0, -1).join("\n")).digest("hex").slice(0, 12),
      );
      expect(page, rule).toContain(lines.map((line) => `> ${line}`).join("\n"));
    }
    expect(extractRulePrompt(loadIntakePage())).toBe(printed("round").join("\n"));
  });

  it("fails a page whose quote was edited by hand until --write-page quotes the script again", () => {
    const dir = mkdtempSync(join(tmpdir(), "rule-text-"));
    dirs.push(dir);
    const page = readFileSync(PAGE, "utf8");
    const edited = join(dir, "page.md");
    const handEdit = page.replace("\n> - Drop: from ", "\n> - Drop: also from ");
    expect(handEdit).not.toBe(page);
    writeFileSync(edited, handEdit);
    const stale = spawnSync(process.execPath, [RULE_CLI, "--check", "--page", edited], {
      encoding: "utf8",
    });
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain("Page mismatch");
    execFileSync(process.execPath, [RULE_CLI, "--write-page", "--page", edited]);
    expect(readFileSync(edited, "utf8")).toBe(page);
  });

  it("answers whether a saved prompt's Rule text line is main's, for each rule", () => {
    for (const rule of ["round", "thank-yous"]) {
      const hash = printed(rule).at(-1)?.match(RULE_LINE)?.[1] ?? "";
      const stale = spawnSync(
        process.execPath,
        [RULE_CLI, "--rule", rule, "--check", "--saved", "Rule text 0123456789ab"],
        {
          encoding: "utf8",
        },
      );
      expect(stale.status, rule).toBe(1);
      expect(stale.stdout).toContain(`main's is ${hash}`);
      // A task's goal ends with the whole "Saved rule:" line, which the page has its crewmate pass.
      for (const saved of [`Rule text ${hash}`, `Saved rule: Rule text ${hash}`]) {
        const same = spawnSync(
          process.execPath,
          [RULE_CLI, "--rule", rule, "--check", "--saved", saved],
          { encoding: "utf8" },
        );
        expect(same.status, `${rule}: ${saved}`).toBe(0);
      }
    }
  });

  // INF-18781: the list step reports a direction the brief carries that the page does not hold.
  it("fails a brief whose intake direction the page lacks or holds at an older revision", () => {
    const check = (directions: string) =>
      spawnSync(process.execPath, [RULE_CLI, "--check", "--directions", directions], {
        encoding: "utf8",
      });
    expect(check("d:d-iv2d2b 4, d:d-m261wr 4").status).toBe(0);
    expect(check("none").status).toBe(0);
    // The page has the list step pass the brief's whole line.
    expect(check("Intake directions: d:d-iv2d2b 4, d:d-m261wr 4").status).toBe(0);
    expect(check("Intake directions: none").status).toBe(0);
    const behind = check("d:d-iv2d2b 5, d:d-m261wr 5, d:d-zz9999 1");
    expect(behind.status).toBe(1);
    expect(behind.stdout.trim().split("\n")).toEqual([
      "Direction mismatch: d:d-iv2d2b is at revision 5, and the page holds 4.",
      "Direction mismatch: d:d-m261wr is at revision 5, and the page holds 4.",
      "Direction mismatch: the page does not list d:d-zz9999 (revision 1).",
    ]);
    const unread = check("d:d-m261wr revision 4");
    expect(unread.status).toBe(1);
    expect(unread.stdout).toContain("cannot read");
  });

  // INF-18781: the list step reports each direction the brief carries that the page lacks or holds older.
  it("reports each lacked or older direction for every page and brief of three directions", () => {
    const ids = ["d:d-aa", "d:d-bb", "d:d-cc"];
    const every = (choices: number[]) =>
      ids.reduce<number[][]>((all) => all.flatMap((row) => choices.map((c) => [...row, c])), [[]]);
    // 0 is absent; the brief carries one revision past any the page holds.
    for (const held of every([0, 1, 2]))
      for (const carried of every([0, 1, 2, 3])) {
        const page = ids
          .map((id, i) => (held[i] ? `| \`${id}\` | ${held[i]} | A section |` : ""))
          .join("\n");
        const brief =
          ids.flatMap((id, i) => (carried[i] ? [`${id} ${carried[i]}`] : [])).join(", ") || "none";
        const named = directionMismatches(page, brief).map((line) => line.match(/d:d-[a-z]+/)![0]);
        expect(named, `${page}\n${brief}`).toEqual(ids.filter((_, i) => carried[i]! > held[i]!));
      }
  });
});
