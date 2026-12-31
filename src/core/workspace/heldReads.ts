import { hostPlatform } from "../platform";
import { folderRead } from "./folderReads";

/**
 * Folder reads a session asks for, which macOS may first ask a person to
 * allow (docs/macos-privacy.md, "A folder the first mate asks about").
 *
 * macOS's privacy question holds the open() of a protected folder -
 * Documents, Desktop, Downloads, a removable or network volume - until
 * someone answers on that Mac's own screen, which a Mac used without one may
 * never get. Read synchronously, that held the app's main thread and with it
 * every paired device's connection. So these reads run off the main thread,
 * in the process ./folderReads.ts names, and their callers wait a limited time.
 *
 * A path has one read at a time: a held read keeps one of its process's four
 * pool threads until macOS has its answer, and a later ask joins it instead of
 * holding another.
 */

/** How long a caller waits for a folder read before it says the read is held. */
export const FOLDER_READ_LIMIT_MS = 4_000;

export const HELD = Symbol("held");

const inFlight = new Map<string, Promise<unknown>>();

/** The read of `key` already running, or `read` started now. */
export function sharedRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const started = read().finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

/** A limit several reads share: each read still running when it passes answers HELD. */
export class ReadLimit {
  readonly passed: Promise<typeof HELD>;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(ms: number = FOLDER_READ_LIMIT_MS) {
    this.passed = new Promise((settle) => {
      this.timer = setTimeout(() => settle(HELD), ms);
    });
  }

  within<T>(read: Promise<T>): Promise<T | typeof HELD> {
    return Promise.race([read, this.passed]);
  }

  /** Call once every read is in, so the timer holds up neither a test nor the app's quit. */
  clear(): void {
    clearTimeout(this.timer);
  }
}

/** A folder's child folders: no hidden one, no symlink; none when it cannot be listed. */
export function childFolders(dir: string): Promise<string[]> {
  return sharedRead(`list:${dir}`, () => folderRead("child-folders", dir));
}

/** What is at a path, following symlinks as `stat` does; none when it cannot be read. */
export function pathKind(path: string): Promise<"folder" | "other" | "none"> {
  return sharedRead(`stat:${path}`, () => folderRead("path-kind", path));
}

/** What is at a path, or HELD when its read has not finished at the limit. */
export async function pathKindWithin(
  path: string,
  ms?: number,
): Promise<"folder" | "other" | "none" | typeof HELD> {
  const limit = new ReadLimit(ms);
  try {
    return await limit.within(pathKind(path));
  } finally {
    limit.clear();
  }
}

/** A file's text, or undefined when it cannot be read. */
export function textAt(path: string): Promise<string | undefined> {
  return sharedRead(`read:${path}`, () => folderRead("text", path));
}

/**
 * What the first mate is told about folders whose read did not finish in
 * time, served in English like every tool answer.
 */
export function heldFoldersWords(
  folders: readonly string[],
  ms: number = FOLDER_READ_LIMIT_MS,
  platform: NodeJS.Platform = hostPlatform(),
): string {
  const named = folders.join(", ");
  const seconds = ms / 1000;
  if (platform !== "darwin")
    // i18n-exempt: a tool answer served to the first mate, not shown to a person
    return `Reading ${named} did not finish within ${seconds} seconds; the disk has not answered.`;
  return [
    // i18n-exempt: a tool answer served to the first mate, not shown to a person
    `Reading ${named} did not finish within ${seconds} seconds.`,
    // i18n-exempt: a tool answer served to the first mate, not shown to a person
    "macOS is most likely asking on this Mac's own screen whether Infinitary may open it, and the read waits until someone answers there.",
    // i18n-exempt: a tool answer served to the first mate, not shown to a person
    "Someone at this Mac, or on Screen Sharing to it, can answer; giving Infinitary Full Disk Access in System Settings, Privacy & Security answers it for every folder.",
    // i18n-exempt: a tool answer served to the first mate, not shown to a person
    "Ask again once it is answered.",
  ].join(" ");
}
