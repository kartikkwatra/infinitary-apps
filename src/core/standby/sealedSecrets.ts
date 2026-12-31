import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  diffieHellman,
  encapsulate,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOCK_HALF_KEY_CHARS } from "@shared/homeMove";
import { z } from "zod";
import { writePrivate } from "../devices/identity";

/**
 * The first mate's secrets as each computer that keeps a copy holds them
 * (docs/devices.md, "Secrets on a computer that keeps a copy"): one sealed
 * archive of the values (`sealRecovery`, under a fresh random key each time),
 * and that key sealed again to each such computer's own lock, an X25519 key
 * whose private half never leaves that computer's own keychain. The file is
 * part of the record, so it reaches every copy like any other change; only a
 * computer whose lock has a key in it can open the archive.
 *
 * A lock may also carry an ML-KEM-768 half (docs/devices.md, "The
 * post-quantum half"): that computer's entry is then hybrid, its key sealed
 * under both shared secrets, so it opens only with both private halves. The
 * entry carries its ML-KEM ciphertext in `kem`; a version from before drops
 * the field, fails to open that entry, and opens every X25519 one as before.
 */

/**
 * The one file, one of `RECORD_ROOTS`: the archive and its keys change
 * together, in one write. It sits beside the other device files, whose folder
 * the stream watches from the start, so each write reaches the copies at once.
 */
export const SEALED_SECRETS_FILE = "devices/standby-secrets.json";
/**
 * Each computer's lock the captain confirmed there, by its id, as the home's
 * Secrets hold them (`Authority.standbyLocks`). The home seals to its
 * Secrets' list, never to this file: it is written for versions from
 * before, and read only while that list does not exist (`ConfirmedLocks`).
 */
export const STANDBY_LOCKS_FILE = "devices/standby-locks.json";

const INFO = "infinitary-standby-secrets/1";
/** A hybrid entry's own info string, so its key never equals an X25519 entry's. */
const HYBRID_INFO = "infinitary-standby-secrets/hybrid-1";
const KEM = "ml-kem-768";
// File-format fields, not resource limits.
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

const base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/);

/** An ML-KEM-768 ciphertext as base64 (1,088 bytes). */
const KEM_CHARS = 1452;

const lockSchema = z.object({
  device: z.string().min(1).max(64),
  /** The lock's public half, X25519 SPKI DER as base64. */
  key: base64.max(200),
});

const lockKeySchema = lockSchema.extend({
  /** The lock's ML-KEM-768 public half, when that computer made one. */
  pq: base64.max(LOCK_HALF_KEY_CHARS).optional(),
});

const sealedKeySchema = lockSchema.extend({
  /** The one-time X25519 key the archive's key was sealed with, SPKI DER as base64. */
  ephemeral: base64.max(200),
  nonce: base64.max(32),
  /** The archive's key and its tag, under the key both halves agree on. */
  sealed: base64.max(128),
  /** A hybrid entry's ML-KEM-768 ciphertext, to the lock's `pq` half. */
  kem: base64.max(KEM_CHARS).optional(),
});

export const sealedSecretsSchema = z.object({
  format: z.literal(1),
  /** The Secrets home that wrote it (`Authority.home`): a home never opens its own. */
  source: z.string().min(1).max(64),
  /** What it was made of, so the home writes it again only when that changed. */
  made: z.string().regex(/^[0-9a-f]{64}$/),
  at: z.number().int().nonnegative(),
  /** The recovery archive (`sealRecovery`) as base64. */
  archive: base64,
  keys: z.array(sealedKeySchema).max(64),
  /**
   * A move's approving devices, sealed beside the archive for the move's
   * lock alone (`sealApprovers`, docs/devices.md, "Approving devices in a
   * move"); a version from before ignores it, and its first mate starts with
   * none.
   */
  approvers: base64.optional(),
  /**
   * The confirmed locks this file was sealed to, sealed beside the archive
   * (`sealLocks`): what a first mate that takes the values over seals them
   * again to. A version from before ignores it.
   */
  locks: base64.optional(),
});
export type SealedSecrets = z.infer<typeof sealedSecretsSchema>;

export const standbyLocksSchema = z.object({
  locks: z.array(lockKeySchema.extend({ at: z.number().int().nonnegative() })).max(64),
});
export type StandbyLocks = z.infer<typeof standbyLocksSchema>;
export type StandbyLockKey = z.infer<typeof lockKeySchema>;

/** A computer's lock as its keychain keeps it: never sent anywhere but its public half. */
const heldLockSchema = z.object({
  format: z.literal(1),
  privateKey: base64,
  publicKey: base64,
});
export type HeldLock = z.infer<typeof heldLockSchema>;

/**
 * A lock's ML-KEM-768 half as its keychain keeps it, in the "post-quantum"
 * custody slot of its own, so a failed write never touches the X25519 lock the
 * person confirmed. Its private half is the 64-byte seed form of PKCS#8
 * (`seedOnly`).
 */
const heldHalfSchema = z.object({
  format: z.literal(1),
  privateKey: base64,
  publicKey: base64.max(LOCK_HALF_KEY_CHARS),
});
export type HeldHalf = z.infer<typeof heldHalfSchema>;

/**
 * A new lock, made on the computer that keeps it: for a copy once the captain
 * confirmed there, for a move once the destination is asked its lock
 * (docs/devices.md, "Secrets in a move").
 */
export function makeLock(): HeldLock {
  const pair = generateKeyPairSync("x25519");
  return {
    format: 1,
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

/** A lock read back from its keychain item; undefined when it is not one. */
export function readHeldLock(bytes: Buffer): HeldLock | undefined {
  try {
    const parsed = heldLockSchema.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A new ML-KEM-768 half; undefined where this runtime has no ML-KEM, which stays on X25519. */
export function makeHalf(): HeldHalf | undefined {
  try {
    const pair = generateKeyPairSync(KEM);
    const full = pair.privateKey.export({ format: "der", type: "pkcs8" });
    const seed = seedOnly(full);
    full.fill(0);
    if (!seed) return undefined;
    const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const same =
      createPublicKey(createPrivateKey({ key: seed, format: "der", type: "pkcs8" }))
        .export({ format: "der", type: "spki" })
        .toString("base64") === publicKey;
    const privateKey = seed.toString("base64");
    seed.fill(0);
    return same ? { format: 1, privateKey, publicKey } : undefined;
  } catch {
    return undefined;
  }
}

/** ML-KEM-768's PKCS#8 head: version 0 and the algorithm's object id. */
const KEM_PKCS8_HEAD = "020100300b0609608648016503040402";
/** The seed-and-key form OpenSSL exports by default: the seed, then the 2,400-byte expanded key. */
const BOTH_HEAD = Buffer.from(`308209be${KEM_PKCS8_HEAD}048209aa308209a60440`, "hex");
/** The seed-only form, `[0]` holding the 64-byte seed. */
const SEED_HEAD = Buffer.from(`3054${KEM_PKCS8_HEAD}04428040`, "hex");
const SEED_BYTES = 64;
const BOTH_BYTES = 2498;

/**
 * The seed-only PKCS#8 form of an ML-KEM-768 private key: 86 bytes against
 * OpenSSL's default form's 2,498. Windows Credential Manager keeps at most
 * 2,560 bytes in one item, which the default form's JSON (about 5,000) would
 * overflow. Electron's runtime already exports the seed-only form; a Node
 * built on OpenSSL exports both. Undefined for a form this does not recognise.
 */
function seedOnly(der: Buffer): Buffer | undefined {
  if (
    der.length === SEED_HEAD.length + SEED_BYTES &&
    der.subarray(0, SEED_HEAD.length).equals(SEED_HEAD)
  )
    return Buffer.from(der);
  if (der.length !== BOTH_BYTES) return undefined;
  if (!der.subarray(0, BOTH_HEAD.length).equals(BOTH_HEAD)) return undefined;
  return Buffer.concat([SEED_HEAD, der.subarray(BOTH_HEAD.length, BOTH_HEAD.length + SEED_BYTES)]);
}

/** A half read back from its keychain item; undefined when it is not one. */
export function readHeldHalf(bytes: Buffer): HeldHalf | undefined {
  try {
    const parsed = heldHalfSchema.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function publicKeyOf(base64Key: string): KeyObject {
  return createPublicKey({ key: Buffer.from(base64Key, "base64"), format: "der", type: "spki" });
}

/** Whether a public half is an X25519 key this format can seal to. */
export function isLockKey(base64Key: string): boolean {
  try {
    return publicKeyOf(base64Key).asymmetricKeyType === "x25519";
  } catch {
    return false;
  }
}

/** Whether a public half is an ML-KEM-768 key a hybrid entry can be sealed to. */
export function isHalfKey(base64Key: string): boolean {
  try {
    return publicKeyOf(base64Key).asymmetricKeyType === KEM;
  } catch {
    return false;
  }
}

/**
 * The key an entry's archive key is sealed under: HKDF-SHA256 over the
 * X25519 shared secret, or over it and the ML-KEM shared secret for a hybrid
 * entry, salted with the one-time key, the lock and the ciphertext, and bound
 * to the archive. Both shared secrets are zeroed here.
 */
function keyEncryptionKey(
  shared: Buffer,
  ephemeral: string,
  lock: string,
  archiveDigest: Buffer,
  hybrid?: { shared: Buffer; kem: string },
): Buffer {
  const ikm = hybrid ? Buffer.concat([shared, hybrid.shared]) : shared;
  try {
    return Buffer.from(
      hkdfSync(
        "sha256",
        ikm,
        Buffer.concat([
          Buffer.from(ephemeral, "base64"),
          Buffer.from(lock, "base64"),
          ...(hybrid ? [Buffer.from(hybrid.kem, "base64")] : []),
        ]),
        Buffer.concat([Buffer.from(hybrid ? HYBRID_INFO : INFO), archiveDigest]),
        KEY_BYTES,
      ),
    );
  } finally {
    shared.fill(0);
    hybrid?.shared.fill(0);
    ikm.fill(0);
  }
}

/** The ML-KEM shared secret and its ciphertext for a lock's half; undefined where this runtime has no ML-KEM. */
function encapsulateTo(half: string): { shared: Buffer; kem: string } | undefined {
  try {
    const { sharedKey, ciphertext } = encapsulate(publicKeyOf(half));
    return { shared: sharedKey, kem: ciphertext.toString("base64") };
  } catch {
    return undefined;
  }
}

/**
 * Seals the archive's key to each lock, bound to that exact archive: a key
 * from one archive never opens another. A lock with an ML-KEM half gets a
 * hybrid entry; where this runtime has no ML-KEM, an X25519 one, which every
 * version opens.
 */
export function sealKeyTo(
  lock: StandbyLockKey,
  archive: Buffer,
  key: Buffer,
): SealedSecrets["keys"][number] {
  const one = generateKeyPairSync("x25519");
  const ephemeral = one.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const digest = createHash("sha256").update(archive).digest();
  const hybrid = lock.pq ? encapsulateTo(lock.pq) : undefined;
  const kek = keyEncryptionKey(
    diffieHellman({ privateKey: one.privateKey, publicKey: publicKeyOf(lock.key) }),
    ephemeral,
    lock.key,
    digest,
    hybrid,
  );
  try {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", kek, nonce);
    cipher.setAAD(digest);
    const sealed = Buffer.concat([cipher.update(key), cipher.final(), cipher.getAuthTag()]);
    return {
      device: lock.device,
      key: lock.key,
      ephemeral,
      nonce: nonce.toString("base64"),
      sealed: sealed.toString("base64"),
      ...(hybrid ? { kem: hybrid.kem } : {}),
    };
  } finally {
    kek.fill(0);
  }
}

/**
 * The archive's key, opened with this computer's own lock, and its ML-KEM
 * half for a hybrid entry: undefined when the file holds no key for it, a
 * hybrid one without the half here, or one that does not open.
 */
export function openKeyWith(
  held: HeldLock,
  sealed: SealedSecrets,
  half?: HeldHalf,
): Buffer | undefined {
  const mine = sealed.keys.find((each) => each.key === held.publicKey);
  if (!mine) return undefined;
  if (mine.kem && !half) return undefined;
  const archive = Buffer.from(sealed.archive, "base64");
  const digest = createHash("sha256").update(archive).digest();
  const privateDer = Buffer.from(held.privateKey, "base64");
  let kek: Buffer | undefined;
  try {
    const privateKey = createPrivateKey({ key: privateDer, format: "der", type: "pkcs8" });
    const hybrid =
      mine.kem && half ? { shared: decapsulateWith(half, mine.kem), kem: mine.kem } : undefined;
    kek = keyEncryptionKey(
      diffieHellman({ privateKey, publicKey: publicKeyOf(mine.ephemeral) }),
      mine.ephemeral,
      mine.key,
      digest,
      hybrid,
    );
    const body = Buffer.from(mine.sealed, "base64");
    if (body.length !== KEY_BYTES + TAG_BYTES) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", kek, Buffer.from(mine.nonce, "base64"));
    decipher.setAAD(digest);
    decipher.setAuthTag(body.subarray(KEY_BYTES));
    return Buffer.concat([decipher.update(body.subarray(0, KEY_BYTES)), decipher.final()]);
  } catch {
    return undefined;
  } finally {
    privateDer.fill(0);
    kek?.fill(0);
  }
}

function decapsulateWith(half: HeldHalf, kem: string): Buffer {
  const der = Buffer.from(half.privateKey, "base64");
  try {
    return decapsulate(
      createPrivateKey({ key: der, format: "der", type: "pkcs8" }),
      Buffer.from(kem, "base64"),
    );
  } finally {
    der.fill(0);
  }
}

/** The sealed file in a record, or undefined when there is none or it is not one. */
export function readSealedSecrets(record: string): SealedSecrets | undefined {
  try {
    const parsed = sealedSecretsSchema.safeParse(
      JSON.parse(readFileSync(join(record, ...SEALED_SECRETS_FILE.split("/")), "utf8")),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the record's sealed file holds a key for this computer: what both
 * the Ready list for a copy and a move's say, so they never disagree.
 */
export function sealedFor(record: string, deviceId: string): boolean {
  return readSealedSecrets(record)?.keys.some((each) => each.device === deviceId) ?? false;
}

/** Written whole, in one rename, so a copy never holds an archive beside another's keys. */
export function writeSealedSecrets(record: string, sealed: SealedSecrets | null): void {
  const file = join(record, ...SEALED_SECRETS_FILE.split("/"));
  if (sealed === null) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writePrivate(file, `${JSON.stringify(sealed)}\n`);
}

/**
 * The exact sealed file this computer's first mate took the values from,
 * kept beside the record and never in it: a copy that still holds that very
 * file after the values were taken - the app stopped before sealing again -
 * is known as taken, not as values of this computer's own. A later file from
 * the same home, sealed after newer changes, never matches.
 */
export const TAKEN_SECRETS_FILE = "standby-secrets-taken.json";

/** What names one sealed file exactly: its home, what it was made from, and when. */
export function sealedFileId(sealed: SealedSecrets): string {
  return `${sealed.source}:${sealed.made}:${sealed.at}`;
}

/**
 * The exact sealed file this computer wrote as the home, beside the record
 * and never in it, so a start whose store is locked tells its own file for
 * the copies from values another home sealed to it (`StandbySecrets`).
 */
export const SEALED_HERE_FILE = "standby-secrets-sealed-here.json";

export function readTakenFile(userData: string): string | undefined {
  return readFileId(userData, TAKEN_SECRETS_FILE);
}

export function writeTakenFile(userData: string, sealed: SealedSecrets): void {
  writeFileId(userData, TAKEN_SECRETS_FILE, sealed);
}

export function readSealedHere(userData: string): string | undefined {
  return readFileId(userData, SEALED_HERE_FILE);
}

export function writeSealedHere(userData: string, sealed: SealedSecrets): void {
  writeFileId(userData, SEALED_HERE_FILE, sealed);
}

function readFileId(userData: string, name: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(userData, name), "utf8")) as unknown;
    return parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { file?: unknown }).file === "string"
      ? (parsed as { file: string }).file
      : undefined;
  } catch {
    return undefined;
  }
}

function writeFileId(userData: string, name: string, sealed: SealedSecrets): void {
  mkdirSync(userData, { recursive: true });
  writePrivate(join(userData, name), `${JSON.stringify({ file: sealedFileId(sealed) })}\n`);
}

export function readStandbyLocks(record: string): StandbyLocks {
  try {
    return standbyLocksSchema.parse(
      JSON.parse(readFileSync(join(record, ...STANDBY_LOCKS_FILE.split("/")), "utf8")),
    );
  } catch {
    return { locks: [] };
  }
}

export function writeStandbyLocks(record: string, locks: StandbyLocks): void {
  const file = join(record, ...STANDBY_LOCKS_FILE.split("/"));
  if (locks.locks.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writePrivate(file, `${JSON.stringify(locks, null, 2)}\n`);
}
