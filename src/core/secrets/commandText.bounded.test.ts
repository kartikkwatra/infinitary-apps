import { DomUtils, parseDocument } from "htmlparser2";
import { describe, expect, it } from "vitest";
import { commandDrawn, shellWords } from "./commandText";

// Intent: the outside request #3434 (a long inline script on a Secrets card
// lost its line breaks and pushed the rest of the card out of view) and
// docs/secrets.md, "Commands on a card". The rule: every command a Secrets
// card draws reads back as exactly the arguments it was given to draw, line
// breaks included, whether or not it folds.
// A bounded check: every argument of up to 4 of the 8 pieces below (4,681),
// each behind `sh -c`, drawn by the real commandDrawn and read back here by a
// small reader of a shell's own quoting, which shares nothing with the code.

const PIECES = [
  "\n",
  " ",
  "'",
  "# note",
  '<b a="1">&amp;',
  "\\",
  "step --one\n\n  step --two\n",
  "long".repeat(70),
];
const BOUND = 4;

function* scripts(): Generator<string> {
  let sized = [""];
  yield "";
  for (let size = 1; size <= BOUND; size++) {
    sized = sized.flatMap((start) => PIECES.map((piece) => start + piece));
    yield* sized;
  }
}

/** The words a POSIX shell splits a command into, for bare text, '...' and \x. */
function shellReads(command: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  for (let i = 0; i < command.length; i++) {
    const at = command[i] as string;
    if (at === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) throw new Error("A quote never closes.");
      word = (word ?? "") + command.slice(i + 1, end);
      i = end;
    } else if (at === "\\") word = (word ?? "") + command[++i];
    else if (at === " ") {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + at;
  }
  return word === undefined ? words : [...words, word];
}

/** What the card holds: the whole command, and the start it shows while folded. */
function read(drawn: string): { whole: string; start?: string } {
  const page = parseDocument(drawn);
  const [fold] = DomUtils.getElementsByTagName("details", page, true);
  if (!fold) return { whole: DomUtils.textContent(page) };
  const [whole] = DomUtils.getElementsByTagName("div", fold, true);
  const start = DomUtils.findOne((node) => node.attribs.class === "inf-ask-start", [fold], true);
  if (!whole || !start) throw new Error("A fold without its start or its whole text.");
  return { whole: DomUtils.textContent(whole), start: DomUtils.textContent(start) };
}

describe("a command drawn on a Secrets card", () => {
  it(`reads back as the arguments that run, for every script of up to ${BOUND} pieces`, () => {
    let folded = 0;
    let open = 0;
    for (const script of scripts()) {
      const argv = ["/bin/sh", "-c", script];
      const { whole, start } = read(commandDrawn(shellWords(argv), "command/a"));
      const back = shellReads(whole);
      if (back.length !== 3 || back.some((word, i) => word !== argv[i]))
        expect(back, JSON.stringify(script)).toEqual(argv);
      if (start === undefined) {
        open += 1;
        continue;
      }
      folded += 1;
      // A folded command shows its own first characters as they are, and says there is more.
      if (!start.endsWith("…") || !whole.startsWith(start.slice(0, -1)))
        expect(start, JSON.stringify(script)).toBe(whole);
    }
    // Both drawings were reached.
    expect(Math.min(folded, open)).toBeGreaterThan(500);
    expect(folded + open).toBe(4681);
  });

  it.each([
    ["six lines", "a\n".repeat(5), false],
    ["seven lines", "a\n".repeat(6), true],
    ["540 characters", "a".repeat(540), false],
    ["541 characters", "a".repeat(541), true],
  ])("folds past six lines or 540 characters: %s", (_size, command, folds) => {
    expect(commandDrawn(command, "command/a").includes("<details")).toBe(folds);
  });
});
