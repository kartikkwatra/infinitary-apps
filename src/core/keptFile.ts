import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { attachmentsRoot } from "./attachments";
import { type MessageFile, overflowRoot } from "./overflow";
import { sha256OfFile } from "./tasks/handoverFiles";

/**
 * Where this home keeps its copy of a text or file a message carried, the one
 * place every reader asks (`docs/task-capture.md`, "Pictures stay with the task").
 *
 * A record names its copy by the whole path it was written at. A first mate
 * that moved carries its folders but not that path, which names a folder on
 * the computer it left, in that computer's own separators. So a record's path
 * says only which copy: the folder is always this home's own, and a path
 * recorded anywhere else is never opened.
 */

/** A copy's folder here and its names in it, or undefined for a record that can name none. */
function placeOf(file: MessageFile): { root: string; names: string[] } | undefined {
  if (file.kind === "reference") return undefined;
  const depth = file.kind === "text" ? 1 : 2;
  const names = file.path.split(/[\\/]/).slice(-depth);
  if (names.length < depth || names.some((name) => ["", ".", ".."].includes(name)))
    return undefined;
  return { root: file.kind === "text" ? overflowRoot() : attachmentsRoot(), names };
}

/** The path a kept copy has in this home, there or not; a file that stays on its computer keeps its own. */
export function keptFilePath(file: MessageFile): string {
  const place = placeOf(file);
  return place ? join(place.root, ...place.names) : file.path;
}

/**
 * The path of a kept copy that can be handed over: a regular file in this
 * home's own folder, reached through no link, holding the bytes its message
 * recorded. Undefined when there is none.
 */
export async function keptCopy(file: MessageFile): Promise<string | undefined> {
  const place = placeOf(file);
  if (!place) return undefined;
  const path = join(place.root, ...place.names);
  try {
    // Read before the digest, since a pipe in the copy's place would hold the read open.
    if (!(await lstat(path)).isFile()) return undefined;
    const there = join(await realpath(place.root), ...place.names);
    if ((await realpath(path)) !== there) return undefined;
    return (await sha256OfFile(path)) === file.sha256 ? path : undefined;
  } catch {
    return undefined;
  }
}

/** A message's text or file, with the path of its copy here when that can be read. */
export type FoundFile = { file: MessageFile; path?: string };

/**
 * Each text or file once by its digest, in the order first met. Work that
 * follows other work holds a record of its own and of what it follows, and one
 * may name a copy that is gone, so the newest record whose copy can be read
 * stands for them; with none, one that says which computer keeps the file.
 */
export async function findKeptFiles(files: readonly MessageFile[]): Promise<FoundFile[]> {
  const byDigest = new Map<string, MessageFile[]>();
  for (const file of files) {
    const records = byDigest.get(file.sha256);
    if (records) records.push(file);
    else byDigest.set(file.sha256, [file]);
  }
  return Promise.all(
    [...byDigest.values()].map(async (records) => {
      const newest = records.toReversed();
      for (const file of newest) {
        const path = await keptCopy(file);
        if (path) return { file, path };
      }
      const file = newest.find((record) => record.kind === "reference") ?? newest[0];
      return { file: file as MessageFile };
    }),
  );
}

/**
 * The refusal of work whose attached text has no copy that can be read: a
 * crewmate is never handed the preview in its place. One line, since a task
 * that could not start shows only the first (`startFailureReason`).
 */
export function keptTextsGone(files: readonly MessageFile[]): Error {
  const names = files.map((file) =>
    file.kind === "text" && file.pasted ? m.sentFilePasted() : file.name,
  );
  return new Error(m.attachTextGone({ files: formatList(names) }));
}
