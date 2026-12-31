import type { SettledHow } from "@shared/listingShare";
import type { CopyChange } from "@shared/sharedCopies";
import { cutText } from "@shared/textCut";
import { git } from "../workspace/git";
import { type CopyFiles, changedFiles } from "./copyStands";
import {
  type FileSide,
  isManifest,
  isText,
  manifestFacts,
  mergeFile,
  sameBytes,
  sameFact,
  withParts,
} from "./fileMerge";
import { CHANGE_WORDS_MAX } from "./ownCopy";
import type { SharedCommit, ShareGitHub } from "./shareGitHub";
import { blobBytes, filesAt } from "./shareTree";

/**
 * What GitHub gained since the last share, and whether a draft still holds it
 * (docs/listing-share.md, "A new version"), so a version never drops or takes
 * back anyone's work without its card naming the file.
 */

/** The shared copy when both were last level; its files are null while nobody asked GitHub for them. */
export type LastShared = { commit: string; files: CopyFiles | null };

export type GitHubChanges = {
  /** Every file there now. */
  all: string[];
  /** Every file added, changed or taken away there since. */
  paths: string[];
  was: (path: string) => Promise<FileSide | "unknown">;
  now: (path: string) => Promise<FileSide>;
};

/** Reads both states from `dir`, a repository that holds the branch's history up to `tip`. */
export async function githubSince(
  dir: string,
  scratchDir: string,
  { tip, folder }: { tip: string; folder?: string | undefined },
  last: LastShared,
): Promise<GitHubChanges> {
  const now = await filesAt(dir, tip, folder);
  // A branch rewritten since holds the last share's commit no more.
  const held = await filesAt(dir, last.commit, folder).catch(() => undefined);
  const was = held ? Object.fromEntries(held) : last.files;
  const bytes = (blob: string | undefined) =>
    blob === undefined ? Promise.resolve(undefined) : blobBytes(dir, blob, scratchDir);
  return {
    all: [...now.keys()].sort(),
    paths: was ? changedFiles(was, Object.fromEntries(now)) : [...now.keys()].sort(),
    was: async (path) => {
      if (held) return bytes(held.get(path));
      return was && !Object.hasOwn(was, path) ? undefined : "unknown";
    },
    now: (path) => bytes(now.get(path)),
  };
}

/** One file as one side had it, GitHub or the person's own, and as it is drafted. */
export type ChangedSides = {
  /** At the last share; `unknown` when GitHub no longer has that commit. */
  was: FileSide | "unknown";
  now: FileSide;
  draft: FileSide;
};

type Lost = Exclude<SettledHow, "behind">;

/** How a draft loses what one side changed in one file, or undefined when it holds all of it. */
export async function lossIn(
  scratchDir: string,
  path: string,
  { was, now, draft }: ChangedSides,
): Promise<Lost | undefined> {
  if (sameBytes(now, draft)) return undefined;
  if (was === "unknown") return draft ? "clash" : "undone";
  if (sameBytes(was, now)) return undefined;
  if (!draft || sameBytes(was, draft)) return "undone";
  if (!now) return "clash";
  if (isManifest(path)) {
    const [before, after, goes] = [was, now, draft].map(manifestFacts);
    if (before && after && goes) return lostFact(before, after, goes);
  }
  if (!was) return isText(now) && isText(draft) && holdsLines(draft, now) ? undefined : "clash";
  const merged = await mergeFile(scratchDir, path, { base: was, ours: draft, theirs: now });
  if (merged !== "clash") return sameBytes(merged.bytes, draft) ? undefined : "undone";
  if (![was, now, draft].every(isText)) return "clash";
  // One place clashes, and another may be gone all the same.
  const whole = await withParts(scratchDir, draft, { from: was, to: now });
  return sameBytes(whole, draft) ? "clash" : "undone";
}

function lostFact(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  goes: Record<string, unknown>,
): Lost | undefined {
  const lost = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !sameFact(before[key], after[key]) && !sameFact(goes[key], after[key]),
  );
  if (lost.length === 0) return undefined;
  return lost.some((key) => sameFact(goes[key], before[key])) ? "undone" : "clash";
}

/** Whether every line of `held` stands in `draft`, in its order. */
function holdsLines(draft: Buffer, held: Buffer): boolean {
  const lines = draft.toString("utf8").split("\n");
  let at = 0;
  for (const line of held.toString("utf8").split("\n")) {
    at = lines.indexOf(line, at) + 1;
    if (at === 0) return false;
  }
  return true;
}

/** The commits since `from` that touched one of `paths`, by git's own history in `dir`. */
export async function commitsOf(
  dir: string,
  { from, tip, folder }: { from: string; tip: string; folder: string | undefined },
  paths: readonly string[],
): Promise<Set<string>> {
  const files = paths.map((path) => (folder ? `${folder}/${path}` : path));
  // A branch rewritten since holds the last share's commit no more, and then no commit is known to be kept.
  const said = await git(dir, [
    "--literal-pathspecs",
    "rev-list",
    `${from}..${tip}`,
    "--",
    ...files,
  ]).catch(() => "");
  return new Set(said.split("\n").filter(Boolean));
}

/** The commits that changed the shared folder, newest first, by the first line of each one's message. */
export async function commitsTold(
  github: ShareGitHub,
  id: number,
  from: string,
  to: string,
  folder: string | undefined,
  /** Only these, for a version that drops what others brought. */
  only?: ReadonlySet<string>,
): Promise<CopyChange[]> {
  const gained = await github.commitsSince(id, from, to);
  const here = folder ? await github.commitsIn(id, to, folder) : undefined;
  const told = gained.filter(({ sha }) => (!here || here.has(sha)) && (!only || only.has(sha)));
  const own = told.filter(({ joins }) => !joins);
  const tell = ({ message, at, author, url }: SharedCommit): CopyChange => ({
    words: cutText(message.trim().split("\n")[0] ?? "", CHANGE_WORDS_MAX),
    at,
    ...(author ? { by: author } : {}),
    ...(url ? { url } : {}),
  });
  return (own.length > 0 ? own : told)
    .map(tell)
    .filter(({ words }) => words !== "")
    .reverse();
}
