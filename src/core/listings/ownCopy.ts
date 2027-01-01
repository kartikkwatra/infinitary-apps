import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { reportSummary } from "@shared/feed";
import type { CopyState, ShareItem } from "@shared/listingShare";
import { cutText } from "@shared/textCut";
import { workingTree } from "../personal/liveWorkspace";
import { git } from "../workspace/git";
import type { CopyFiles } from "./copyStands";
import { blobBytes, blobOf } from "./shareTree";

/**
 * The person's own copy of a shared item, read through the personal
 * workspace's git (docs/listing-share.md, "Linked copies"): its files now or
 * at an earlier time, and the turns that changed them since. Every state is
 * one git tree, so what is on disk and what an old commit held compare alike.
 */

/** A report may run to pages and a commit message is anyone's text, so a line takes no more of either than this. */
export const CHANGE_WORDS_MAX = 240;

/** An item's folder below the workspace, as git names it. */
export type ItemPlace = { workspaceDir: string; path: string; kind: ShareItem["kind"] };

export type OwnChange = {
  commit: string;
  words: string;
  at: number;
  files: string[];
  /** The task that made it, as the panel's own stamp named it then. */
  taskId?: string;
};

/**
 * A panel's manifest without `origin`, which the app writes itself as each
 * task takes the panel (`stampOrigin`), laid out as that write lays it out.
 */
export function withoutStamp(text: string): string {
  try {
    const manifest: unknown = JSON.parse(text);
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return text;
    const { origin: _origin, ...own } = manifest as Record<string, unknown>;
    return `${JSON.stringify(own, null, 2)}\n`;
  } catch {
    return text;
  }
}

export const isStamped = (kind: ShareItem["kind"], path: string) =>
  kind === "panel" && path === "manifest.json";

/** One file of a kept tree, or undefined where the tree has none. */
export async function fileIn(
  { workspaceDir, kind }: ItemPlace,
  tree: string,
  path: string,
): Promise<string | undefined> {
  const text = await git(workspaceDir, ["cat-file", "blob", `${tree}:${path}`], {
    trim: false,
  }).catch(() => undefined);
  return text !== undefined && isStamped(kind, path) ? withoutStamp(text) : text;
}

/** One file's own bytes in a kept tree, a panel's manifest without the app's stamp. */
export async function bytesIn(
  place: ItemPlace,
  tree: string,
  path: string,
  scratchDir: string,
): Promise<Buffer | undefined> {
  if (isStamped(place.kind, path)) {
    const text = await fileIn(place, tree, path);
    return text === undefined ? undefined : Buffer.from(text);
  }
  const blob = await git(place.workspaceDir, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${tree}:${path}`,
  ]).catch(() => undefined);
  return blob ? blobBytes(place.workspaceDir, blob, scratchDir) : undefined;
}

async function filesOf(place: ItemPlace, tree: string): Promise<CopyFiles> {
  const said = await git(place.workspaceDir, ["ls-tree", "-r", "-z", tree], { trim: false });
  const files: Record<string, string> = {};
  for (const entry of said.split("\0")) {
    const [, blob, path] = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry) ?? [];
    // What a share leaves out too (`copyPlainTree`).
    if (!blob || !path || path.split("/").includes("node_modules")) continue;
    files[path] = isStamped(place.kind, path)
      ? blobOf(Buffer.from((await fileIn(place, tree, path)) ?? ""))
      : blob;
  }
  return files;
}

/** Keeps a tree no commit may hold, so git's cleanup never takes a saved state's files. */
async function hold(workspaceDir: string, tree: string): Promise<void> {
  await git(workspaceDir, ["update-ref", `refs/shared-copies/${tree}`, tree]);
}

/** The item as its files are now, or null when they cannot be read. */
export async function ownNow(place: ItemPlace, scratchIndex: string): Promise<CopyState | null> {
  const { workspaceDir, path } = place;
  const tree = await workingTree(workspaceDir, path, scratchIndex);
  if (tree === null) return null;
  // A workspace whose first commit could not happen has no history to compare with.
  const commit = await git(workspaceDir, ["rev-parse", "--verify", "HEAD"]).catch(() => null);
  if (commit === null) return null;
  return { commit, tree, files: await filesOf(place, tree) };
}

/** `ownNow`, with its files held for as long as the workspace lives. */
export async function ownSaved(place: ItemPlace, scratchIndex: string): Promise<CopyState | null> {
  const state = await ownNow(place, scratchIndex);
  if (state) await hold(place.workspaceDir, state.tree);
  return state;
}

/**
 * `now` with each of `files` as `was` has it, so what a version left behind
 * still counts as changed since. The one tree holds both, as every state is.
 */
export async function ownBehind(
  place: ItemPlace,
  was: CopyState,
  now: CopyState,
  files: readonly string[],
  scratchIndex: string,
): Promise<CopyState> {
  if (files.length === 0) return now;
  const { workspaceDir } = place;
  const entries = await Promise.all(
    files.map(async (path) => {
      const args = ["--literal-pathspecs", "ls-tree", "-z", was.tree, "--", path];
      const [, mode, blob] = /^(\d+) blob ([0-9a-f]+)\t/.exec(await git(workspaceDir, args)) ?? [];
      return { path, ...(mode && blob ? { mode, blob } : {}) };
    }),
  );
  const tree = await treeOf(workspaceDir, now.tree, entries, scratchIndex);
  const behind = Object.fromEntries(files.map((path) => [path, levelAt(was, path)]));
  return {
    commit: now.commit,
    tree,
    files: await filesOf(place, tree),
    behind,
    ...(was.brought ? { brought: was.brought } : {}),
  };
}

type TreeEntry = { path: string; mode?: string; blob?: string };

/** `base` with each entry in place of its own file, or without it where the entry names no blob; held. */
async function treeOf(
  workspaceDir: string,
  base: string,
  entries: readonly TreeEntry[],
  scratchIndex: string,
): Promise<string> {
  const env = { GIT_INDEX_FILE: scratchIndex };
  await mkdir(dirname(scratchIndex), { recursive: true });
  try {
    await git(workspaceDir, ["read-tree", base], { env });
    const lines = entries.map(({ path, mode, blob }) =>
      mode && blob ? `${mode} ${blob}\t${path}\0` : `0 ${"0".repeat(40)}\t${path}\0`,
    );
    await git(workspaceDir, ["update-index", "-z", "--index-info"], {
      env,
      input: lines.join(""),
    });
    const tree = await git(workspaceDir, ["write-tree"], { env });
    await hold(workspaceDir, tree);
    return tree;
  } finally {
    await rm(scratchIndex, { force: true });
  }
}

/** A file's own mode in a kept tree, or a plain file's where the tree has none. */
async function modeIn({ workspaceDir }: ItemPlace, tree: string, path: string): Promise<string> {
  const args = ["--literal-pathspecs", "ls-tree", "-z", tree, "--", path];
  return /^(\d+) blob /.exec(await git(workspaceDir, args))?.[1] ?? "100644";
}

/** `base` with each of `files` holding these bytes, or gone where there are none, as a held state's tree. */
export async function ownWith(
  place: ItemPlace,
  base: Pick<CopyState, "tree">,
  files: ReadonlyMap<string, Buffer | undefined>,
  /** A folder of the app's own for the bytes on their way in. */
  scratchDir: string,
): Promise<Pick<CopyState, "tree" | "files">> {
  const { workspaceDir } = place;
  await mkdir(scratchDir, { recursive: true });
  const entries: TreeEntry[] = [];
  for (const [path, bytes] of files) {
    if (!bytes) {
      entries.push({ path });
      continue;
    }
    const file = join(scratchDir, `blob-${randomUUID()}`);
    await writeFile(
      file,
      isStamped(place.kind, path) ? await stampedAs(place, base, bytes) : bytes,
    );
    try {
      // Named by its place, so a computer whose git rewrites line endings makes the blob `ownNow` will read.
      const at = `--path=${place.path}/${path}`;
      const blob = await git(workspaceDir, ["hash-object", "-w", at, "--", file]);
      entries.push({ path, blob, mode: await modeIn(place, base.tree, path) });
    } finally {
      await rm(file, { force: true });
    }
  }
  const index = join(scratchDir, `index-${randomUUID()}`);
  const tree = await treeOf(workspaceDir, base.tree, entries, index);
  return { tree, files: await filesOf(place, tree) };
}

/** A panel's manifest carrying the stamp `base` has, laid out as `stampOrigin` lays it out. */
async function stampedAs(
  { workspaceDir }: ItemPlace,
  { tree }: Pick<CopyState, "tree">,
  bytes: Buffer,
): Promise<Buffer> {
  try {
    const held = await git(workspaceDir, ["cat-file", "blob", `${tree}:manifest.json`]);
    const { origin } = JSON.parse(held) as { origin?: unknown };
    const manifest = JSON.parse(withoutStamp(bytes.toString("utf8"))) as Record<string, unknown>;
    if (origin === undefined) return bytes;
    return Buffer.from(`${JSON.stringify({ ...manifest, origin }, null, 2)}\n`);
  } catch {
    // No manifest there, or one that is no JSON, carries no stamp.
    return bytes;
  }
}

/** The commit one file of a saved state was last level at. */
export const levelAt = ({ commit, behind }: Pick<CopyState, "commit" | "behind">, path: string) =>
  behind && Object.hasOwn(behind, path) ? (behind[path] as string) : commit;

/** The item's files as one commit of the workspace holds them, or null where it has none. */
export async function ownIn(
  place: ItemPlace,
  commit: string,
): Promise<Pick<CopyState, "tree" | "files"> | null> {
  const tree = await git(place.workspaceDir, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${commit}:${place.path}`,
  ]).catch(() => null);
  return tree ? { tree, files: await filesOf(place, tree) } : null;
}

/** The item as the workspace's history held it at `at`, or null when it had none yet. */
export async function ownAt(place: ItemPlace, at: number): Promise<CopyState | null> {
  const { workspaceDir, path } = place;
  try {
    const before = `--before=${new Date(at).toISOString()}`;
    const commit = await git(workspaceDir, ["rev-list", "-1", before, "HEAD"]);
    if (!commit) return null;
    const tree = await git(workspaceDir, ["rev-parse", "--verify", `${commit}:${path}`]);
    await hold(workspaceDir, tree);
    return { commit, tree, files: await filesOf(place, tree) };
  } catch {
    return null;
  }
}

/**
 * The turns that changed any of `files` since `state` was saved, newest first, each in its own
 * report's words; a commit that only brought GitHub's changes in is none of them.
 */
export async function ownChanges(
  place: ItemPlace,
  since: CopyState,
  files: readonly string[],
): Promise<OwnChange[]> {
  const found = new Map<string, OwnChange>();
  for (const commit of new Set(files.map((path) => levelAt(since, path)))) {
    const level = files.filter((path) => levelAt(since, path) === commit);
    for (const change of await changesSince(place, commit, level)) {
      const known = found.get(change.commit);
      if (known) known.files.push(...change.files);
      else found.set(change.commit, change);
    }
  }
  for (const commit of since.brought ?? []) found.delete(commit);
  return [...found.values()].sort((a, b) => b.at - a.at);
}

async function changesSince(
  place: ItemPlace,
  since: string,
  files: readonly string[],
): Promise<OwnChange[]> {
  const { workspaceDir, path } = place;
  const said = await git(
    workspaceDir,
    [
      "log",
      "--format=%x01%H%x02%ct%x02%B%x02",
      "--name-only",
      "-z",
      `${since}..HEAD`,
      "--",
      `:(literal)${path}`,
    ],
    { trim: false },
  ).catch(() => "");
  const wanted = new Set(files);
  const changes: OwnChange[] = [];
  for (const entry of said.split("\x01").slice(1)) {
    const [commit = "", seconds = "", message = "", names = ""] = entry.split("\x02");
    const touched = names
      .split("\0")
      .map((name) => name.replace(/^\n+/, "").slice(path.length + 1))
      .filter((name) => wanted.has(name));
    if (touched.length === 0) continue;
    const taskId = place.kind === "panel" ? await stampAt(place, commit) : undefined;
    changes.push({
      commit,
      words: reportWords(message),
      at: Number(seconds) * 1000,
      files: touched,
      ...(taskId ? { taskId } : {}),
    });
  }
  return changes;
}

/** A turn's commit holds its report whole in the body when the subject was cut (`splitMessage`). */
export function reportWords(message: string): string {
  const [subject = "", ...rest] = message.trim().split("\n");
  const body = rest.join("\n").trim();
  const report = subject.endsWith("...") && body ? body : message.trim();
  return cutText(reportSummary(report) || report, CHANGE_WORDS_MAX);
}

async function stampAt(
  { workspaceDir, path }: ItemPlace,
  commit: string,
): Promise<string | undefined> {
  try {
    const text = await git(workspaceDir, ["cat-file", "blob", `${commit}:${path}/manifest.json`]);
    const taskId = (JSON.parse(text) as { origin?: { taskId?: unknown } } | null)?.origin?.taskId;
    return typeof taskId === "string" ? taskId : undefined;
  } catch {
    return undefined;
  }
}

/** Names a state in a few characters, so a press answers the very state its line showed. */
export function stateName(files: CopyFiles): string {
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 32);
}
