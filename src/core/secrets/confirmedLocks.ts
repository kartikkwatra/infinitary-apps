import { createHash } from "node:crypto";
import type { ProtectedAuthority, StandbyLockEntry } from "./authority";
import { type CustodyRead, canonical, type SecretCustody } from "./custody";

const SLOT = "standby-locks-head";
const FORMAT = 1;
/**
 * Windows Credential Manager holds at most 2,560 bytes an item. 64 locks with
 * a half each take 2,049 at this length, and matching one of them on purpose
 * still takes about 2^121 tries.
 */
const MARK_BYTES = 16;

type LockForm = Pick<StandbyLockEntry, "device" | "key" | "pq">;

function markOf({ device, key, pq }: LockForm): Buffer {
  const form = canonical({ device, key, ...(pq ? { pq } : {}) });
  return createHash("sha256").update(form).digest().subarray(0, MARK_BYTES);
}

/** A lock with a half is marked without it too: an older version may have dropped or changed the half. */
function marksOf(locks: readonly StandbyLockEntry[]): Buffer {
  const marks = locks.flatMap(({ device, key, pq }) => [
    markOf({ device, key }),
    ...(pq ? [markOf({ device, key, pq })] : []),
  ]);
  return Buffer.concat([Buffer.from([FORMAT]), ...marks.sort(Buffer.compare)]);
}

/** A value this version cannot read still says a list was held, so it marks no lock. */
function readMarks(bytes: Buffer): Set<string> {
  const marks = new Set<string>();
  if (bytes[0] !== FORMAT || (bytes.length - 1) % MARK_BYTES !== 0) return marks;
  for (let at = 1; at < bytes.length; at += MARK_BYTES)
    marks.add(bytes.toString("hex", at, at + MARK_BYTES));
  return marks;
}

function marked(lock: StandbyLockEntry, marks: ReadonlySet<string>): StandbyLockEntry[] {
  if (marks.has(markOf(lock).toString("hex"))) return [lock];
  // The home asks for a missing half again with no confirmation (`StandbySecrets`).
  const { pq: _unmarked, ...bare } = lock;
  return marks.has(markOf(bare).toString("hex")) ? [bare] : [];
}

type Ready = { authority: ProtectedAuthority; home: { custody: SecretCustody } };

type Host = {
  stopped: () => boolean;
  current: () => Promise<boolean>;
  change: <T>(write: () => Promise<T>) => Promise<T>;
  /** An authority write threw, so its outcome is unknown. */
  uncertain: () => void;
};

/**
 * The locks the captain confirmed for the computers that keep a copy
 * (docs/devices.md, "Secrets on a computer that keeps a copy"). The protected
 * record holds the list (`Authority.standbyLocks`), and an older version drops
 * it on its next save. The `standby-locks-head` custody item, which older
 * versions never touch, keeps a mark of each confirmed lock. While it is held,
 * a lock in the record's plain lock file counts only by its mark. With neither
 * a list nor the item, the file is trusted whole: at a first update, and where
 * the item was deleted or only a version that makes no marks (from alpha.303
 * on) ever held the list. Nothing here tells those apart.
 */
export class ConfirmedLocks {
  /** What the item holds, once this owner has read or written it. */
  private held: Buffer | undefined;

  constructor(
    private readonly ready: Ready | undefined,
    private readonly host: Host,
  ) {}

  /** `unset` while the protected record holds no list, undefined while Secrets are not open here. */
  async list(): Promise<StandbyLockEntry[] | "unset" | undefined> {
    const now = this.record();
    if (!Array.isArray(now) || this.held?.equals(marksOf(now))) return now;
    // A record from before the marks, or one a restore or takeover wrote.
    return this.host.change(async () => {
      const locks = this.record();
      if (!Array.isArray(locks) || !(await this.host.current())) return locks;
      const item = await this.read();
      if (item.kind === "value") this.held = item.bytes;
      await this.mark(locks);
      return locks;
    });
  }

  /**
   * The list for a record that holds none, from the locks the plain file
   * names; undefined when nothing could be trusted or saved now.
   */
  trust(file: readonly StandbyLockEntry[]): Promise<StandbyLockEntry[] | undefined> {
    return this.host.change(async () => {
      const held = this.record();
      if (held !== "unset") return held;
      if (!(await this.host.current())) return undefined;
      const item = await this.read();
      if (item.kind !== "value" && item.kind !== "absent") return undefined;
      const marks = item.kind === "value" ? readMarks(item.bytes) : undefined;
      const trusted = marks ? file.flatMap((lock) => marked(lock, marks)) : [...file];
      return (await this.put(trusted)) ? trusted : undefined;
    });
  }

  /** The list replaced, in turn with the other writes; true once saved. */
  save(locks: readonly StandbyLockEntry[]): Promise<boolean> {
    return this.host.change(async () => {
      if (this.record() === undefined || !(await this.host.current())) return false;
      return this.put(locks);
    });
  }

  private record(): StandbyLockEntry[] | "unset" | undefined {
    if (!this.ready || this.host.stopped()) return undefined;
    return this.ready.authority.authority.standbyLocks ?? "unset";
  }

  /** The marks go first: a list saved without them would be trusted from the file again after a downgrade. */
  private async put(locks: readonly StandbyLockEntry[]): Promise<boolean> {
    if (!this.ready || !(await this.mark(locks))) return false;
    try {
      return (await this.ready.authority.saveStandbyLocks(locks)) === "stored";
    } catch (error) {
      this.host.uncertain();
      throw error;
    }
  }

  private async mark(locks: readonly StandbyLockEntry[]): Promise<boolean> {
    const marks = marksOf(locks);
    if (this.held?.equals(marks)) return true;
    this.held = undefined;
    const stored = await this.ready?.home.custody.write(SLOT, marks).catch(() => "unavailable");
    if (stored !== "stored") return false;
    this.held = marks;
    return true;
  }

  private async read(): Promise<CustodyRead> {
    const refused = { kind: "unavailable" } as const;
    return (await this.ready?.home.custody.read(SLOT).catch(() => refused)) ?? refused;
  }
}
