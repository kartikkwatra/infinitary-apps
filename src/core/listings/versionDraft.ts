import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ShareItem, VersionFacts } from "@shared/listingShare";
import type { Listing } from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import {
  CHANGES_FILE,
  isNewer,
  nextVersions,
  VERSION_NOTE_MAX,
  withVersionNote,
} from "@shared/versionNotes";
import { type ListingRefusal, treeFiles } from "../plugins/listingCheck";
import { sameFile } from "./fileMerge";
import { commitsOf, commitsTold, githubSince, lossIn } from "./githubChanges";
import { bytesIn } from "./ownCopy";
import type { DraftHost, DraftInput, LastShare } from "./shareDraft";
import { blobOf } from "./shareTree";

/**
 * What a draft of an item already on GitHub is held to (docs/listing-share.md,
 * "A new version"): every change made there or in the person's own since the
 * last share is in it or named, its number is newer, and people who added it get a note.
 */

type Staged = {
  /** The app's repository holding the branch's history up to `parent`. */
  bare: string;
  parent: string;
  folder: string | undefined;
  /** The app's own copy of the files as they will be public. */
  files: string;
};

const TASK_KEY = /\b[A-Z][A-Z0-9]*-\d+\b/g;

// i18n-exempt: served to the crewmate as the share command's refusals
const SAY = {
  noNote: {
    why: "A new version needs a note for the people who added it.",
    fix: 'Add --note "<one or two sentences on what they will notice>".',
  },
  noChanged: {
    why: "The card has nothing to say changed.",
    fix: 'Add --changed "<one plain sentence>" for each thing that changed, from the task records and commit messages, once the files show it.',
  },
  long: {
    why: `The note is longer than ${VERSION_NOTE_MAX} characters.`,
    fix: "Say it in one or two sentences.",
  },
  heading: { why: "The note reads as a heading.", fix: "Start it with a word." },
  key: (key: string) => ({
    why: `The note names the task ${key}, which means nothing to the people who read it.`,
    fix: "Say what changed for them instead.",
  }),
  private: (words: string) => ({
    why: `The note tells of a change the captain keeps to themself: ${words}`,
    fix: "Leave it out of the note.",
  }),
  number: (version: string, was: string) => {
    const { fix, adds, breaks } = nextVersions(was);
    // i18n-exempt: served to the crewmate as the share command's refusal
    return {
      why: `${was} is already listed, and ${version} does not come after it.`,
      fix: `Set the version in its manifest: ${fix} for a fix, ${adds} for something new, ${breaks} when it reads more or drops something.`,
    };
  },
  undone: (path: string) =>
    `GitHub gained a change in ${path} since the last share, and this version drops or takes back some of it.`,
  clash: (path: string) =>
    `GitHub gained a change in ${path} since the last share, and this version has another in the same place.`,
  behind: (path: string) =>
    `The captain changed ${path} in their own since the last share, and this version drops or alters some of it.`,
  settle: (path: string) =>
    `Put the change back in your copy, or start again with the version command. When the version should differ, draft with --settles ${JSON.stringify(`${path}=<what each side did, and what this version does>`)}: the card shows those words, so the captain sees it before they share.`,
  nothing: (path: string) => ({
    why: `--settles names ${path}, but this version loses no change there.`,
    fix: "Leave that one out.",
  }),
};

/** The version the files' own manifest names, before the check reads it whole. */
export async function versionIn(
  files: string,
  kind: ShareItem["kind"],
): Promise<string | undefined> {
  const name = kind === "panel" ? "manifest.json" : "runbook.json";
  try {
    const { version } = JSON.parse(await readFile(join(files, name), "utf8")) as {
      version?: unknown;
    };
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Puts the note in the version's CHANGES.md, in the app's copy alone. */
export async function writeNote(
  files: string,
  kind: ShareItem["kind"],
  note: string,
  /** The file as GitHub has it, for a copy that left it out. */
  held?: string,
): Promise<void> {
  const version = await versionIn(files, kind);
  if (!version) return;
  const path = join(files, CHANGES_FILE);
  const text = await readFile(path, "utf8").catch(() => held);
  await writeFile(path, withVersionNote(text, version, note));
}

const plain = (words: string) =>
  words
    .toLowerCase()
    .replace(/[\s.]+/g, " ")
    .trim();

function noteRefusals(
  { note, changed }: DraftInput,
  { private: kept, own, bring }: LastShare,
  isTaskKey: DraftHost["isTaskKey"],
): ListingRefusal[] {
  const wrong: ListingRefusal[] = [];
  // What a bringing on the same card says of GitHub's changes is all there is where nothing of theirs waits.
  if (!changed?.length && !(bring && !own?.files.length)) wrong.push(SAY.noChanged);
  if (!note) return [SAY.noNote, ...wrong];
  if (note.length > VERSION_NOTE_MAX) wrong.push(SAY.long);
  if (note.startsWith("#")) wrong.push(SAY.heading);
  const key = note.match(TASK_KEY)?.find(isTaskKey);
  if (key) wrong.push(SAY.key(key));
  const told = kept.find((words) => plain(words) && plain(note).includes(plain(words)));
  if (told) wrong.push(SAY.private(told));
  return wrong;
}

/** Holds the staged files to GitHub's copy, writes the note into them and answers what the card says of both. */
export async function onGitHubs(
  staged: Staged,
  kind: ShareItem["kind"],
  input: DraftInput,
  last: LastShare,
  host: Pick<DraftHost, "isTaskKey" | "github">,
  repository: number,
  before: Listing | null,
): Promise<{ version: VersionFacts; behind: string[] } | { refusals: ListingRefusal[] }> {
  const { bare, parent, folder, files } = staged;
  const refusals: ListingRefusal[] = [];
  const was = before ? newestListed(before).version : undefined;
  if (was !== undefined) {
    const version = await versionIn(files, kind);
    if (version && !isNewer(version, was)) refusals.push(SAY.number(version, was));
  }
  if (was !== undefined || input.note) refusals.push(...noteRefusals(input, last, host.isTaskKey));

  const scratch = join(files, "..", "..", "scratch");
  const theirs = await githubSince(bare, scratch, { tip: parent, folder }, last);
  const drafted = new Map((await treeFiles(files)).map(({ path, bytes }) => [path, bytes]));
  const changelog = (await theirs.now(CHANGES_FILE))?.toString("utf8");
  if (!drafted.has(CHANGES_FILE) && changelog !== undefined && input.note)
    drafted.set(CHANGES_FILE, Buffer.from(changelog));

  const words = new Map((input.settles ?? []).map((one) => [one.path, one.words]));
  for (const { path, words: said } of last.bring?.settled ?? []) {
    const draft = drafted.get(path);
    // The bringing's words hold for the version only while the file is the one they were written of.
    const same = (draft && blobOf(draft)) === last.bring?.to.files[path];
    if (same && !words.has(path)) words.set(path, said);
  }
  const settled: NonNullable<VersionFacts["settled"]> = [];
  const keeps: string[] = [];
  const behind: string[] = [];
  const { own } = last;
  for (const path of new Set([...theirs.paths, ...(own?.files ?? [])])) {
    const draft = drafted.get(path);
    const gained = theirs.paths.includes(path);
    const lost = gained
      ? await lossIn(scratch, path, {
          was: await theirs.was(path),
          now: await theirs.now(path),
          draft,
        })
      : undefined;
    const changed = own?.files.includes(path) ?? false;
    const left =
      own && changed
        ? await lossIn(scratch, path, {
            was: await bytesIn(own.place, own.from, path, scratch),
            now: await bytesIn(own.place, own.to, path, scratch),
            draft,
          })
        : undefined;
    if (gained && !lost) keeps.push(path);
    // A change that went out in other words is shared, and called back it would clash at every later version.
    const drops = left === "undone" || (left && sameFile(path, draft, await theirs.now(path)));
    if (drops) behind.push(path);
    const how = lost ?? (drops && !gained ? "behind" : left && "clash");
    const said = words.get(path);
    // A place both changed may be settled with nothing lost, and the card tells of it all the same.
    if (said && (how || changed)) settled.push({ path, how: how ?? "clash", words: said });
    else if (how) refusals.push({ why: SAY[lost ?? "behind"](path), fix: SAY.settle(path) });
  }
  for (const { path } of input.settles ?? [])
    if (!settled.some((one) => one.path === path)) refusals.push(SAY.nothing(path));
  if (refusals.length > 0) return { refusals };
  if (input.note) await writeNote(files, kind, input.note, changelog);
  const from = last.commit;
  // A commit whose every file this version drops is told of under that file, never as kept.
  const held =
    settled.length > 0 ? await commitsOf(bare, { from, tip: parent, folder }, keeps) : undefined;
  const changes =
    keeps.length > 0 ? await commitsTold(host.github, repository, from, parent, folder, held) : [];
  return {
    version: {
      ...(was === undefined ? {} : { was }),
      ...(input.note ? { note: input.note } : {}),
      ...(input.changed?.length ? { changed: input.changed } : {}),
      ...(keeps.length > 0 ? { github: { files: keeps, changes } } : {}),
      ...(settled.length > 0 ? { settled } : {}),
    },
    behind,
  };
}
