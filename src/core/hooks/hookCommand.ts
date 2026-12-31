import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { HOOK_FILE_MAX_BYTES, type HookArg, type HookFile, type HookPart } from "@shared/hooks";
import { hostPlatform } from "../platform";
import { digestFile, needsItsFolder } from "../programFile";

/**
 * The files a hook's command line names, and the line with each replaced by
 * a placeholder for its kept copy (docs/hooks.md, "Kept copies"): only a
 * copy of what the person approved runs, never the file as it is later. A
 * native program is the exception: it loads the libraries beside it, so it
 * runs where it is installed, while its bytes are the approved ones.
 *
 * A file counts when a word of the line, quotes taken off, resolves to a
 * regular file under the home folder or the project's folder: an absolute
 * path, one under `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (in Claude Code's
 * documented form `"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh` too), or a
 * relative path, which Claude Code runs from the project's folder. A word
 * that names a file from the project's folder and is not kept so marks the
 * hook `unkept`, since it would run what the crewmate's working copy holds:
 * one under `$CLAUDE_PROJECT_DIR`, `./` or `../` anywhere in the line, or a
 * relative path where the line names a program to run or the script a shell
 * or interpreter runs (`.claude/hooks/guard.sh`, `bash scripts/check.sh`),
 * in a user hook or missing from the project's folder. A name with no folder
 * counts only as that script (`python3 guard.py`): anywhere else it may be
 * any word. Other relative arguments, such as `eslint src/`, are what a
 * program reads, which is not pinned. Once the line has left the top of the
 * working copy, as after `cd packages/a`, a relative path is never looked up
 * in the project's folder, where another file may have its name. What code
 * given inline names (`bash -c '...'`) is not kept either: that code stays as
 * written, and a shell's that starts with a file from the project's folder
 * marks the hook `unkept`.
 */

export type HookPlaces = {
  home: string;
  /** The project's own folder, for a project's hook; never a task's working copy. */
  project?: string;
};

/** A run of characters a shell reads as one word's text, quotes and expansions of the two folders included. */
const WORD = /(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|<>()`'"])+/g;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A word's text with its quotes taken off. */
function unquoted(word: string): string {
  let text = "";
  for (const piece of word.match(/"[^"]*"|'[^']*'|[^'"]+/g) ?? []) {
    if (piece.startsWith("'")) text += piece.slice(1, -1);
    else text += piece.startsWith('"') ? piece.slice(1, -1) : piece;
  }
  return text;
}

/** Whether a path is absolute where `platform` reads it. */
const absoluteOn = (text: string, platform: NodeJS.Platform) =>
  platform === "win32" ? win32.isAbsolute(text) : isAbsolute(text);

/**
 * A text that starts with the project's folder, by its variable or from
 * where a hook runs. Windows parts folders at either slash; elsewhere `\`
 * is a character of a name, as in the pattern `.\w+$`.
 */
const namesProject = (text: string, platform: NodeJS.Platform) =>
  /^(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|\.\.?\/)/.test(text) ||
  (platform === "win32" && /^\.\.?\\/.test(text));

/**
 * A path, or a script's name, that is looked up from the folder a shell is
 * in; what `~` or a variable starts leads where that says.
 */
const isRelative = (text: string, platform: NodeJS.Platform) =>
  text !== "" && !absoluteOn(text, platform) && !/^[~$]/.test(text);

/**
 * A word that names a file from the project's folder, which a crewmate's
 * hook would read from its working copy, where the crewmate writes, unless
 * a kept copy runs in its place.
 */
function fromProject(
  word: string,
  role: WordRole | undefined,
  platform: NodeJS.Platform = hostPlatform(),
): boolean {
  const text = unquoted(word);
  if (role === "shell") return codeFromProject(text, platform);
  if (role === "other") return false;
  if (platform === "win32")
    return fromProjectOnWindows(inShWords(text, platform), role !== undefined);
  if (namesProject(text, platform)) return true;
  return role !== undefined && text.includes("/") && isRelative(text, platform);
}

/**
 * `fromProject` for a line cmd.exe runs, whose paths take either slash and
 * may start at a drive's own folder (`C:guard.cmd`). cmd.exe expands
 * neither `~` nor `$NAME`, and leaves `%NAME%` as it is while this computer
 * has no such variable, so a path under one of those that has no kept copy
 * is read from the working copy, as any other relative path is. A path under
 * a variable it has, such as `%USERPROFILE%\guard.cmd`, leads where that
 * variable says.
 */
function fromProjectOnWindows(text: string, runs: boolean): boolean {
  if (namesProject(text, "win32")) return true;
  if (!runs || win32.isAbsolute(text)) return false;
  const variable = /^%([^%:]+)(?::[^%]*)?%/.exec(text)?.[1];
  const known = variable !== undefined && process.env[variable] !== undefined;
  return text.includes("/") || (!known && /\\|^[A-Za-z]:/.test(text));
}

/** A word's text with the home and project folders named as sh names them, where cmd.exe has names of its own. */
function inShWords(text: string, platform = hostPlatform()): string {
  if (platform !== "win32") return text;
  return text
    .replace(/^~\\/, "~/")
    .replace(/%(?:CLAUDE_PROJECT_DIR|CD)%(?=[\\/])/gi, () => "$CLAUDE_PROJECT_DIR");
}

/** The shells that take an option's name only from the next word; zsh takes `-oerrexit` too. */
const PLAIN_SHELLS = ["sh", "bash", "dash"];
const SHELLS = [...PLAIN_SHELLS, "zsh"];

/**
 * bash's long options that hold an o or a c. It takes each with one dash too,
 * where those letters are not its `-o` and `-c`.
 */
const NOT_BASH_LONG =
  "(?!-(?:login|noediting|noprofile|norc|posix|protected|rcfile|restricted|verbose|version|wordexp)$)";

/** Each program's short options that take no value, which may stand before one that does, as in `-ne`. */
const FLAGS = {
  python: "-[bBdEiIOPqRsStuvx]*",
  ruby: "-[acdlnpsSUvwWy0-9]*",
  perl: "-[acdfglnpsStTuUvwWX0-9]*",
};

/**
 * Programs whose first argument that is not an option is the script they
 * run, each with its options that give it code inline or a module instead:
 * in the same word, which the group holds, or else in the next. An option
 * with a value attached, such as `ruby -rset`, holds no other option's letter.
 */
const RUNS_SCRIPT = new Map<string, RegExp>([
  ...PLAIN_SHELLS.map((shell): [string, RegExp] => [
    shell,
    new RegExp(`^${NOT_BASH_LONG}-[A-Za-z]*c[A-Za-z]*$`),
  ]),
  ["zsh", /^-[A-Za-np-z]*c[A-Za-z]*$/],
  // node reads its code from the next word even after `--print=1`.
  ["node", /^(?:-e|-p|-pe|--print(?:=.*)?|--eval(?:=(.*))?)$/s],
  ["bun", /^(?:-[ep]|--(?:eval|print)(?:=|$))(.*)$/s],
  ["python", new RegExp(`^${FLAGS.python}[cm](.*)$`, "s")],
  ["python3", new RegExp(`^${FLAGS.python}[cm](.*)$`, "s")],
  ["ruby", new RegExp(`^${FLAGS.ruby}e(.*)$`, "s")],
  ["perl", new RegExp(`^${FLAGS.perl}[eE](.*)$`, "s")],
]);

/** A program's entry in `RUNS_SCRIPT`: looked up by its file name, a Windows path's and `.exe` included. */
const programName = (program: string) => win32.basename(program).replace(/\.exe$/i, "");

/** The entry of an interpreter under its other names: a version's (`python3.12`), Debian's `nodejs` and Windows' `py`. */
function otherName(name: string): string {
  if (name === "nodejs") return "node";
  return name === "py" ? "python" : name.replace(/[\d.]+$/, "");
}

/** The name `RUNS_SCRIPT` holds for the interpreter a word calls, or the word's own file name. */
function interpreterName(program: string): string {
  const called = programName(program);
  return RUNS_SCRIPT.has(called) ? called : otherName(called);
}

/** What may stand before a command's program: a variable it sets, a shell's own word, or a program that starts it. */
const BEFORE_PROGRAM =
  /^(?:[A-Za-z_]\w*=.*|!|\{|if|then|elif|else|while|until|do|exec|command|(?:.*\/)?(?:env|nohup|nice|time))$/s;

/** Code a program is given inline: a shell's is a command line of its own, another program's is not. */
type InlineCode = "shell" | "other";

/** Matches one of these options alone. */
const oneOf = (options: string) => new RegExp(`^(?:${options.trim().split(/\s+/).join("|")})$`);

const PYTHON_VALUE = new RegExp(`^(?:${FLAGS.python}[WX]|--check-hash-based-pycs)$`);

/**
 * The options, of `RUNS_SCRIPT`'s programs and of those that start another
 * (`BEFORE_PROGRAM`), whose value is the next argument, so that value is not
 * the script, as each program's own help and a run of it say. One missing
 * here makes its value read as the script: the hook is then listed as Not
 * run, unless that value is a full path or a kept file, when the script after
 * it goes unchecked. One missing from the last four, which start another
 * program, makes its value read as that program. bun's `--config` is not
 * one: its value counts only after `=`.
 */
const OPTION_VALUE = new Map<string, RegExp>([
  ...PLAIN_SHELLS.map((shell): [string, RegExp] => [
    shell,
    new RegExp(`^(?:${NOT_BASH_LONG}[-+][A-Za-z]*[oO][A-Za-z]*|--?rcfile|--?init-file)$`),
  ]),
  ["zsh", /^(?:[-+][A-Za-np-z]*o|--emulate)$/],
  [
    "node",
    // i18n-exempt: node's own options, never shown
    oneOf(`
      -r -C --(?:experimental-)?loader --allow-fs-(?:read|write) --build-snapshot-config
      --conditions --(?:cpu|heap)-prof-(?:dir|interval|name) --debug-port --diagnostic-dir
      --disable-(?:proto|warning) --dns-result-order --env-file(?:-if-exists)?
      --experimental-(?:config-file|sea-config|test-isolation) --heapsnapshot-near-heap-limit
      --(?:heapsnapshot|report|watch-kill)-signal --icu-data-dir --import --input-type
      --inspect-(?:port|publish-uid) --localstorage-file --max-http-header-size
      --max-old-space-size-percentage --network-family-autoselection-attempt-timeout
      --openssl-config --redirect-warnings --report-(?:dir|directory|filename) --require --run
      --secure-heap(?:-min)? --snapshot-blob --test-(?:concurrency|global-setup|isolation)
      --test-coverage-(?:branches|exclude|functions|include|lines) --test-(?:name|skip)-pattern
      --test-reporter(?:-destination)? --test-(?:rerun-failures|shard|timeout) --title
      --tls-(?:cipher-list|keylog) --trace-event-(?:categories|file-pattern)
      --trace-require-module --unhandled-rejections --use-largepages --v8-pool-size --watch-path
    `),
  ],
  [
    "bun",
    // i18n-exempt: bun's own options, never shown
    oneOf(`
      -r -d -l -F --preload --require --import --conditions --console-depth --cron-(?:period|title)
      --(?:cpu|heap)-prof-(?:dir|interval|name) --cwd --define --dns-result-order --drop
      --elide-lines --env-file --extension-order --feature --fetch-preconnect --filter --install
      --jsx-(?:factory|fragment|import-source|runtime) --loader --main-fields
      --max-http-header-size --port --shell --title --tsconfig-override --unhandled-rejections
      --user-agent
    `),
  ],
  ["python", PYTHON_VALUE],
  ["python3", PYTHON_VALUE],
  [
    "ruby",
    new RegExp(
      `^(?:${FLAGS.ruby}[rICEX]|--(?:(?:external-|internal-)?encoding|enable|disable|dump))$`,
    ),
  ],
  ["perl", new RegExp(`^${FLAGS.perl}I$`)],
  ["env", /^(?:-[A-Za-z0]*[uP]|--unset)$/],
  ["nice", /^(?:-n|--adjustment)$/],
  ["exec", /^-[cl]*a$/],
  ["time", /^(?:-[A-Za-z]*[fo]|--format|--output)$/],
]);

/** The options that run a program in another folder, which follows in the same word or the next. */
const OPTION_FOLDER = new Map<string, RegExp>([
  ["bun", /^--cwd(?:=|$)(.*)$/s],
  ["ruby", new RegExp(`^${FLAGS.ruby}[CX](.*)$`, "s")],
  ["env", /^(?:-C|--chdir(?:=|$))(.*)$/s],
]);

/** The option that has a shell read its script from standard input, alone or within a cluster. */
const SHELL_INPUT = new RegExp(`^${NOT_BASH_LONG}-[A-Za-z]*s[A-Za-z]*$`);
const ZSH_INPUT = /^-[A-Za-np-z]*s[A-Za-z]*$/;

/** An option that has `name` read its program from standard input, so a word after it is that program's argument. */
function readsInput(name: string, option: string): boolean {
  if (!SHELLS.includes(name)) return option === "-";
  return (name === "zsh" ? ZSH_INPUT : SHELL_INPUT).test(option);
}

/**
 * What an option of `name` leaves for the word after it: a value, the
 * folder the program runs in, or nothing; `folder` is one it names itself.
 */
function optionTakes(
  name: string,
  option: string,
): { folder?: string; next: "" | "value" | "folder" } {
  const folder = OPTION_FOLDER.get(name)?.exec(option)?.[1];
  if (folder) return { folder, next: "" };
  if (folder === "") return { next: "folder" };
  return { next: OPTION_VALUE.get(name)?.test(option) ? "value" : "" };
}

/** What a program does with one of its arguments: the script it runs, code it is given inline, or neither. */
type Role = "script" | InlineCode;

/** What a line does with one of its words: a program it starts, or what that program does with it. */
type WordRole = "program" | Role;

type ArgumentReader = {
  /** The next argument's role, and the folder an option has the program run in. */
  read: (text: string) => { role?: Role | undefined; folder?: string };
  /** No argument so far was the program's script or its code. */
  waits: () => boolean;
};

/**
 * Reads the arguments of the program `name` in their order. Only a shell
 * takes more options between `-c` and its code; `node -p` before another
 * option runs a script, and every other program takes the next word as its
 * code even when that starts with a dash.
 */
function argumentReader(name: string): ArgumentReader {
  const inline = RUNS_SCRIPT.get(name);
  const shell = SHELLS.includes(name);
  let next: Role | undefined = inline && "script";
  let value: "" | "value" | "folder" = "";
  const read: ArgumentReader["read"] = (text) => {
    if (value || !next) {
      const folder = value === "folder" ? { folder: text } : {};
      value = "";
      return folder;
    }
    const option =
      text.startsWith("-") ||
      (shell && /^\+[A-Za-z]/.test(text)) ||
      (name === "bun" && text === "run");
    if (option && (next !== "other" || name === "node")) {
      const code = inline?.exec(text);
      if (code) next = code[1] ? undefined : shell ? "shell" : "other";
      else if (next === "other") next = "script";
      const takes = optionTakes(name, text);
      value = takes.next;
      return takes.folder === undefined ? {} : { folder: takes.folder };
    }
    const role = next;
    next = undefined;
    return { role };
  };
  return { read, waits: () => next === "script" };
}

/** The folder the line is in: a path from the top of the working copy, `~` outside it, undefined when it cannot be told. */
type Folder = string | undefined;
const TOP = ".";
const OUTSIDE = "~";

/** The folder that `cd` or a folder option naming `to` leads to. */
function folderAfter(from: Folder, to: string): Folder {
  if (/^(?:\$CLAUDE_PROJECT_DIR|\$\{CLAUDE_PROJECT_DIR\}|%CLAUDE_PROJECT_DIR%)$/i.test(to))
    return TOP;
  if (isAbsolute(to) || /^(?:~|\$HOME\b|\$\{HOME\}|%USERPROFILE%)/i.test(to)) return OUTSIDE;
  if (from === undefined || to === "" || to === "-" || /[$%]/.test(to)) return undefined;
  if (from === OUTSIDE) return OUTSIDE;
  return posix.join(from, to.replace(/\\/g, "/")).replace(/(?<=.)\/$/, "");
}

/** The line with each break after a backslash as spaces, as a shell joins them, every index kept. */
const joinedLines = (command: string) =>
  command.replace(/\\\r?\n/g, (joint) => " ".repeat(joint.length));

type LineWord = {
  word: string;
  index: number;
  /** What an organization's hook is read by, on each command's first word and its interpreter's arguments alone. */
  plain?: WordRole | undefined;
  /** A program, past what may stand before one. */
  program: boolean;
  /** Certainly a file the line runs from the working copy, so one with no folder in its name is a file too. */
  script: boolean;
  /** Code a program is given inline, which names no file by itself. */
  code?: InlineCode | undefined;
  /** The line is at the top of the working copy here, so a relative path is the project folder's. */
  top: boolean;
};

/**
 * Each word of a command line with whether the line runs it: a program, at
 * the line's start and after each `;`, `&`, `|`, `(` or line break, never
 * after a redirection such as `&>` or `2>&1`, or the script a shell or
 * interpreter it names runs, as an argument or from `<`. Code given inline,
 * as `bash -c` or `node -e` takes it, is the command's own text, kept whole.
 *
 * `plain` is what an organization's hook is read by. It knows only a
 * program at a command's start and the arguments of an interpreter named
 * there: reading more would stop every call of a hook that runs now.
 *
 * `program`, `script` and `code` follow the line as a shell does: past what
 * stands before a program with its options, past redirections, and into the
 * folder a `cd` leads to. Text over several lines, in quotes or after `<<`,
 * and a comment are never commands. Since `bun lint` runs a package's script
 * by its name, a name counts after `bun` only with an ending.
 */
function* lineWords(command: string): Generator<LineWord> {
  let end = 0;
  let plainly = argumentReader("");
  /** The quote, `#` or `<<` whose text the words are in, and the word that ends a `<<`. */
  let aside = "";
  let heredoc = "";
  let starts = true;
  /** The word before the program whose options are read. */
  let before = "";
  let name = "";
  let args = argumentReader("");
  /** What the next word is to the option before it, of the program in `before`. */
  let value: "" | "value" | "folder" = "";
  let input = false;
  let folder: Folder = TOP;
  /** The folder an option gives this one command. */
  let own: { folder: Folder } | undefined;
  let moves = false;
  /** What each open parenthesis or backquote returns the line to. */
  const outer: { by: string; folder: Folder; starts: boolean; before: string }[] = [];
  const pushed: Folder[] = [];
  const enter = (to: string) => {
    own = { folder: folderAfter(own ? own.folder : folder, to) };
  };

  for (const match of command.matchAll(WORD)) {
    const word = match[0];
    const text = unquoted(word);
    const index = match.index ?? 0;
    const between = command.slice(end, index);
    const gap = between.replace(/&>>?|>>?&|<&/g, "");
    const first = end === 0 ? /^\s*$/.test(gap) : /[;&|(\n]/.test(gap);
    if (first) plainly = argumentReader(programName(text));
    const plain = first ? "program" : plainly.read(text).role;
    end = index + word.length;

    let shell = "";
    /** The word goes on from a substitution, as `/lib` does in `$(pwd)/lib`. */
    let joined = false;
    for (const [at, ch] of [...between].entries()) {
      if (ch === "\n" && aside === "#") aside = "";
      if (ch === "\n" && aside === "" && heredoc) aside = "<<";
      if (ch === aside) {
        aside = "";
        // The text those quotes held is one argument, such as code after `-c`.
        args.read("");
      }
      // A quote WORD left alone has its pair on a later line.
      else if (/['"]/.test(ch) && !aside && command.includes("\n", index - between.length + at))
        aside = ch;
      else if (!aside) {
        shell += ch;
        if (moves && /[;&|\n()`]/.test(ch)) {
          folder = /[(`]/.test(ch) ? undefined : OUTSIDE;
          moves = false;
        }
        const closes = ch === ")" || (ch === "`" && outer.at(-1)?.by === ch);
        joined = closes && outer.length > 0;
        if (closes || ch === "(" || ch === "`") {
          if (!closes) outer.push({ by: ch, folder, starts, before });
          // A `)` that closes nothing ends a `case` pattern, and a command follows it.
          const to = (closes && outer.pop()) || { folder, starts: true, before: "" };
          ({ folder, starts, before } = to);
          value = "";
          args = argumentReader("");
          own = undefined;
        }
      }
    }
    const inText = aside !== "";
    if (aside === "<<" && text === heredoc && between.includes("\n")) aside = heredoc = "";
    if (!inText && word.startsWith("#")) aside = "#";

    let program = false;
    let script = false;
    let code: InlineCode | undefined;
    if (!inText && !aside && !joined) {
      if (/[;&|(\n]/.test(shell.replace(/&>>?|>>?&|<&|>\|/g, ""))) {
        starts = true;
        before = value = "";
        args = argumentReader("");
        own = undefined;
      }
      const redirect = /[<>]+[&|]?(?=\s*$)/.exec(shell)?.[0];
      if (redirect !== undefined || (/^\d+$/.test(word) && /[<>]/.test(command[end] ?? ""))) {
        if (redirect === "<<") heredoc = text.replace(/^-/, "");
        script = redirect === "<" && args.waits();
      } else if (value) {
        if (value === "folder") enter(text);
        value = "";
      } else if (starts && before && text.startsWith("-")) {
        const takes = optionTakes(before, text);
        if (takes.folder) enter(takes.folder);
        value = takes.next;
      } else if (starts) {
        const called = programName(text);
        // `env` takes any name before `=`, and `$(cat .env)` and `$VARS` hold settings for it.
        const setting = before === "env" && /^\$|=/.test(text);
        starts = setting || BEFORE_PROGRAM.test(text);
        if (starts) before = setting ? before : called;
        else {
          program = true;
          name = interpreterName(text);
          args = argumentReader(name);
          input = false;
          script = text.includes("/");
          moves = /^(?:cd|chdir|pushd)$/i.test(text);
          if (/^pushd$/i.test(text)) pushed.push(folder);
          if (/^popd$/i.test(text) && pushed.length > 0) folder = pushed.pop();
        }
      } else if (moves) {
        if (!/^(?:-[A-Za-z@]+|--|\/d)$/i.test(text)) {
          folder = folderAfter(folder, text);
          moves = false;
        }
      } else {
        input ||= args.waits() && readsInput(name, text);
        const { role, folder: to } = args.read(text);
        if (to !== undefined) enter(to);
        if (role !== "script") code = role;
        else script = !input && (name !== "bun" || win32.extname(text) !== "");
      }
    }
    const here = own ? own.folder : folder;
    yield {
      word,
      index,
      plain,
      program,
      script: script && here !== OUTSIDE,
      code,
      top: here === TOP,
    };
  }
}

/**
 * A word the line runs from the working copy, unless a kept copy runs in its
 * place. One that starts with a variable is what that variable holds, but
 * for the two that cmd.exe reads as the working copy.
 */
function runsWorkingCopy({ word, plain, script, code }: LineWord): boolean {
  if (fromProject(word, code ?? plain)) return true;
  const text = unquoted(word);
  if (/^%(?!(?:CLAUDE_PROJECT_DIR|CD)%)[^%]+%/i.test(text)) return false;
  return script && isRelative(text, hostPlatform());
}

/**
 * Whether a shell's inline code starts by running a file from the project's
 * folder. A shell reads it on Windows too, so its words are read as sh does.
 * Only its first command is read, since a `cd` may have moved where a later
 * one looks.
 */
function codeFromProject(line: string, platform: NodeJS.Platform): boolean {
  let programs = 0;
  for (const { word, program, script, code } of lineWords(joinedLines(line))) {
    if (program) programs += 1;
    if (programs > 1) return false;
    const text = unquoted(word);
    if (code === "shell" && codeFromProject(text, platform)) return true;
    if ((program || script) && namesProject(text, platform)) return true;
    if (script && isRelative(text, platform)) return true;
  }
  return false;
}

/**
 * A word's text with its quotes taken off and the two folders' names
 * expanded; undefined when it expands anything else, is a name with no
 * folder that is not a script the line runs, or is relative where the line
 * has left the top of the working copy.
 */
function wordPath({ word, script, top }: LineWord, places: HookPlaces): string | undefined {
  const text = unquoted(word);
  const project = places.project;
  const expanded = inShWords(text)
    .replace(/^~(?=\/|$)/, places.home)
    .replace(/\$\{HOME\}|\$HOME\b/g, places.home)
    .replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, project ?? "\u0000");
  if (expanded.includes("\u0000") || expanded.includes("$")) return undefined;
  if (!script && !expanded.includes("/") && !expanded.includes(sep)) return undefined;
  if (expanded.startsWith("-")) return undefined;
  if (isAbsolute(expanded)) return resolve(expanded);
  return project && top ? resolve(project, expanded) : undefined;
}

const under = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}${sep}`);

/** A file a command names; a program's bytes are not held, since no copy of it is kept. */
export type NamedHookFile = HookFile & { data?: Buffer };

async function readNamed(path: string): Promise<NamedHookFile | "large" | undefined> {
  try {
    const found = await stat(path);
    if (!found.isFile()) return undefined;
    const exec = (found.mode & 0o111) !== 0;
    if (await needsItsFolder(path))
      return { path, sha256: await digestFile(path), size: found.size, exec, program: true };
    if (found.size > HOOK_FILE_MAX_BYTES) return "large";
    const data = await readFile(path);
    return { path, sha256: sha256(data), size: data.length, exec, data };
  } catch {
    return undefined;
  }
}

/** What a hook's command names, each file read now. */
type NamedFiles = {
  files: NamedHookFile[];
  large: boolean;
  /** A word names a file from the project's folder that has no kept copy, so it would run from the working copy. */
  unkept: boolean;
};

/**
 * Where the regular file at `path` sits in `files`, read into it once;
 * `large` for one too large to keep, and undefined when there is none under
 * the home folder or the project's folder.
 */
async function fileAt(
  path: string | undefined,
  files: NamedHookFile[],
  places: HookPlaces,
): Promise<number | "large" | undefined> {
  const inside =
    path !== undefined &&
    (under(path, places.home) || (places.project !== undefined && under(path, places.project)));
  if (!inside) return undefined;
  const index = files.findIndex((file) => file.path === path);
  if (index >= 0) return index;
  const read = await readNamed(path);
  return read === undefined || read === "large" ? read : files.push(read) - 1;
}

/** The files a command names and its parts, each file read now. */
export async function hookCommandFiles(
  command: string,
  places: HookPlaces,
): Promise<NamedFiles & { parts: HookPart[] }> {
  const files: NamedHookFile[] = [];
  const parts: HookPart[] = [];
  let large = false;
  let unkept = false;
  let at = 0;
  for (const each of lineWords(joinedLines(command))) {
    const { word, index: start } = each;
    const index = each.code ? undefined : await fileAt(wordPath(each, places), files, places);
    if (index === "large") large = true;
    if (index === undefined || index === "large") {
      if (runsWorkingCopy(each)) unkept = true;
      continue;
    }
    if (start > at) parts.push(command.slice(at, start));
    parts.push({ file: index });
    at = start + word.length;
  }
  if (at < command.length) parts.push(command.slice(at));
  return { files, parts, large, unkept };
}

/**
 * `text` with `${CLAUDE_PROJECT_DIR}` replaced by `folder`: the one thing
 * Claude Code replaces in an exec-form hook, where `$CLAUDE_PROJECT_DIR`,
 * `$HOME` and `~` reach the program as they are.
 */
export const withProject = (text: string, folder: string) =>
  text.replace(/\$\{CLAUDE_PROJECT_DIR\}/g, () => folder);

type ExecWord = {
  text: string;
  role?: WordRole | undefined;
  /** No option before it has the program run in another folder. */
  top: boolean;
};

/**
 * Each text of Claude Code's exec form, a program with its arguments
 * (docs/hooks.md, "A hook with args"), with what the program does with it.
 * Nothing is a shell's here: each text is one word as it stands, quotes, `~`
 * and `$HOME` included.
 */
function* execWords(command: string, args: readonly string[]): Generator<ExecWord> {
  yield { text: command, role: "program", top: true };
  const reader = argumentReader(interpreterName(command));
  let folder: Folder = TOP;
  for (const text of args) {
    const { role, folder: to } = reader.read(text);
    if (to !== undefined) folder = folderAfter(folder, to);
    yield { text, role, top: folder === TOP };
  }
}

/** Whether a program is named by a path, not looked up by its name; Windows reads `C:guard.exe` as one. */
const byPath = (text: string, platform: NodeJS.Platform) =>
  text.includes("/") || (platform === "win32" && /\\|^[A-Za-z]:/.test(text));

/**
 * Whether the working copy decides what a text of an exec-form hook runs or
 * names, unless a kept copy takes its place. The program, by a path, and the
 * script a shell or interpreter runs, by any name, are what runs.
 */
function execFromProject({ text, role }: ExecWord, platform: NodeJS.Platform): boolean {
  if (role === "shell") return codeFromProject(text, platform);
  if (role === "other") return false;
  const runs = role === "script" || (role === "program" && byPath(text, platform));
  return (runs && !absoluteOn(text, platform)) || namesProject(text, platform);
}

/**
 * The files an exec-form hook names, each with the place of its kept copy.
 * Code given inline is no path: it stays as written.
 */
export async function hookArgsFiles(
  command: string,
  args: readonly string[],
  places: HookPlaces,
): Promise<NamedFiles & { parts: HookPart[]; args: HookArg[] }> {
  const platform = hostPlatform();
  const files: NamedHookFile[] = [];
  const kept: HookArg[] = [];
  let large = false;
  let unkept = false;
  for (const each of execWords(command, args)) {
    const { text, role, top } = each;
    const placed = withProject(text, places.project ?? "\u0000");
    const code = role === "shell" || role === "other";
    const names = role === "script" || (!code && byPath(text, platform));
    const path =
      !names || placed.includes("\u0000")
        ? undefined
        : isAbsolute(placed)
          ? resolve(placed)
          : places.project && top
            ? resolve(places.project, placed)
            : undefined;
    const file = await fileAt(path, files, places);
    if (file === "large") large = true;
    if (typeof file !== "number" && execFromProject(each, platform)) unkept = true;
    kept.push({ text, ...(typeof file === "number" ? { file } : {}) });
  }
  const [program, ...rest] = kept;
  return {
    files,
    parts: [program?.file === undefined ? command : { file: program.file }],
    args: rest,
    large,
    unkept,
  };
}

/** A hook's arguments as they run: each kept file by its place, any other as its text. */
export const argParts = (args: readonly HookArg[]): HookPart[] =>
  args.map(({ text, file }) => (file === undefined ? text : { file }));

/**
 * The first text of an exec-form hook that `platform` would read from the
 * working copy, each file it keeps standing at the path `at` gives.
 */
function execWorkingCopyWord(
  parts: readonly HookPart[],
  at: (index: number) => string | undefined,
  platform: NodeJS.Platform,
): string | undefined {
  const texts = parts.map((part) => (typeof part === "string" ? part : (at(part.file) ?? "")));
  const [command = "", ...args] = texts;
  for (const each of execWords(command, args))
    if (execFromProject(each, platform)) return each.text;
  return undefined;
}

/**
 * Why an organization's hook command cannot run as written, or undefined
 * when it can (docs/hooks.md, "An organization's hooks"): each program the
 * line runs, and each script a shell or interpreter it names runs, must be
 * an absolute path the administrator installed, and no word may name a
 * file from the project's folder, since the crewmate's working copy would
 * decide what runs.
 */
export function organizationCommandProblem(
  command: string,
): "not-absolute" | "working-copy" | undefined {
  const absolute = (word: string) => {
    const text = unquoted(word);
    return posix.isAbsolute(text) || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(text);
  };
  let any = false;
  for (const { word, plain } of lineWords(command)) {
    any = true;
    if (fromProject(word, plain)) return "working-copy";
    if ((plain === "program" || plain === "script") && !absolute(word)) return "not-absolute";
  }
  return any ? undefined : "not-absolute";
}

/**
 * The first word of a hook's line, or of a hook with `args`, that a Windows
 * computer would read from the crewmate's working copy, its kept copies set
 * aside. A hook has one when it was kept on a Mac or Linux computer, where
 * `\` parts no folders, or by a version that did not read the word as a path.
 */
export function windowsWorkingCopyWord(hook: {
  parts: readonly HookPart[];
  args?: readonly HookPart[] | undefined;
  files: readonly { name: string }[];
}): string | undefined {
  const copy = (index: number) => win32.join("C:\\", hook.files[index]?.name ?? "");
  if (hook.args) return execWorkingCopyWord([...hook.parts, ...hook.args], copy, "win32");
  for (const { word, plain, code } of lineWords(runLine(hook.parts, copy, "win32") ?? ""))
    if (fromProject(word, code ?? plain, "win32")) return unquoted(word);
  return undefined;
}

/** A path as one shell word, in single quotes. */
export function shellWord(path: string, platform: NodeJS.Platform = hostPlatform()): string {
  if (platform === "win32") return `"${path.replace(/"/g, '""')}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command line that runs, each file part naming what runs in its place
 * (`copy` gives a file index's path: its kept copy, or a program's own
 * path), or undefined when a copy is missing.
 */
export function runLine(
  parts: readonly HookPart[],
  copy: (index: number) => string | undefined,
  platform: NodeJS.Platform = hostPlatform(),
): string | undefined {
  let line = "";
  for (const part of parts) {
    if (typeof part === "string") {
      line += part;
      continue;
    }
    const path = copy(part.file);
    if (!path) return undefined;
    line += shellWord(path, platform);
  }
  return line;
}

/** Where a kept copy sits under a folder of copies: its fingerprint, then its own name. */
export function keptCopyPath(root: string, file: { sha256: string; name: string }): string {
  return join(root, file.sha256, file.name);
}

/**
 * What an approved hook still runs from the working copy, each file it keeps
 * set aside: only one approved while Infinitary did not read that word as
 * what runs.
 */
export function unkeptScript(hook: {
  parts: readonly HookPart[];
  args?: readonly HookArg[] | undefined;
  files: readonly Pick<HookFile, "path">[];
}): string | undefined {
  const at = (index: number) => hook.files[index]?.path;
  if (hook.args)
    return execWorkingCopyWord([...hook.parts, ...argParts(hook.args)], at, hostPlatform());
  for (const each of lineWords(joinedLines(runLine(hook.parts, at) ?? "")))
    if (runsWorkingCopy(each)) return unquoted(each.word);
  return undefined;
}
