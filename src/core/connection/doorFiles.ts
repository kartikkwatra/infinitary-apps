import { readFile, stat } from "node:fs/promises";
import { join, normalize, sep } from "node:path";

/** A file being sent: its bytes, and `done` once its answer has ended, however it ended. */
export type DoorFile = { bytes: Buffer; done: () => void };

/**
 * The files of the window's build, for the browser door (docs/browser-door.md,
 * "Any device"). Every answer under way with one file shares one copy of it,
 * so callers who never read cost the build's own size and no more, or what it
 * unpacks to where they ask for that too.
 *
 * Read whole, since opening one to stream it would copy it out of the packaged
 * app's archive to the system's temporary folder, and Electron keeps naming
 * that copy after the system has cleaned it away.
 */
export class DoorFiles {
  private readonly held = new Map<string, { bytes: Promise<Buffer | null>; uses: number }>();

  /**
   * The file at `path` under `folder`, never one outside it; null where there is none.
   * `as` answers with what it makes of the stored bytes, null for none, and
   * answers under one `name` share what was made too.
   */
  async open(
    folder: string,
    path: string,
    as?: { name: string; make: (stored: Buffer) => Promise<Buffer | null> },
  ): Promise<DoorFile | null> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      // A malformed escape such as `/%` names no file.
      return null;
    }
    const at = normalize(join(folder, decoded));
    if (!at.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)) return null;
    try {
      if (!(await stat(at)).isFile()) return null;
    } catch {
      return null;
    }
    const key = as ? `${at}\0${as.name}` : at;
    const stored = () => (as ? readFile(at).then(as.make) : readFile(at));
    const file = this.held.get(key) ?? { bytes: stored(), uses: 0 };
    this.held.set(key, file);
    file.uses += 1;
    const done = () => {
      file.uses -= 1;
      if (file.uses === 0) this.held.delete(key);
    };
    try {
      const bytes = await file.bytes;
      if (bytes) return { bytes, done };
    } catch {
      // Gone or unreadable since it was looked up, which is no file to answer with.
    }
    done();
    return null;
  }
}

const PIECE_BYTES = 64 * 1024;

/** `bytes` a piece at a time, for a stream that takes the next only once the caller read the last. */
export function* pieces(bytes: Buffer): Generator<Buffer> {
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) yield bytes.subarray(at, at + PIECE_BYTES);
}
