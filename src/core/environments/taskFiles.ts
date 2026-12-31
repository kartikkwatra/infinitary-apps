import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  listFilesInside,
  markFilesInside,
  readFilesInside,
  ScriptFailed,
  type Start,
  scriptInside,
  writeFileInside,
} from "../../../worker-environments/lib/files.ts";
import { kindAt, plainFiles } from "../files/noFollow";
import { KeyedTurns } from "../keyedTurns";
import { UnsupportedWork } from "../workspace/workMove";

/**
 * The files of a task whose working copy is inside its environment
 * (docs/worker-environments.md, "The copy inside"). A command's files are
 * inside, and the app's own commands read and write files here, at the same
 * paths. So a file one of them names is brought here before it runs, and what
 * it wrote is given to the inside after.
 *
 * Evidence, card bodies and the other folders the app keeps come here whole.
 * Of the temporary folder, and of files git ignores in the working copy, only
 * what a command names does, since they can be large and go with the task.
 *
 * What stands inside is a command's to choose, so nothing is written or read
 * here through a link, or in a git folder.
 */
export type FilesPlace = {
  /** The environment's id: a new one holds none of the files noted for the one before. */
  id: string;
  start: Start;
  cwd: string;
  /** The task's folders that come here whole. */
  kept: readonly string[];
  /** Those of which only a named file does. */
  lent: readonly string[];
  /** Where what crossed is noted, outside every one of those folders. */
  note: string;
};

/** A file's bytes as both sides last agreed on them: its mark inside, and its stamp here. */
type Crossed = { inside: string; here: string };
type Note = { id: string; files: Record<string, Crossed> };

/** What a named file can itself name files in, such as a card's body or a change's story. */
const NAMES_FILES = new Set([".html", ".json", ".md", ".txt", ".css", ".js", ".svg"]);
const READ_FOR_NAMES = 2 ** 20;
const LEVELS_OF_NAMES = 3;
const MOST_NAMES = 2_000;
const SENT_AT_ONCE = 4;

/** Ends with this when a path named is not in the copy. */
const NOT_THERE = 66;
/**
 * The files git ignores at and below the paths named, three words each: a
 * kind (`l` a link, `x` a file that runs, `f` any other), the path in the
 * copy, and where a link leads.
 */
// i18n-exempt: a shell script
const IGNORED = `
cd -- "$1" || exit 1
shift
for path do
  [ -e "$path" ] || [ -L "$path" ] || { printf %s "$path" >&2; exit ${NOT_THERE}; }
done
list=$(mktemp) || exit 1
trap 'rm -f "$list"' EXIT
git -c 'safe.directory=*' ls-files -z --others --ignored --exclude-standard -- "$@" >"$list" || exit 1
[ -s "$list" ] || exit 0
xargs -0 sh -c 'for path do
  if [ -L "$path" ]; then printf "l\\0%s\\0%s\\0" "$path" "$(readlink "$path")"
  elif [ -x "$path" ]; then printf "x\\0%s\\0\\0" "$path"
  else printf "f\\0%s\\0\\0" "$path"
  fi
done' sh <"$list"
`;

export class TaskFiles {
  readonly #at: FilesPlace;
  readonly #roots: readonly string[];
  readonly #turns = new KeyedTurns();
  #files: Map<string, Crossed> | undefined;

  constructor(at: FilesPlace) {
    this.#at = at;
    this.#roots = [at.cwd, ...at.kept, ...at.lent].map((folder) => resolve(folder));
  }

  #inTurn<T>(work: (files: Map<string, Crossed>) => Promise<T>): Promise<T> {
    return this.#turns.run("files", async () => {
      this.#files ??= await this.#read();
      const before = JSON.stringify([...this.#files]);
      try {
        return await work(this.#files);
      } finally {
        if (JSON.stringify([...this.#files]) !== before) await this.#save(this.#files);
      }
    });
  }

  /** Brings the folders the app keeps, as they stand inside; a file deleted there goes here too. */
  bringKept(): Promise<void> {
    return this.#inTurn((files) => this.#bringKept(files));
  }

  /**
   * Brings the files git ignores at and below each path of `named`, relative
   * to the working copy, as a move that keeps them does (`packWork`): each
   * whole, with its right to run and a link as a link. Any that does not
   * arrive throws.
   */
  bringIgnored(named: readonly string[]): Promise<void> {
    return this.#inTurn(async (files) => {
      const { cwd, start } = this.#at;
      for (const path of named)
        if (!isWithin(cwd, resolve(cwd, path)) && resolve(cwd, path) !== resolve(cwd))
          // i18n-exempt: why a move stopped, quoted in its own words as every other cause is (`workMove.ts`)
          throw new UnsupportedWork(
            `${path}, named to move with it, is not inside its working copy`,
          );
      const said = await scriptInside(start, IGNORED, [cwd, ...named]).catch((caught: unknown) => {
        if (caught instanceof ScriptFailed && caught.code === NOT_THERE)
          // i18n-exempt: why a move stopped, quoted in its own words as every other cause is
          throw new UnsupportedWork(
            `${caught.message}, named to move with it, is not in its working copy`,
          );
        throw caught;
      });
      const words = said.split("\0");
      const plain: string[] = [];
      const runs: string[] = [];
      const links: { path: string; to: string }[] = [];
      for (let at = 0; at + 2 < words.length; at += 3) {
        const [kind, name = "", to = ""] = words.slice(at, at + 3);
        const path = resolve(cwd, name);
        if (kind === "l") links.push({ path, to });
        else plain.push(path);
        if (kind === "x") runs.push(path);
      }
      // i18n-exempt: why a move stopped, quoted in its own words as every other cause is
      const didNot = (path: string) =>
        new UnsupportedWork(`${relative(cwd, path)}, named to move with it, could not be brought`);
      const marks = await markFilesInside(start, plain);
      await this.#bring(files, marks);
      for (const path of plain) {
        const here = files.get(path)?.here;
        if (!marks.has(path) || !here || (await stampOf(path)) !== here) throw didNot(path);
      }
      for (const path of runs) await chmod(path, 0o700);
      for (const { path, to } of links) {
        if (!to || !(await this.#mayCross(path, true))) throw didNot(path);
        if ((await kindAt(path)) === "folder") throw didNot(path);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await rm(path, { force: true });
        await symlink(to, path);
      }
    });
  }

  /** Gives the inside every file the app wrote in the task's folders since it last did. */
  give(): Promise<void> {
    return this.#inTurn((files) => this.#give(files));
  }

  /**
   * Runs one of the app's commands, `said` being the words it was given:
   * with the files they name here before, and what it wrote inside after.
   * `words` reads the answer's own, which name what the command wrote. Files
   * that did not cross stop no command, such as the report that says why;
   * `failed` hears of them.
   */
  async around<T>(
    said: string,
    run: () => Promise<T>,
    words: (answer: T) => string,
    failed: (caught: unknown) => void,
  ): Promise<T> {
    await this.#inTurn(async (files) => {
      // A file the app wrote meanwhile would otherwise look like one a command deleted.
      await this.#give(files);
      await this.#bringKept(files);
      await this.#bringNamed(files, said);
    }).catch(failed);
    const began = await this.#fileClock();
    let told = said;
    try {
      const answer = await run();
      told += `\n${words(answer)}`;
      return answer;
    } finally {
      await this.#giveWritten(told, began).catch(failed);
    }
  }

  async #bringKept(files: Map<string, Crossed>): Promise<void> {
    const { start, kept } = this.#at;
    const inside = await listFilesInside(start, kept);
    for (const [path, crossed] of files) {
      if (inside.has(path) || !kept.some((folder) => isWithin(folder, path))) continue;
      files.delete(path);
      if ((await this.#mayCross(path)) && (await stampOf(path)) === crossed.here)
        await rm(path, { force: true });
    }
    await this.#bring(files, inside);
  }

  async #bringNamed(files: Map<string, Crossed>, said: string): Promise<void> {
    const seen = new Set<string>();
    let texts = [said];
    for (let level = 0; level < LEVELS_OF_NAMES && texts.length; level++) {
      const names = texts
        .flatMap((text) => this.#namedIn(text))
        .filter((path) => !seen.has(path))
        .slice(0, MOST_NAMES);
      for (const path of names) seen.add(path);
      const found = await markFilesInside(this.#at.start, [...new Set(names)]);
      texts = [];
      for (const path of await this.#bring(files, found))
        if (
          NAMES_FILES.has(extname(path)) &&
          Number(found.get(path)?.split(" ")[1]) <= READ_FOR_NAMES
        )
          texts.push(await readFile(path, "utf8").catch(() => ""));
    }
  }

  /** Answers which of the files `inside` may be here: nothing reads or writes any other one's path. */
  async #bring(
    files: Map<string, Crossed>,
    inside: ReadonlyMap<string, string>,
  ): Promise<string[]> {
    const allowed: string[] = [];
    const changed: string[] = [];
    for (const [path, mark] of inside) {
      if (!(await this.#mayCross(path))) continue;
      allowed.push(path);
      const crossed = files.get(path);
      if (crossed?.inside !== mark || (await stampOf(path)) !== crossed.here) changed.push(path);
    }
    await readFilesInside(this.#at.start, changed, async (path, file) => {
      // Gone since it was listed, or never a plain file.
      if (typeof file === "string") return;
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      if ((await kindAt(path)) === "folder") await rmdir(path);
      const making = `${path}.${randomUUID().slice(0, 8)}`;
      try {
        await pipeline(Readable.from(file), createWriteStream(making, { mode: 0o600 }));
        await rename(making, path);
      } catch (caught) {
        await rm(making, { force: true });
        throw caught;
      }
      const here = await stampOf(path);
      if (here) files.set(path, { inside: inside.get(path) as string, here });
    });
    return allowed;
  }

  async #give(files: Map<string, Crossed>): Promise<void> {
    const written: string[] = [];
    for (const folder of [...this.#at.kept, ...this.#at.lent])
      for (const name of await plainFiles(folder)) {
        const path = join(folder, name);
        if ((await stampOf(path)) !== files.get(path)?.here) written.push(path);
      }
    await this.#send(files, written);
  }

  #giveWritten(said: string, began: number): Promise<void> {
    return this.#inTurn(async (files) => {
      await this.#give(files);
      const written: string[] = [];
      for (const path of new Set(this.#namedIn(said))) {
        if (!isWithin(this.#at.cwd, path) || !(await this.#mayCross(path))) continue;
        const found = await stat(path).catch(() => undefined);
        // A program can keep a file's own time of writing, but not its time of change.
        if (!found?.isFile() || found.ctimeMs < began) continue;
        if ((await stampOf(path)) !== files.get(path)?.here) written.push(path);
      }
      await this.#send(files, written);
    });
  }

  /**
   * Now, as a file written now would have it. The system stamps files from a
   * clock of its own that runs some milliseconds behind `Date.now()` on
   * Linux, where a file a command wrote at once would look older than it.
   * With no room for a file, every named one that differs counts as new, since
   * nothing here may stop a command.
   */
  async #fileClock(): Promise<number> {
    const probe = `${this.#at.note}.${randomUUID().slice(0, 8)}`;
    try {
      await writeFile(probe, "", { mode: 0o600 });
      return (await stat(probe)).ctimeMs;
    } catch {
      return 0;
    } finally {
      await rm(probe, { force: true });
    }
  }

  async #send(files: Map<string, Crossed>, paths: readonly string[]): Promise<void> {
    const left = [...paths];
    const sender = async () => {
      for (let path = left.pop(); path; path = left.pop()) {
        const here = await stampOf(path);
        const bytes = await readFile(path).catch(() => undefined);
        if (!here || !bytes) continue;
        files.set(path, { inside: await writeFileInside(this.#at.start, path, bytes), here });
      }
    };
    await Promise.all(Array.from({ length: SENT_AT_ONCE }, sender));
  }

  /** Every path in `text` that lies in the task's folders, whether or not a file is there. */
  #namedIn(text: string): string[] {
    // A path inside a quoted JSON text has its quotes escaped.
    const plain = text.replaceAll('\\"', '"').replaceAll("\\/", "/");
    const words = new Set<string>();
    for (const quote of [/"([^"\n]+)"/g, /'([^'\n]+)'/g])
      for (const [, word = ""] of plain.matchAll(quote)) words.add(word);
    for (const word of plain.split(/[\s"'`<>()=,;]+/)) words.add(word);
    // A folder's own name can hold a space, and an answer writes a path with no quotes.
    for (const root of this.#roots)
      for (let at = plain.indexOf(root); at >= 0; at = plain.indexOf(root, at + root.length)) {
        const rest = /^[^"'`<>\n]*/.exec(plain.slice(at + root.length))?.[0] ?? "";
        words.add(root + rest);
        words.add(root + (/^\S*/.exec(rest)?.[0] ?? ""));
      }
    const paths = new Set<string>();
    for (const word of words) {
      const name = word
        .replace(/^@/, "")
        .replace(/^file:\/\//, "")
        .replaceAll("\\ ", " ");
      if (!name || name.length > 1024) continue;
      for (const one of [name, name.replace(/[.,:;]+$/, "")]) {
        const path = isAbsolute(one) ? normalize(one) : join(this.#at.cwd, one);
        if (this.#roots.some((root) => isWithin(root, path))) paths.add(path);
      }
    }
    return [...paths];
  }

  /** Whether a file here at `path` would be the task's own: no link on the way leads elsewhere, and no git folder is in it. */
  async #mayCross(path: string, asLink = false): Promise<boolean> {
    const root = this.#roots.find((one) => isWithin(one, path));
    if (!root) return false;
    const parts = relative(root, path).split(sep);
    if (parts.some((part) => part.toLowerCase() === ".git")) return false;
    let at = root;
    for (const part of parts) {
      at = join(at, part);
      if ((await kindAt(at)) === "link") return asLink && at === path;
    }
    return true;
  }

  async #read(): Promise<Map<string, Crossed>> {
    const text = await readFile(this.#at.note, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    const note = text === undefined ? undefined : (JSON.parse(text) as Note);
    return new Map(note?.id === this.#at.id ? Object.entries(note.files) : []);
  }

  async #save(files: ReadonlyMap<string, Crossed>): Promise<void> {
    const note: Note = { id: this.#at.id, files: Object.fromEntries(files) };
    const making = `${this.#at.note}.${randomUUID().slice(0, 8)}`;
    await writeFile(making, JSON.stringify(note), { mode: 0o600 });
    await rename(making, this.#at.note);
  }
}

/** A command inside can answer a listing with any text, and a path with `..` in it starts with the root and leaves it. */
const isWithin = (root: string, path: string) =>
  path === resolve(path) && path.startsWith(resolve(root) + sep);

async function stampOf(path: string): Promise<string | undefined> {
  const found = await stat(path).catch(() => undefined);
  return found?.isFile() ? `${found.mtimeMs} ${found.size}` : undefined;
}
