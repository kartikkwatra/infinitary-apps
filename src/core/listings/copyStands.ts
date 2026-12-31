import type { CopyStands } from "@shared/sharedCopies";

/**
 * Which of two linked copies changed (docs/listing-share.md, "Linked
 * copies"). Each copy is compared with its own state at the last share and
 * never with the other, since a share may leave a kept change out.
 */

/** A copy's files by path, each named by git's hash of it. */
export type CopyFiles = Readonly<Record<string, string>>;

/** Every path added, changed or gone between two states, in name order. */
export function changedFiles(was: CopyFiles, now: CopyFiles): string[] {
  const paths = new Set([...Object.keys(was), ...Object.keys(now)]);
  const held = (files: CopyFiles, path: string) =>
    Object.hasOwn(files, path) ? files[path] : undefined;
  return [...paths].filter((path) => held(was, path) !== held(now, path)).sort();
}

/** What changed on one side, or null while either of its states is unknown. */
export type SideChange = readonly string[] | null;

export function sideChange(was: CopyFiles | null, now: CopyFiles | null): SideChange {
  return was && now ? changedFiles(was, now) : null;
}

export function copyStands(yours: SideChange, theirs: SideChange): CopyStands {
  if (yours === null || theirs === null) return "unread";
  if (yours.length > 0) return theirs.length > 0 ? "both" : "yours";
  return theirs.length > 0 ? "theirs" : "in-step";
}
