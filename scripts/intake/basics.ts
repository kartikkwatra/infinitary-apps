/**
 * What an outside pull request still lacks before anyone needs to read its code
 * (docs/outside-intake.md, "Missing basics"): its size, a conflict with main, its release note, every
 * catalog language, commits GitHub can credit and edits by maintainers.
 *
 * It works on git objects alone. A pull request's files are read into memory as text, never checked
 * out, imported or run, and the parsers that judge them are this checkout's own, so it runs from a
 * checkout of main with nothing installed. It asks GitHub nothing and writes nothing but its answer;
 * the job that posts (./basics-post.mjs) reads that answer as data.
 *
 *   node scripts/intake/basics.ts --pulls <file> --out <file>
 *     `pulls` is what `basicsPulls` in ./basics-post.mjs saved of each open outside pull request.
 */

import { execFile, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SOURCE_LANGUAGE, segmentOf } from "../../docs-site/languages.ts";
import {
  DOCS_SITE_DIR,
  docsSiteProblems,
  GENERATED_DOCS_SITE_PAGES,
  type LedgerFile,
  PICTURES_DIR,
  parseNoteFile,
  pictureProblems,
  validateLedger,
} from "../../src/core/releaseNotes/catalog.ts";
import { creditable } from "../../src/shared/creditable.ts";
import { FINGERPRINTS, languageProblems, type SiteLanguages } from "../docs-site-languages.ts";
import { byAnyName, type CatalogFiles, compileCatalogs, joinCatalogFiles, layoutProblems } from "../generate-messages.ts";
import type { Findings, Missing, SavedPull } from "./basics-post.mjs";

/** The most lines a pull request may change ("Which pull requests reach the review"). */
export const MOST_LINES = 2_100;
const CATALOGS = "src/shared/i18n/messages/";
const CHANGES = "release-notes/changes/";
const SITE_WORDS = "docs-site/words/";
/** The most a file read as text may hold; main's own largest is a twentieth of it. */
const MOST_BYTES = 8 * 1024 * 1024;
/** The most one read of a pull request's files may hold together, so none ends the run for the others. Main's own files grow with no limit. */
const MOST_READ = 128 * 1024 * 1024;
const AT_ONCE = 8;

type Change = { path: string; mode: string; oid: string; status: string };
/** Text files of one tree by path; a change's files laid over main's. */
type Files = ReadonlyMap<string, string>;

/** Gives git its input. A git that ends before it reads it breaks the pipe, which unhandled would end the whole run; its exit code says how it went. */
function feed(stdin: Writable, input: string): void {
  stdin.on("error", () => undefined);
  stdin.end(input);
}

/** One repository's objects, read with no working copy. */
export class Objects {
  readonly folder: string;

  constructor(folder: string) {
    this.folder = folder;
  }

  /** What git printed and whether it exited with 0 or 1; any other end throws. */
  run(args: string[], input?: string): Promise<{ out: string; code: number }> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        args,
        { cwd: this.folder, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 },
        (error, out, stderr) => {
          const code = error ? error.code : 0;
          if (code === 0 || code === 1) resolve({ out, code });
          else reject(new Error(`git ${args[0]} failed: ${stderr.trim().slice(0, 300) || String(error)}`));
        },
      );
      if (child.stdin) feed(child.stdin, input ?? "");
    });
  }

  async read(...args: string[]): Promise<string> {
    const { out, code } = await this.run(args);
    if (code !== 0) throw new Error(`git ${args[0]} ended with ${code}`);
    return out;
  }

  /** What a tree changes from another, with no renames; a submodule or a symbolic link keeps its mode. */
  async changes(from: string, to: string): Promise<Change[]> {
    const fields = (await this.read("diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", from, to)).split("\0");
    const found: Change[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const [, mode = "", , oid = "", status = ""] = (fields[at] as string).split(" ");
      found.push({ path: fields[at + 1] as string, mode, oid, status });
    }
    return found;
  }

  /** Every regular file of a commit under the given folders, by path. */
  async files(commit: string, folders: readonly string[]): Promise<Change[]> {
    const out = await this.read("ls-tree", "-r", "-z", "--full-tree", commit, "--", ...folders);
    return out.split("\0").flatMap((line) => {
      const [, mode = "", oid = "", path = ""] = /^(\d+) blob ([0-9a-f]+)\t([\s\S]*)$/.exec(line) ?? [];
      return path ? [{ path, mode, oid, status: "A" }] : [];
    });
  }

  /** The bytes of each object; one past MOST_BYTES is left out, by its size and before it is read. More than `most` together throws. */
  async blobs(oids: readonly string[], most = MOST_READ): Promise<Map<string, Buffer>> {
    if (oids.length === 0) return new Map();
    const { out } = await this.run(["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], `${[...new Set(oids)].join("\n")}\n`);
    const wanted: string[] = [];
    let total = 0;
    for (const line of out.trimEnd().split("\n")) {
      const [oid = "", type, size] = line.split(" ");
      if (type !== "blob") throw new Error(`git cannot read ${oid}`);
      if (Number(size) > MOST_BYTES) continue;
      wanted.push(oid);
      total += Number(size);
    }
    if (total > most) throw new Error(`its files hold ${total} bytes, more than this reads`);
    if (wanted.length === 0) return new Map();
    return new Promise((resolve, reject) => {
      const child = spawn("git", ["cat-file", "--batch"], { cwd: this.folder, stdio: ["pipe", "pipe", "ignore"] });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) return reject(new Error(`git cat-file ended with ${code}`));
        const all = Buffer.concat(chunks);
        const found = new Map<string, Buffer>();
        let at = 0;
        while (at < all.length) {
          const end = all.indexOf(10, at);
          const [oid = "", , size] = all.toString("utf8", at, end).split(" ");
          const from = end + 1;
          const to = from + Number(size);
          found.set(oid, all.subarray(from, to));
          at = to + 1;
        }
        resolve(found);
      });
      feed(child.stdin, `${wanted.join("\n")}\n`);
    });
  }

  /** Fetches objects a clone without file contents lacks, in one request instead of one each. */
  async fetch(oids: readonly string[]): Promise<void> {
    const { out: partial } = await this.run(["config", "--get", "remote.origin.promisor"]);
    if (partial.trim() !== "true" || oids.length === 0) return;
    const { out } = await this.run(["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"]);
    const held = new Set(out.split("\n"));
    const lacking = [...new Set(oids)].filter((oid) => !held.has(oid));
    if (lacking.length === 0) return;
    await this.run(
      ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "origin", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin"],
      `${lacking.join("\n")}\n`,
    );
  }

  /** Regular files as text, by path; a link, a submodule or an oversized file is absent. */
  async texts(files: readonly Change[], most = MOST_READ): Promise<Map<string, string>> {
    const regular = files.filter((file) => file.mode.startsWith("100"));
    const bytes = await this.blobs(regular.map((file) => file.oid), most);
    return new Map(
      regular.flatMap((file) => {
        const held = bytes.get(file.oid);
        return held ? [[file.path, held.toString("utf8")] as const] : [];
      }),
    );
  }
}

/** Whether a check of main reads this path as text. */
const readsText = (path: string) =>
  (path.startsWith(CATALOGS) && path.endsWith(".json")) ||
  (path.startsWith(`${DOCS_SITE_DIR}/`) && /\.mdx?$/.test(path)) ||
  (path.startsWith(SITE_WORDS) && path.endsWith(".json")) ||
  (path.startsWith(`${FINGERPRINTS}/`) && path.endsWith(".generated.json"));
const inSite = (path: string) => path.startsWith("docs-site/");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsed(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const CATALOG_FILE = /^src\/shared\/i18n\/messages\/([^/]+)\/([^/]+)\.json$/;

/** The languages these files hold a catalog of. */
const languagesOf = (paths: Iterable<string>) => [...new Set([...paths].flatMap((path) => CATALOG_FILE.exec(path)?.[1] ?? []))];

/** Whether a file is one of these languages' alone: its catalog, its pages or its words. A page's fingerprints hold every language's. */
function inLanguages(tags: readonly string[]): (path: string) => boolean {
  const starts = tags.flatMap((tag) => [`${CATALOGS}${tag}/`, `${DOCS_SITE_DIR}/${segmentOf(tag)}/`, `${SITE_WORDS}${tag}.json`]);
  return (path) => starts.some((start) => path.startsWith(start));
}

function withoutLanguages(files: Files, tags: readonly string[]): Files {
  const theirs = inLanguages(tags);
  return new Map([...files].filter(([path]) => !theirs(path)));
}

/** The catalogs' area files among `files`, by language, as main's compiler reads them. */
function catalogFiles(files: Files): CatalogFiles {
  const found: CatalogFiles = byAnyName();
  for (const [path, text] of files) {
    const [, tag, area] = CATALOG_FILE.exec(path) ?? [];
    if (!tag || !area) continue;
    found[tag] ??= byAnyName();
    found[tag][area] = text;
  }
  return found;
}

/**
 * The compiler's problems over the messages in `ids` alone, since it reads a whole catalog in seconds.
 * One with any file but a catalog is about main's own copy of it, such as the table a new language adds
 * its row to in the same pull request, so it says nothing of the change.
 */
function compiledProblems(catalogs: Record<string, Record<string, unknown>>, ids: ReadonlySet<string>): string[] {
  const sources = Object.entries(catalogs).map(([tag, messages]) => [
    tag,
    JSON.stringify(Object.fromEntries(Object.entries(messages).filter(([id]) => ids.has(id)))),
  ]);
  return compileCatalogs(Object.fromEntries(sources)).problems.filter((problem) => problem.startsWith(CATALOGS));
}

/** What `now` says that `before` did not, so a fault main already has is nobody's to fix here. */
const added = (now: readonly string[], before: readonly string[]) => {
  const known = new Set(before);
  return [...new Set(now)].filter((problem) => !known.has(problem));
};

function catalogProblems(main: Files, merged: Files, touched: readonly string[], conflicted: ReadonlySet<string>): string[] {
  const paths = touched.filter((path) => path.startsWith(CATALOGS));
  if (paths.length === 0) return [];
  const files = { before: catalogFiles(main), now: catalogFiles(merged) };
  const before = joinCatalogFiles(files.before);
  const now = joinCatalogFiles(files.now);
  const ids = new Set<string>();
  for (const tag of new Set([...Object.keys(before.catalogs), ...Object.keys(now.catalogs)])) {
    const [was, is] = [before.catalogs[tag] ?? {}, now.catalogs[tag] ?? {}];
    for (const id of new Set([...Object.keys(was), ...Object.keys(is)]))
      if (JSON.stringify(was[id]) !== JSON.stringify(is[id])) ids.add(id);
  }
  // A file this script merged by message has no layout of its author's to judge.
  const laidOut = paths.filter((path) => !conflicted.has(path));
  return added(
    [
      ...compiledProblems(now.catalogs, ids),
      ...layoutProblems(files.now).filter((problem) => laidOut.some((path) => problem.startsWith(`${path}:`))),
    ],
    compiledProblems(before.catalogs, ids),
  );
}

/** The docs site as main's languages check takes it, built from text alone. */
function siteOf(files: Files): SiteLanguages {
  const tags = Object.keys(catalogFiles(files)).filter((tag) => tag !== SOURCE_LANGUAGE);
  const catalog = [SOURCE_LANGUAGE, ...tags.toSorted()];
  const segments = new Map(tags.map((tag) => [segmentOf(tag), tag]));
  const english = new Map<string, string>();
  const languages = new Map<string, { segment: string; pages: Map<string, string> }>();
  const words = new Map<string, Record<string, unknown>>();
  const recorded = new Map<string, Record<string, string>>();
  const object = (path: string, text: string) => {
    const value = parsed(text);
    if (!isObject(value)) throw new Error(`${path}: not an object of JSON`);
    return value;
  };
  for (const [path, text] of files) {
    if (path.startsWith(`${DOCS_SITE_DIR}/`)) {
      const page = path.slice(DOCS_SITE_DIR.length + 1);
      const [segment = "", ...rest] = page.split("/");
      const tag = segments.get(segment);
      if (tag === undefined) english.set(page, text);
      else {
        const language = languages.get(tag) ?? { segment, pages: new Map() };
        languages.set(tag, language);
        language.pages.set(rest.join("/"), text);
      }
    } else if (path.startsWith(SITE_WORDS)) words.set(path.slice(SITE_WORDS.length, -".json".length), object(path, text));
    else if (path.startsWith(`${FINGERPRINTS}/`)) {
      const name = path.slice(FINGERPRINTS.length + 1, -".generated.json".length);
      for (const [segment, parts] of Object.entries(object(path, text)))
        recorded.set(`${segment}/${name}`, parts as Record<string, string>);
    }
  }
  return { catalog, english, languages, words, recorded };
}

function siteProblems(files: Files): string[] {
  try {
    return languageProblems(siteOf(files));
  } catch (error) {
    return [(error as Error).message];
  }
}

/** A docs site page's name in every language, so a page in conflict is left to the merge whole. */
function pageOf(path: string, tags: readonly string[]): string {
  const under = path.startsWith(`${FINGERPRINTS}/`)
    ? path.slice(FINGERPRINTS.length + 1).replace(/\.generated\.json$/, "")
    : path.slice(DOCS_SITE_DIR.length + 1);
  const [segment = "", ...rest] = under.split("/");
  return tags.some((tag) => segmentOf(tag) === segment) ? rest.join("/") : under;
}

/** Everything of main the checks compare a pull request with, read once a run. */
export type Main = {
  sha: string;
  files: Map<string, string>;
  ledger: LedgerFile[];
  siteProblems: string[];
  ledgerProblems: string[];
};

export async function readMain(objects: Objects, sha: string): Promise<Main> {
  const files = await objects.texts(await objects.files(sha, [CATALOGS, "docs-site", "release-notes/changes", "release-notes/history"]), Infinity);
  const ledger = [...files].flatMap(([path, text]) => {
    if (!/^release-notes\/(changes|history)\/[^/]+\.json$/.test(path)) return [];
    return [{ path, file: parseNoteFile(parsed(text), path).file, selfCovering: path.startsWith(CHANGES) }];
  });
  return { sha, files, ledger, siteProblems: siteProblems(files), ledgerProblems: validateLedger({ files: ledger, manifests: [] }) };
}

/**
 * A generated file or a translation, which the size of a change does not count ("Which pull requests
 * reach the review").
 */
export function isUncounted(path: string, segments: readonly string[]): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    name.includes(".generated.") ||
    ["pnpm-lock.yaml", "CHANGELOG.md"].includes(name) ||
    path === "docs/contract.json" ||
    name.endsWith(".snap") ||
    /(^|\/)__snapshots__\//.test(path) ||
    path.startsWith(CATALOGS) ||
    segments.some((segment) => path.startsWith(`${DOCS_SITE_DIR}/${segment}/`)) ||
    (path.startsWith("ios/") && /^(Localizable|InfoPlist|AppShortcuts)\.strings(dict)?$/.test(name)) ||
    /^android\/.*\/res\/values[^/]*\/strings\.xml$/.test(path)
  );
}

/** The lines a change adds and takes out, as GitHub counts them, without what `isUncounted` names. */
async function countedLines(objects: Objects, base: string, head: string, segments: readonly string[]): Promise<number> {
  const fields = (await objects.read("diff", "--numstat", "-M", "-z", base, head)).split("\0");
  let lines = 0;
  for (let at = 0; at < fields.length; at++) {
    const [, plus, minus, path] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[at] as string) ?? [];
    if (plus === undefined) continue;
    // A renamed file's old and new names follow in fields of their own.
    const name = path === "" ? (fields[(at += 2)] as string) : (path as string);
    if (plus !== "-" && !isUncounted(name, segments)) lines += Number(plus) + Number(minus);
  }
  return lines;
}

/** The release note a change adds, as main's own check of a change reads it (scripts/release-notes.ts, `change`). */
async function releaseNote(objects: Objects, main: Main, head: string, own: readonly Change[], merged: Files, edited: ReadonlySet<string>): Promise<{ problems: string[] } | null> {
  const files = own.filter((file) => file.status === "A" && /^release-notes\/changes\/[^/]+\.json$/.test(file.path));
  const texts = await objects.texts(files);
  const problems: string[] = [];
  const declared: LedgerFile[] = [];
  for (const [path, text] of texts) {
    const value = parsed(text);
    if (value === undefined) {
      problems.push(`${path}: not valid JSON`);
      continue;
    }
    const note = parseNoteFile(value, path);
    problems.push(...note.problems);
    if (note.file.entries.length + note.file.exclusions.length > 0) declared.push({ path, file: note.file, selfCovering: true });
  }
  if (problems.length > 0) return { problems };
  if (declared.length === 0) return { problems: [] };
  const names = new Set(declared.map((file) => file.path));
  const ledger = [...main.ledger.filter((file) => !names.has(file.path)), ...declared];
  problems.push(...added(validateLedger({ files: ledger, manifests: [] }), main.ledgerProblems));
  const pages = new Map(
    [...merged.keys()].flatMap((path) => {
      const [, name] = /^([^/]+)\.mdx?$/.exec(path.startsWith(`${DOCS_SITE_DIR}/`) ? path.slice(DOCS_SITE_DIR.length + 1) : "") ?? [];
      return name && !GENERATED_DOCS_SITE_PAGES.includes(name) ? [[name, path] as const] : [];
    }),
  );
  problems.push(...declared.flatMap((file) => docsSiteProblems(file, pages, edited)));
  const named = declared.flatMap(({ file }) => file.entries.flatMap(({ picture }) => (picture ? [picture.dark, picture.light] : [])));
  const pictures = named.length === 0 ? [] : (await objects.files(head, [PICTURES_DIR])).filter((file) => named.some((name) => file.path === `${PICTURES_DIR}/${name}`));
  const held = await objects.blobs(pictures.map((file) => file.oid));
  const bytes = new Map(pictures.map((file) => [file.path.slice(PICTURES_DIR.length + 1), held.get(file.oid)]));
  problems.push(...pictureProblems(declared, (file) => bytes.get(file) ?? null));
  return problems.length > 0 ? { problems } : null;
}

type Json = Record<string, unknown>;

/** Main's object with each key a change set or removed as the change has it, compared `levels` deep. */
function mergedObject(was: Json, main: Json, own: Json, levels: number): Json {
  const out = new Map(Object.entries(main));
  for (const key of new Set([...Object.keys(was), ...Object.keys(own)])) {
    if (JSON.stringify(was[key]) === JSON.stringify(own[key])) continue;
    const [before, now, theirs] = [was[key], out.get(key), own[key]];
    if (!Object.hasOwn(own, key)) out.delete(key);
    else if (levels > 1 && isObject(now) && isObject(theirs)) out.set(key, mergedObject(isObject(before) ? before : {}, now, theirs, levels - 1));
    else out.set(key, theirs);
  }
  return Object.fromEntries(out);
}

/** A file of JSON both sides changed, merged by its keys: a catalog by message, a page's fingerprints by language and part. */
function mergedJson(base: string | undefined, ours: string | undefined, theirs: string | undefined, levels = 1): string | undefined {
  const [was, main, own] = [parsed(base) ?? {}, parsed(ours) ?? {}, parsed(theirs)];
  if (!isObject(was) || !isObject(main) || !isObject(own)) return theirs;
  return JSON.stringify(mergedObject(was, main, own, levels));
}

/** What a version that adds a language holds of it and of English, as its author wrote both. */
async function authoredFiles(objects: Objects, head: string, others: readonly string[]): Promise<Map<string, string>> {
  const theirs = inLanguages(others);
  const files = (await objects.files(head, [CATALOGS, "docs-site"])).filter(({ path }) => readsText(path) && !theirs(path));
  await objects.fetch(files.map((file) => file.oid));
  return objects.texts(files);
}

/** What one version lacks; an empty answer means nothing. */
export async function missingFrom(objects: Objects, main: Main, pull: SavedPull): Promise<Missing> {
  const { head } = pull;
  const base = (await objects.read("merge-base", main.sha, head)).trim();
  const merge = await objects.run(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", main.sha, head]);
  const [tree = "", ...names] = merge.out.split("\0").filter(Boolean);
  const conflicted = new Set(merge.code === 1 ? names : []);
  const own = await objects.changes(base, head);
  const missing: Missing = {};
  // What the merge changes of main, with each file in conflict settled apart: its merged text holds git's markers.
  const changed = (await objects.changes(main.sha, tree)).filter((file) => readsText(file.path));
  const clean = changed.filter((file) => !conflicted.has(file.path));
  const clashing = own.filter((file) => conflicted.has(file.path) && file.path.startsWith(CATALOGS) && readsText(file.path));
  const touched = [...clean, ...clashing].map((file) => file.path);
  const known = languagesOf(main.files.keys());
  const others = known.filter((tag) => tag !== SOURCE_LANGUAGE);
  const fresh = languagesOf(own.filter((file) => file.status !== "D" && file.mode.startsWith("100")).map((file) => file.path)).filter((tag) => !known.includes(tag));
  const tags = [...known, ...fresh];
  const segments = tags.filter((tag) => tag !== SOURCE_LANGUAGE).map(segmentOf);
  // The files a person wrote come first, since a generator makes the others again.
  if (merge.code === 1)
    missing.conflict = {
      files: [...conflicted].toSorted((a, b) => Number(isUncounted(a, segments)) - Number(isUncounted(b, segments)) || (a < b ? -1 : 1)),
    };
  const clashingPages = new Set([...conflicted].filter(inSite).map((path) => pageOf(path, tags)));
  const merged = new Map(main.files);
  const texts = await objects.texts(clean);
  for (const { path, status } of clean) {
    if (inSite(path) && clashingPages.has(pageOf(path, tags))) continue;
    const text = texts.get(path);
    if (status === "D" || text === undefined) merged.delete(path);
    else merged.set(path, text);
  }
  if (clashing.length > 0) {
    const before = await objects.texts(await objects.files(base, clashing.map((file) => file.path)), Infinity);
    const theirs = await objects.texts(clashing);
    for (const { path } of clashing) {
      const text = mergedJson(before.get(path), main.files.get(path), theirs.get(path));
      if (text === undefined) merged.delete(path);
      else merged.set(path, text);
    }
  }

  if (pull.lines > MOST_LINES && !pull.sizeSettled) {
    const lines = await countedLines(objects, base, head, segments);
    if (lines > MOST_LINES) missing.size = { lines };
  }
  const edited = new Set(own.filter((file) => file.status !== "D").map((file) => file.path));
  const note = await releaseNote(objects, main, head, own, merged, edited);
  if (note) missing.releaseNote = note;
  const problemsOf = (before: Files, now: Files) => [
    ...catalogProblems(before, now, touched, conflicted),
    ...(touched.some((path) => inSite(path) || path.startsWith(CATALOGS)) ? added(siteProblems(now), main.siteProblems) : []),
  ];
  const languages: string[] = [];
  if (fresh.length > 0) {
    const authored = await authoredFiles(objects, head, others);
    // Git pairs lines, so a new language's block in a page's fingerprints can take the lines main changed
    // in the language beside it, which would then read as behind.
    const held = (await objects.files(base, [`${FINGERPRINTS}/`])).filter(({ path }) => clean.some((file) => file.path === path) && merged.has(path));
    await objects.fetch(held.map((file) => file.oid));
    for (const [path, before] of await objects.texts(held, Infinity)) {
      const text = mergedJson(before, main.files.get(path), authored.get(path), 2);
      if (text !== undefined) merged.set(path, text);
    }
    // The maintainers write a new language for what main changed since its author's version ("Carrying it to
    // the merge"), so its author is asked only for what that version has wrong already.
    const english = withoutLanguages(main.files, others);
    const theirs = new Set(problemsOf(english, authored));
    languages.push(...problemsOf(english, withoutLanguages(merged, others)).filter((problem) => theirs.has(problem)));
  }
  languages.push(...problemsOf(main.files, withoutLanguages(merged, fresh)));
  if (languages.length > 0) missing.languages = { problems: languages };

  const uncredited = new Set(pull.unlinked);
  for (const line of (await objects.read("log", "--format=%H %ae", `${base}..${head}`)).split("\n").filter(Boolean)) {
    const space = line.indexOf(" ");
    if (!creditable(line.slice(space + 1))) uncredited.add(line.slice(0, space));
  }
  if (uncredited.size > 0 && !pull.commitsSettled) missing.commits = { shas: [...uncredited] };
  if (!pull.maintainerEdits) missing.maintainerEdits = { organization: pull.forkOwner === "Organization" };
  return missing;
}

/** Runs `work` over every item, a few at a time. */
export async function eachOf<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

/** Checks each saved pull request; one git cannot read never keeps the others from an answer. */
export async function findBasics(objects: Objects, main: Main, pulls: readonly SavedPull[], readAt: string): Promise<Findings> {
  const found: Findings = { readAt, main: main.sha, pulls: [], ready: [], failed: [] };
  const wanted: string[] = [];
  await eachOf(pulls, async (pull) => {
    try {
      const base = (await objects.read("merge-base", main.sha, pull.head)).trim();
      for (const file of await objects.changes(base, pull.head))
        if (file.mode.startsWith("100") && (readsText(file.path) || file.path.startsWith("release-notes/"))) wanted.push(file.oid);
    } catch {
      // `missingFrom` meets the same fault below and names the pull request.
    }
  });
  await objects.fetch(wanted);
  await eachOf(pulls, async (pull) => {
    try {
      const missing = await missingFrom(objects, main, pull);
      found.pulls.push({ number: pull.number, head: pull.head, askable: pull.askable, missing });
      if (pull.reviewable && Object.keys(missing).length === 0) found.ready.push({ number: pull.number, head: pull.head });
    } catch (error) {
      console.log(`#${pull.number}: ${(error as Error).message}`);
      found.failed.push(pull.number);
    }
  });
  found.pulls.sort((a, b) => a.number - b.number);
  found.ready.sort((a, b) => a.number - b.number);
  return found;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { pulls: { type: "string" }, out: { type: "string" } } });
  if (!values.pulls || !values.out) throw new Error("usage: node scripts/intake/basics.ts --pulls <file> --out <file>");
  const { readAt, pulls } = JSON.parse(readFileSync(values.pulls, "utf8")) as { readAt: string; pulls: SavedPull[] };
  const objects = new Objects(process.cwd());
  // Only this checkout's own commit judges, so the parsers and the text they compare with are one version.
  const at = (await objects.read("rev-parse", "HEAD")).trim();
  const fetched = (heads: string[]) => objects.read("fetch", "origin", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", ...heads);
  const heads = pulls.map((pull) => pull.head);
  if (heads.length > 0)
    // GitHub refuses the whole request over one version it no longer has.
    await fetched(heads).catch(() => eachOf(heads, (head) => fetched([head]).then(() => undefined, () => undefined)));
  const found = await findBasics(objects, await readMain(objects, at), pulls, readAt);
  writeFileSync(values.out, JSON.stringify(found));
  console.log(`Read ${found.pulls.length} pull requests; ${found.ready.length} ready for review; ${found.failed.length} not read.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
