/**
 * One version of an outside pull request as text for GitHub's review (docs/outside-intake.md,
 * "Reviewed on GitHub"): the whole diff against where it left main, each line numbered. It works on
 * git objects alone, as ../basics.ts does: a pull request's files are never checked out, imported or
 * run. What it cannot show whole as text it names in `blocked`, and no model then reads the change.
 */

import { Objects } from "../basics.ts";

/** The most one review's change may hold as text, about 115,000 tokens, so a reading never ends partway. */
export const MOST_TEXT = 400_000;
const MOST_FILES = 300;
/** Lines of main shown around each change, which a finding may name too. */
const AROUND = 10;

export type Range = readonly [from: number, to: number];
export type Lines = Readonly<Record<string, readonly Range[]>>;
/** Why a change goes to the crew with no model's reading. */
export type Blocked = { reason: "pictures" | "size" | "licensing" | "unreadable"; why: string };
export type ReadChange = {
  base: string;
  head: string;
  files: { path: string; status: string }[];
  commits: { sha: string; message: string }[];
  /** The diff with each line's number in the new version, or in the old one for a line taken out. */
  text: string;
  /** The lines a finding may name: the new version's inside the diff, and a deleted file's own. */
  lines: Lines;
  /** The lines that changed since `previous`, or null when that version is unknown or gone. */
  fresh: Lines | null;
  /** Its paths under `.github/`. */
  inGitHub: string[];
  /** Its lines added and taken out, tests and words left out: what a pass by GitHub is limited by. */
  code: number;
  /** How many commits of main it lacks. */
  behind: number;
  blocked: Blocked[];
};

const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|icns|heic|svg|tiff?|mp4|mov|webm|pdf)$/i;
const LICENSE = /(^|\/)(licen[sc]es?|notices?|copying|third[-_ ]?party[^/]*)([.-][^/]*)?$/i;
/** Tests, pages, release notes and the word catalogs; any path not named here counts as code, a runbook or a prompt's own file included, and so does the one page whose sections go into the readers' prompts (../shadow/agent.mjs). */
const NOT_CODE = /^(?!docs\/outside-intake\.md$)(tests|docs|release-notes|docs-site\/(words|reviews|fingerprints|src\/content\/i18n)|src\/shared\/i18n\/messages)\/|^(docs-site|primitives)\/.*\.md$|^(README[^/]*|CHANGELOG)\.md$|\.(test|spec)\.tsx?$|^android\/.*\/src\/(test|androidTest)\/|^ios\/.*Tests\//;
const IN_GITHUB = /^\.github(\/|$)/i;
/**
 * Characters that show as nothing, turn text around or break a line where git sees none, so a reader
 * and a compiler could see two different lines: Unicode's own classes, whose list grows with it, and
 * the annotation marks they leave out. A tab and the line end git splits on stay as they are.
 */
const INVISIBLE = /(?![\t\n])[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\ufff9-\ufffb]/gu;

/** Text with every invisible character written out, so nothing in it is hidden from the reader. */
export const shown = (text: string) => text.replace(INVISIBLE, (found) => `<U+${(found.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}>`);

/** Whether bytes are text a reader sees whole: UTF-8 with no zero byte. */
function isText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** One file's unified diff as numbered lines, with the ranges each side of it covers. */
export function numberedDiff(diff: string): { text: string; now: Range[]; was: Range[] } {
  const out: string[] = [];
  const now: Range[] = [];
  const was: Range[] = [];
  let [oldLine, newLine] = [0, 0];
  let inside = false;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    // Inside a hunk each line starts with a space, a plus, a minus or a backslash, so a changed line that reads as a header is never one.
    if (hunk) {
      inside = true;
      [oldLine, newLine] = [Number(hunk[1]), Number(hunk[3])];
      const [oldCount, newCount] = [Number(hunk[2] ?? 1), Number(hunk[4] ?? 1)];
      if (oldCount > 0) was.push([oldLine, oldLine + oldCount - 1]);
      if (newCount > 0) now.push([newLine, newLine + newCount - 1]);
      out.push("...");
    } else if (inside && line !== "") {
      const text = shown(line.slice(1));
      if (line[0] === "+") out.push(`+${newLine++}| ${text}`);
      else if (line[0] === "-") out.push(`-${oldLine++}| ${text}`);
      else if (line[0] === " ") {
        out.push(` ${newLine++}| ${text}`);
        oldLine++;
      } else out.push(`(${text.trim()})`);
    }
  }
  return { text: out.join("\n"), now, was };
}

/** Whether a line is inside the ranges `lines` holds for its file. */
export const holds = (lines: Lines, file: string, line: number) =>
  Object.hasOwn(lines, file) && (lines[file] as readonly Range[]).some(([from, to]) => line >= from && line <= to);

const diffOf = (objects: Objects, from: string, to: string, path: string, around: number) =>
  objects.read(
    "--literal-pathspecs", "-c", "core.quotepath=off", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--text", "--ignore-submodules=none",
    `-U${around}`, from, to, "--", path,
  );

/** The new version's lines each file changed from `previous`, with a few around them, or null when git lacks that version. */
async function changedSince(objects: Objects, previous: string, head: string, paths: readonly string[]): Promise<Lines | null> {
  try {
    if ((await objects.run(["cat-file", "-e", `${previous}^{commit}`])).code !== 0)
      await objects.read("fetch", "origin", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", previous);
    const touched = (await objects.changes(previous, head)).filter((file) => paths.includes(file.path));
    await objects.fetch(touched.map((file) => file.oid).filter((oid) => !/^0+$/.test(oid)));
    const fresh: Record<string, Range[]> = Object.create(null);
    for (const { path } of touched) fresh[path] = numberedDiff(await diffOf(objects, previous, head, path, 3)).now;
    return { ...fresh };
  } catch {
    return null;
  }
}

/** Reads version `head` against `main`; `previous` is the version last read whole. */
export async function readChange(objects: Objects, { main, head, previous = null }: { main: string; head: string; previous?: string | null }): Promise<ReadChange> {
  const base = (await objects.read("merge-base", main, head)).trim();
  const changed = await objects.changes(base, head);
  const files = changed.map(({ path, status }) => ({ path, status }));
  const paths = files.map((file) => file.path);
  const blocked: Blocked[] = [];
  const name = (reason: Blocked["reason"], why: string) => void blocked.push({ reason, why });
  const commits = (await objects.read("log", "--reverse", "--format=%H%x00%B%x00%x00", `${base}..${head}`))
    .split("\0\0")
    .map((each) => each.replace(/^\n/, "").split("\0"))
    .flatMap(([sha = "", message = ""]) => (sha.trim() ? [{ sha: sha.trim(), message: shown(message.trim()) }] : []));
  const found: ReadChange = {
    base,
    head,
    files,
    commits,
    text: "",
    lines: {},
    fresh: null,
    inGitHub: paths.filter((path) => IN_GITHUB.test(path)),
    code: 0,
    behind: Number(await objects.read("rev-list", "--count", `${base}..${main}`)),
    blocked,
  };
  if (files.length === 0) name("unreadable", "it changes nothing");
  if (files.length > MOST_FILES) name("size", `it changes ${files.length} files`);
  const pictures = paths.filter((path) => PICTURE.test(path));
  if (pictures.length > 0) name("pictures", `it changes ${pictures.length} pictures or documents`);
  if (paths.some((path) => LICENSE.test(path))) name("licensing", "it changes a license or a notice");
  if (changed.some(({ mode, status }) => status !== "D" && !mode.startsWith("100"))) name("unreadable", "it holds a link or a submodule");
  if (blocked.length > 0) return found;

  const old = new Map((await objects.files(base, paths)).map((file) => [file.path, file.oid]));
  const oids = changed.flatMap(({ path, oid, status }) => [...(status === "D" ? [] : [oid]), ...(old.has(path) ? [old.get(path) as string] : [])]);
  await objects.fetch(oids);
  const bytes = await objects.blobs(oids);
  if (oids.some((oid) => !bytes.has(oid))) name("size", "a file is too large to read");
  if ([...bytes.values()].some((each) => !isText(each))) name("unreadable", "a file is not text");
  if (blocked.length > 0) return found;

  const lines: Record<string, readonly Range[]> = Object.create(null);
  const parts: string[] = [];
  let size = 0;
  for (const { path, status, mode } of changed) {
    const { text, now, was } = numberedDiff(await diffOf(objects, base, head, path, AROUND));
    lines[path] = status === "D" ? was : now;
    const what = { A: "added", D: "deleted" }[status] ?? "changed";
    parts.push(`File ${JSON.stringify(shown(path))}, ${what}${mode === "100755" ? ", executable" : ""}\n${text}`);
    if (!NOT_CODE.test(path)) found.code += text.split("\n").filter((line) => /^[+-]\d+\|/.test(line)).length;
    size += (parts.at(-1) as string).length;
    if (size > MOST_TEXT) {
      name("size", `it holds more than ${MOST_TEXT.toLocaleString("en-US")} characters`);
      return found;
    }
  }
  found.text = parts.join("\n\n");
  found.lines = { ...lines };
  if (previous !== null) found.fresh = await changedSince(objects, previous, head, paths);
  return found;
}
