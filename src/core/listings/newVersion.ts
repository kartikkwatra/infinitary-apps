import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { type BringFacts, SHARE_COMMAND, type ShareItem } from "@shared/listingShare";
import { newestListed } from "@shared/newestListed";
import { fencedAnswer } from "@shared/outsideData";
import type { CopyChange } from "@shared/sharedCopies";
import { nextVersions } from "@shared/versionNotes";
import { BRING_AGAIN, withBrought } from "./bringBasis";
import { type FileSides, mergeFile } from "./fileMerge";
import { commitsTold, githubSince } from "./githubChanges";
import { bytesIn } from "./ownCopy";
import { insideAny } from "./panelPreview";
import { type DraftHost, readRegistry } from "./shareDraft";
import type { LinkedShare, SharedCopies } from "./sharedCopies";
import { keptId } from "./sharedCopyStore";
import type { ShareGitHub } from "./shareGitHub";
import { fetchBranch, makeRepository } from "./shareTree";

/**
 * The files a new version starts from (docs/listing-share.md, "A new
 * version"): GitHub's copy as it is now, with only what changed in the
 * person's own since the last share. It writes to a new folder of the
 * crewmate's and sends GitHub nothing.
 */

export type StartHost = Pick<DraftHost, "registry" | "now"> & {
  github: ShareGitHub;
  copies?: Pick<SharedCopies, "drafting" | "leveled" | "ownSince">;
  /** The folders the person's own panels and runbooks run from. */
  live: () => Promise<string[]>;
  /** What this task keeps to bring into the item first, which the version then builds on. */
  bringing?: () => BringFacts | undefined;
};

type Clash = {
  path: string;
  /** Whether GitHub changed the file since the last share, or the shared copy always said it otherwise. */
  with: "GitHub's change" | "the shared copy";
  /** The three sides, whole, for the crewmate to read. */
  sides: string;
};

const FENCE_BYTES = 8;
/** Beside the version's own files, so nothing in either goes public by mistake. */
const CLASHES = "clashes";
const SAMPLES_FILE = "samples.json";

// i18n-exempt: the share command's answers are read by a crewmate, in English
const SAY = {
  folder: "Name a new folder of your own by its full path with --folder.",
  live: "That is inside the captain's own panel or runbook. Name a new folder of your own.",
  used: "That folder holds files already. Name one that is new or empty.",
  noItem: (named: string | undefined) =>
    named === undefined
      ? "Name the captain's own item with --item, by the id `list` shows."
      : `The captain has no item "${named}" of their own.`,
  first: `The captain has not shared this one, so there is no version to start from. Copy its folder and share it as a first one.`,
  gone: (repository: string) =>
    `${repository} is gone from GitHub or not readable, so no version can start from it. Say so on a card; never start another listing for it.`,
  path: (path: string) =>
    `GitHub's copy holds ${JSON.stringify(path)}, which cannot be written here. Say so on a card.`,
  ownUnknown:
    "How the captain's own copy stood at the last share is unknown, so nothing of theirs was added. Compare their folder with this one and take over what is new, leaving out what they keep to themselves.",
  next: (listing: string) =>
    `This folder is GitHub's copy as it is now, with what changed in the captain's own since the last share. Read what changed, set the version in its manifest, then draft this folder with --note and --changed. ${listing} keeps its public name, line and license unless the captain asks for others.`,
  clashes:
    "Both sides changed the same place in each file under clashes. The folder holds GitHub's copy of it; its sides folder holds before, github and own. What is new in the captain's own is what differs from before to own; own also holds what they keep to themselves, so never copy it whole. Write the file as it should be, and draft with --settles naming it.",
  never: "It was never listed, so its first version may still be the number its manifest has.",
};

export type Said = { data: Record<string, unknown> } | { invalid: string } | { refused: string };

/** Whether a path out of someone's repository stays inside the folder it is written to. */
export function staysInside(path: string): boolean {
  const parts = path.split("/");
  return (
    !path.includes("\\") &&
    !path.includes("\0") &&
    !/^[A-Za-z]:/.test(path) &&
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    !parts.some((part) => part.toLowerCase() === ".git")
  );
}

/** Refuses a copy on GitHub that names a file outside its own folder. */
export function strangePath(paths: readonly string[]): { refused: string } | undefined {
  const strange = paths.find((path) => !staysInside(path));
  return strange === undefined ? undefined : { refused: SAY.path(strange) };
}

export async function writeInto(root: string, path: string, bytes: Buffer): Promise<void> {
  const file = join(root, ...path.split("/"));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

/** Why `folder` may not take files of the crewmate's, or undefined where it may. */
export async function folderTaken(
  folder: string,
  host: Pick<StartHost, "live">,
): Promise<{ invalid: string } | { refused: string } | undefined> {
  if (!isAbsolute(folder)) return { invalid: SAY.folder };
  if (await insideAny(resolve(folder), await host.live())) return { refused: SAY.live };
  const held = await readdir(resolve(folder)).catch(() => [] as string[]);
  return held.length > 0 ? { refused: SAY.used } : undefined;
}

export type Shared = {
  from: NonNullable<Awaited<ReturnType<SharedCopies["drafting"]>>>;
  linked: LinkedShare;
  repository: NonNullable<Awaited<ReturnType<typeof repositoryOf>>>;
};

/** The captain's item a task starts from, with the copy it was shared as and that copy's repository. */
export async function sharedItem(
  taskId: string,
  draft: ShareItem | undefined,
  named: string | undefined,
  { copies, github }: Pick<StartHost, "copies" | "github">,
): Promise<{ invalid: string } | { refused: string } | Shared> {
  const from = await copies?.drafting(taskId, draft, named);
  if (!from) return { invalid: SAY.noItem(named) };
  const linked = await copies?.leveled(from.item);
  if (!linked) return { refused: SAY.first };
  const repository = await repositoryOf(github, linked);
  if (!repository) return { refused: SAY.gone(linked.repository) };
  return { from, linked, repository };
}

/** A shared copy's repository, by GitHub's number where the link has one; undefined once it is gone. */
const repositoryOf = (
  github: ShareGitHub,
  { repository, repositoryId }: Pick<LinkedShare, "repository" | "repositoryId">,
) => (repositoryId === null ? github.repository(repository) : github.repositoryById(repositoryId));

/** GitHub's commit messages as the crewmate reads them: another person's words, fenced as data. */
export const fencedChanges = (changes: readonly CopyChange[], at: number) =>
  fencedAnswer(changes.map(changeLine).join("\n"), {
    label: "github",
    value: randomBytes(FENCE_BYTES).toString("hex"),
    at,
  });

export async function startVersion(
  root: string,
  taskId: string,
  input: { folder: string; item?: string },
  host: StartHost,
): Promise<Said> {
  const taken = await folderTaken(input.folder, host);
  if (taken) return taken;
  const folder = resolve(input.folder);
  const { github } = host;
  const shared = await sharedItem(taskId, undefined, input.item, host);
  if (!("linked" in shared)) return shared;
  const { repository } = shared;
  const brought = withBrought(shared, host.bringing?.());
  if ("refused" in brought) return brought;
  const { linked, from } = brought;

  const dir = join(root, randomUUID());
  try {
    const bare = join(dir, "github.git");
    const scratch = join(dir, "scratch");
    const listed = await readRegistry(dir, host.registry, linked.listing);
    await makeRepository(bare);
    const tip = await fetchBranch(bare, repository.fullName, repository.defaultBranch);
    const theirs = await githubSince(bare, scratch, { tip, folder: linked.folder }, linked.shared);
    if (brought.bring && brought.bring.shared.commit !== tip) return { refused: BRING_AGAIN };
    const strange = strangePath(theirs.all);
    if (strange) return strange;

    const own = (await host.copies?.ownSince(from.place, linked.own, from.state)) ?? null;
    const ownFiles = new Set(own?.files);
    const files = join(folder, linked.listing);
    const clashes: Clash[] = [];
    for (const path of new Set([...theirs.all, ...ownFiles])) {
      const now = await theirs.now(path);
      let goes = now;
      if (ownFiles.has(path) && linked.own && from.state) {
        const sides: FileSides = {
          base: await bytesIn(from.place, linked.own.tree, path, scratch),
          ours: now,
          theirs: await bytesIn(from.place, from.state.tree, path, scratch),
        };
        const merged = await mergeFile(scratch, path, sides);
        if (merged === "clash") {
          const beside = join(folder, CLASHES, path);
          const { base: before, ours, theirs: mine } = sides;
          for (const [name, bytes] of Object.entries({ before, github: ours, own: mine }))
            if (bytes) await writeInto(beside, name, bytes);
          clashes.push({
            path,
            // i18n-exempt: served to the crewmate as the share command's answer
            with: theirs.paths.includes(path) ? "GitHub's change" : "the shared copy",
            sides: beside,
          });
        } else goes = merged.bytes;
      }
      if (goes) await writeInto(files, path, goes);
    }
    if (linked.samples !== undefined)
      await writeInto(folder, SAMPLES_FILE, Buffer.from(`${linked.samples}\n`));

    const told = theirs.paths.length
      ? await commitsTold(github, repository.id, linked.shared.commit, tip, linked.folder)
      : [];
    const was = listed.before && newestListed(listed.before).version;
    // i18n-exempt: served to the crewmate as the share command's answer
    return {
      data: {
        folder: files,
        listing: linked.listing,
        ...(was === null ? { note: SAY.never } : { was, next: nextVersions(was) }),
        ...(listed.before
          ? {
              keeps: {
                name: listed.before.name,
                description: listed.before.description,
                license: listed.before.license,
              },
            }
          : {}),
        changedInTheirs: own
          ? {
              files: own.files,
              changes: own.changes.map(({ words, task }) => ({
                words,
                ...(task ? { task: task.key } : {}),
              })),
            }
          : SAY.ownUnknown,
        ...(theirs.paths.length > 0
          ? {
              changedOnGitHub: {
                files: theirs.paths,
                ...(told.length > 0 ? { changes: fencedChanges(told, host.now()) } : {}),
              },
            }
          : {}),
        ...(linked.kept.length > 0
          ? {
              leftOut: linked.kept.map((change) => ({
                change: keptId(change),
                what: change.changes.map(({ words }) => words).join(" "),
                files: change.files,
              })),
            }
          : {}),
        ...(clashes.length > 0 ? { clashes, settle: SAY.clashes } : {}),
        ...(linked.samples === undefined ? {} : { samples: join(folder, SAMPLES_FILE) }),
        now: `${SAY.next(linked.listing)} ${SHARE_COMMAND} --help lists every flag.`,
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const changeLine = ({ words, by }: CopyChange) => (by ? `${words} (${by})` : words);
