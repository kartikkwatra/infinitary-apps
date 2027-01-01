import { cutText } from "@shared/textCut";
import { escapeCardText } from "../orchestrator/cardText";
import { longText } from "../orchestrator/longText";

/**
 * The one way a Secrets card draws a command (docs/secrets.md, "Commands on a
 * card"): on the card of one use, on a row of a shared card, on the Arguments
 * line of Everything that was checked and on the card for bringing secrets in.
 * Every line break stays, and a long command folds under its first lines.
 */

/** Past this many lines or characters a command folds. */
const LONG_LINES = 6;
const LONG_CHARS = 540;
/** What a folded command shows; the characters fill those lines at a card's widest. */
const START_LINES = 4;
const START_CHARS = 360;

/**
 * One argument as a shell would read it back: bare when it needs no quotes,
 * otherwise in single quotes, which keep every character as it is, with an
 * inner single quote written '\''.
 */
function shellWord(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

/** A program and its arguments as one command a person can read. */
export function shellWords(words: readonly string[]): string {
  return words.map(shellWord).join(" ");
}

/**
 * A command's drawing. `mark` names it on its card, so one the person opened
 * stays open when the card is drawn again (`data-inf-fold`).
 */
export function commandDrawn(command: string, mark: string): string {
  const lines = command.split("\n");
  if (lines.length <= LONG_LINES && command.length <= LONG_CHARS)
    return `<code class="secret-cmd">${escapeCardText(command)}</code>`;
  const start = cutText(lines.slice(0, START_LINES).join("\n"), START_CHARS);
  return longText(command, `${start}…`, mark, "secret-cmd");
}

/**
 * The drawing's look, which each card that shows a command carries: an older
 * window or phone brings its own frame stylesheet, so the line breaks and the
 * fold never depend on it. Each rule outranks its card's own `code`, `details`
 * and `summary` rules.
 */
export const COMMAND_STYLE = `
    :is(.secret-request, .secret-bring) .secret-cmd { display:block; box-sizing:border-box; max-width:none; margin:0; padding:7px 10px; background:var(--bg-0); border:1px solid var(--line-1); border-radius:var(--radius-s); font-family:var(--font-mono); font-size:var(--text-sm); line-height:1.5; color:var(--fg-1); white-space:pre-wrap; overflow-wrap:anywhere; }
    :is(.secret-request, .secret-bring) details.secret-cmd > summary { display:block; margin:0; font-size:inherit; color:inherit; }
    .secret-cmd > summary::before { content:none; }
    .secret-cmd .inf-ask-start { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:${START_LINES}; overflow:hidden; white-space:pre-wrap; }
    .secret-cmd :is(.inf-ask-all, .inf-ask-less) { display:inline-block; font-family:var(--font-ui); color:var(--accent); }
    .secret-cmd:not([open]) .inf-ask-less, .secret-cmd[open] :is(.inf-ask-start, .inf-ask-all) { display:none; }
    .inf-ask:has(input:not(:checked)) .secret-cmd { opacity:0.45; text-decoration:line-through; text-decoration-color:var(--fg-3); }`;
