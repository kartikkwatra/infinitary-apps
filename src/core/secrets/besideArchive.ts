import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import type { RecoveryFiles } from "./recoveryArchive";

// File-format fields, not resource limits.
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * What a copy's or a move's sealed file carries beside its recovery archive
 * (`carriedApprovers.ts`, `carriedLocks.ts`): sealed under a key derived from
 * the archive's own key and bound to that exact archive, so only a computer
 * that opened the archive opens it, and it never rides along with another.
 * `magic` names the format and is the HKDF info too, so one kind never opens
 * as another.
 */
export function sealBeside(files: RecoveryFiles, magic: string, body: Buffer): string {
  const head = Buffer.from(`${magic}\n`);
  const digest = createHash("sha256").update(files.archive).digest();
  const key = keyFor(files, digest, magic);
  try {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.concat([head, digest]));
    const encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
    return Buffer.concat([head, nonce, cipher.getAuthTag(), encrypted]).toString("base64");
  } finally {
    key.fill(0);
  }
}

/** The body `sealBeside` sealed for this archive; undefined when it was another's or does not authenticate. */
export function openBeside(
  files: RecoveryFiles,
  magic: string,
  sealed: string,
): Buffer | undefined {
  const head = Buffer.from(`${magic}\n`);
  const bytes = Buffer.from(sealed, "base64");
  const bodyStart = head.length + NONCE_BYTES + TAG_BYTES;
  if (bytes.length <= bodyStart || !bytes.subarray(0, head.length).equals(head)) return undefined;
  const digest = createHash("sha256").update(files.archive).digest();
  const key = keyFor(files, digest, magic);
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(head.length, head.length + NONCE_BYTES),
    );
    decipher.setAAD(Buffer.concat([head, digest]));
    decipher.setAuthTag(bytes.subarray(head.length + NONCE_BYTES, bodyStart));
    return Buffer.concat([decipher.update(bytes.subarray(bodyStart)), decipher.final()]);
  } catch {
    return undefined;
  } finally {
    key.fill(0);
  }
}

function keyFor(files: RecoveryFiles, digest: Buffer, magic: string): Buffer {
  return Buffer.from(hkdfSync("sha256", files.key, digest, Buffer.from(magic), KEY_BYTES));
}
