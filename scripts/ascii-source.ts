import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Plugin } from "vite";

const WIDE = /(\\*)([^\u0000-\u007f])/g;
const WIDE_LETTER = /[^\u0000-\u007f]/;
const SCRIPT = /\.[cm]?js$/;

/**
 * Writes every built script in plain ASCII, each letter past it as a
 * `\uXXXX` escape (docs/architecture.md, "Loading the main code"). V8 keeps a
 * script's whole source in memory, at one byte a letter only while every
 * letter is ASCII: Node reads an ES module's file through UTF-8 decoding,
 * which gives a two-byte string once one letter is past ASCII, even a
 * Latin-1 one such as a no-break space. A single such letter in a comment
 * doubles the memory a large script's source takes.
 *
 * The escape means the same letter wherever it lands: in a string, a
 * template's cooked text, a regular expression (an astral letter as its two
 * escaped halves, which a `u` expression reads as one letter again), an
 * identifier and a comment. A letter written after a backslash, an identity
 * escape such as `"\→"`, keeps the meaning by dropping that backslash.
 *
 * It escapes once the bundle is complete, after every plugin's
 * `renderChunk`: Vite's own last `renderChunk` prints each chunk again with
 * esbuild in UTF-8 whenever the build's target is not `esnext`, as every
 * Electron target is, which turned earlier escapes back into the letters.
 * Worker bundles and scripts imported by `?url` reach the bundle as assets,
 * so those are escaped too. Once the files are written, the build reads
 * every script in its folder and refuses one still holding a letter past
 * ASCII, such as a file copied from the public folder as it is.
 */
export function asciiSourcePlugin(): Plugin {
  return {
    name: "ascii-source",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        for (const file of Object.values(bundle)) {
          if (file.type === "chunk") {
            file.code = ascii(file.code);
          } else if (SCRIPT.test(file.fileName)) {
            const text = typeof file.source === "string" ? file.source : new TextDecoder().decode(file.source);
            if (WIDE_LETTER.test(text)) file.source = ascii(text);
          }
        }
      },
    },
    writeBundle: {
      order: "post",
      sequential: true,
      handler(output) {
        if (!output.dir) return;
        refuseWideScripts(output.dir);
      },
    },
  };
}

/** Throws, naming each file and its first letter past ASCII, when a script under `dir` holds one. */
export function refuseWideScripts(dir: string): void {
  const wide = wideScripts(dir);
  if (wide.length === 0) return;
  throw new Error(
    [
      "These built scripts hold a letter past ASCII, which V8 keeps at two bytes a letter (docs/architecture.md, \"Loading the main code\"):",
      ...wide.map(({ file, letter, line }) => `  ${relative(process.cwd(), file)}: ${named(letter)} on line ${line}`),
      "The bundle's own scripts are escaped already, so each was written outside it, such as a copy from a public folder: write its letters past ASCII as \\uXXXX escapes.",
    ].join("\n"),
  );
}

/** `code` with each letter past ASCII written as a `\uXXXX` escape of the same meaning. */
export function ascii(code: string): string {
  if (!WIDE_LETTER.test(code)) return code;
  return code.replace(WIDE, (_, slashes: string, letter: string) => {
    const unit = `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`;
    return slashes.length % 2 === 1 ? slashes.slice(1) + unit : slashes + unit;
  });
}

type WideScript = { file: string; letter: string; line: number };

/** Each script under `dir` holding a letter past ASCII, with its first such letter. */
function wideScripts(dir: string): WideScript[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SCRIPT.test(entry.name))
    .flatMap((entry) => {
      const file = join(entry.parentPath, entry.name);
      const text = readFileSync(file, "utf8");
      const at = text.search(WIDE_LETTER);
      if (at < 0) return [];
      const letter = String.fromCodePoint(text.codePointAt(at) ?? 0);
      return [{ file, letter, line: text.slice(0, at).split("\n").length }];
    });
}

function named(letter: string): string {
  const code = (letter.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
  return `"${letter}" (U+${code})`;
}
