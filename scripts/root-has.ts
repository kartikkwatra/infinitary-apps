/**
 * No style asks the whole page (docs/renderer.md, "Styles that follow a
 * state"): a selector that hangs :has() on html or :root makes the browser
 * search the page, and work out styles again, each time anything on it
 * changes, for as long as the window is open. A part that follows a state
 * wears its own mark instead, which its component sets.
 *
 * This reads every stylesheet of the window, the app's own panels and the
 * built-in runbooks' panels, and refuses such a selector unless `KEPT` lists it.
 *
 *   node scripts/root-has.ts   exits 1 naming each such selector
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOTS = ["src/renderer/src/", "src/panels/", "resources/runbooks/"];

const STYLES = "src/renderer/src/design/styles.css";
const rail = (side: string) =>
  `html:has( [data-rail="${side}"]:not([data-rail-closed]) > [data-side-panel]:not([data-side-panel-off-rail]):is( :not([data-side-panel-collapsed], [hidden]), [data-side-panel-held] ) )`;

/**
 * The selectors kept, as `file: selector` with its spaces collapsed. Taking
 * the three side panel rules out left a typed letter's time as it was; the
 * Settings rule is not measured. The list only shrinks.
 */
export const KEPT: readonly string[] = [
  `${STYLES}: html[data-window-material="translucent"]:has([data-screen-label="Settings"]) body`,
  `${STYLES}: ${rail("left")}`,
  `${STYLES}: html:has([data-rail="left"]:not([data-rail-closed]) > [data-create-panel-slot]:not([hidden]))`,
  `${STYLES}: ${rail("right")}`,
];

/**
 * The page's root element, then :has( before any space or combinator, in an
 * open bracket too: html:not(:has(.gate)) asks the page the same question.
 */
const ROOT_HAS = /(?<![\w.#-])(?:html|:root)(?![\w-])(?:\[[^\]]*\]|\([^(){}]*\)|\([^(){}]*|[^\s>+~,{}()[\]])*:has\(/gi;

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** Each rule of a stylesheet whose selector hangs :has() on the root element, with its line. */
export function rootHasRules(css: string): { line: number; selector: string }[] {
  const words = css.replace(/\/\*[\s\S]*?\*\//g, blank);
  const code = words.replace(/"[^"\n]*"|'[^'\n]*'/g, blank);
  const starts = [...code.matchAll(ROOT_HAS)].map(
    ({ index }) => Math.max(...["{", "}", ";"].map((mark) => code.lastIndexOf(mark, index))) + 1,
  );
  return [...new Set(starts)].map((start) => {
    const from = start + code.slice(start).search(/\S/);
    return {
      line: code.slice(0, from).split("\n").length,
      selector: words.slice(from, code.indexOf("{", from)).replace(/\s+/g, " ").trim(),
    };
  });
}

export function rootHasProblems(files: Record<string, string>, kept = KEPT): string[] {
  const problems: string[] = [];
  const unused = new Set(kept);
  for (const [path, css] of Object.entries(files)) {
    if (!ROOTS.some((root) => path.startsWith(root)) || !path.endsWith(".css")) continue;
    for (const { line, selector } of rootHasRules(css)) {
      if (kept.includes(`${path}: ${selector}`)) unused.delete(`${path}: ${selector}`);
      else
        problems.push(
          `${path}:${line}: ${selector} searches the whole page at every change to it; mark the thing itself, with an attribute its component sets, and style from that mark (docs/renderer.md, "Styles that follow a state")`,
        );
    }
  }
  for (const entry of unused) problems.push(`scripts/root-has.ts: KEPT lists ${entry}, which is gone; remove it`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const paths = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", ...ROOTS], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter((path) => path.endsWith(".css"));
  const files: Record<string, string> = {};
  for (const path of new Set(paths)) {
    try {
      files[path] = readFileSync(path, "utf8");
    } catch {}
  }
  const problems = rootHasProblems(files);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  }
}
