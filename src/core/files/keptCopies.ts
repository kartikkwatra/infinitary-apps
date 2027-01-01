import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import {
  CARD_FILE_PIECE_BYTES,
  type CardFile,
  type CardFilePiece,
  cardFileStoredName,
  cardFileTask,
} from "@shared/cardFiles";
import { openFound } from "./noFollow";

/** The bytes of one piece of a kept copy of `size` bytes, from `offset`. */
export async function pieceBytes(
  handle: FileHandle,
  size: number,
  offset: number,
): Promise<Buffer> {
  const piece = Buffer.alloc(Math.max(0, Math.min(CARD_FILE_PIECE_BYTES, size - offset)));
  if (piece.length > 0) await handle.read(piece, 0, piece.length, offset);
  return piece;
}

/** An open file's size, and a stamp any later write to it changes. */
async function stateOf(handle: FileHandle): Promise<{ size: number; stamp: string }> {
  const { dev, ino, size, mtimeNs, ctimeNs } = await handle.stat({ bigint: true });
  return { size: Number(size), stamp: `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}` };
}

async function sha256Of(handle: FileHandle): Promise<string> {
  const hash = createHash("sha256");
  const whole = handle.createReadStream({
    start: 0,
    autoClose: false,
    highWaterMark: CARD_FILE_PIECE_BYTES,
  });
  for await (const chunk of whole) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * The card files this computer's own work keeps, read for its own window
 * (docs/card-authoring.md, "Files for the captain"), so a Save here of a file
 * made here asks the home for nothing. A copy answers only while its bytes
 * are the card's: its size, and the sha256 of the whole file, read once for
 * each state the copy is in. Anything else is no answer, and the window asks
 * the home, whose words say what is wrong.
 */
export class KeptCopies {
  /** By path: the state a copy was last hashed in, and what it hashed to. */
  private readonly hashed = new Map<string, { stamp: string; sha256: Promise<string> }>();

  /** `cardsDir` is where this computer keeps a task's card copies. */
  constructor(private readonly cardsDir: (taskId: string) => string) {}

  /** One piece of `file` from the copy kept here, as `inf:cards:file` answers it; undefined when none here is that file. */
  async piece(file: CardFile, offset: number): Promise<CardFilePiece | undefined> {
    // Located from its id alone: the path a card records is never read.
    const taskId = cardFileTask(file.id);
    if (!taskId || offset > file.bytes) return undefined;
    const dir = this.cardsDir(taskId);
    const handle = await openFound(dir, cardFileStoredName(file.id)).catch(() => undefined);
    if (!handle) return undefined;
    try {
      const { size, stamp } = await stateOf(handle);
      if (size !== file.bytes) return undefined;
      if ((await this.sha256(`${dir}/${file.id}`, stamp, handle)) !== file.sha256) return undefined;
      const data = await pieceBytes(handle, size, offset);
      // Written to while it was hashed or read: these bytes may not be the ones checked.
      if ((await stateOf(handle)).stamp !== stamp) return undefined;
      const { name, bytes, sha256 } = file;
      return { name, bytes, sha256, offset, data: data.toString("base64") };
    } catch {
      return undefined;
    } finally {
      await handle.close();
    }
  }

  private sha256(copy: string, stamp: string, handle: FileHandle): Promise<string> {
    const held = this.hashed.get(copy);
    if (held?.stamp === stamp) return held.sha256;
    const fresh = { stamp, sha256: sha256Of(handle) };
    this.hashed.set(copy, fresh);
    fresh.sha256.catch(() => {
      if (this.hashed.get(copy) === fresh) this.hashed.delete(copy);
    });
    return fresh.sha256;
  }
}
