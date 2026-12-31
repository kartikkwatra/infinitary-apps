import { execFileSync } from "node:child_process";

const WORD_CATALOG = /^src\/shared\/i18n\/messages\/[^/]+\/[^/]+\.json$/;

export function catalogPatch(changed: readonly string[], revisions: readonly string[], root: string): string {
  const catalogs = changed.filter((file) => WORD_CATALOG.test(file));
  if (catalogs.length === 0) return "";
  return execFileSync(
    "git",
    ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
      "--src-prefix=a/", "--dst-prefix=b/", "-U0", ...revisions, "--", ...catalogs],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
}

const wordSegments = new Intl.Segmenter("en", { granularity: "word" });

/** Word boundaries still count in catalogs such as Japanese and Chinese, which do not space words. */
function hasSeveralWords(text: string): boolean {
  let seen = false;
  for (const { isWordLike } of wordSegments.segment(text)) {
    if (!isWordLike) continue;
    if (seen) return true;
    seen = true;
  }
  return false;
}

/** Catalogs are formatted as one JSON entry per line. Pair both sides by key, not hunk or position. */
export function replacedCatalogWords(patch: string): Set<string> {
  const words = new Set<string>();
  for (const file of patch.split(/^diff --git /m)) {
    const path = /^a\/\S+ b\/(\S+)/.exec(file)?.[1];
    if (!path || !WORD_CATALOG.test(path)) continue;
    const removed = new Map<string, string>();
    const added = new Map<string, string>();
    for (const line of file.split("\n")) {
      const entry = /^([+-])\s*("(?:[^"\\]|\\.)*")\s*:\s*("(?:[^"\\]|\\.)*")\s*,?\s*$/.exec(line);
      if (!entry) continue;
      const [, sign, key, value] = entry;
      if (key !== undefined && value !== undefined)
        (sign === "-" ? removed : added).set(JSON.parse(key), JSON.parse(value));
    }
    for (const [key, before] of removed) {
      const after = added.get(key);
      if (after === undefined || before === after) continue;
      for (const text of [before, after]) if (hasSeveralWords(text)) words.add(text);
    }
  }
  return words;
}
