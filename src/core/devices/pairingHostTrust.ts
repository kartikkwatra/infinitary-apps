import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPUTER, HERE } from "@shared/deviceNames";
import {
  HOST_TRUST_FILE,
  HOST_TRUST_KNOWN_HOSTS,
  type HostKey,
  hostTrustFileSchema,
  hostTrustSshOptions,
  knownHostsLine,
} from "./hostTrust";
import { writePrivate } from "./identity";
import { makeOwnKey, type OwnKey, OwnKeyPlaced, ownKeySshOptions, readOwnKey } from "./ownKey";

/**
 * How Infinitary's own SSH checks and signs in to a computer it reaches by
 * its address (docs/devices.md, "Your yes on the check line" and "The
 * password, once"): the captain's yes for each address's host key, kept in
 * `host-trust.json` and the known-hosts file only Infinitary's SSH reads,
 * and Infinitary's own key with where it is let in. `DevicePairing` builds
 * it and is still the one writer of the devices folder: it hands its own
 * write in, as it does for `PairingPushRecords`.
 */
export class PairingHostTrust {
  private hostTrust = new Map<string, HostKey>();
  /** That list cannot be read: it is never written over, and no new yes is kept. */
  private hostTrustUnreadable = false;
  /** The addresses where Firstmate's own SSH key is let in. */
  private readonly ownKeyPlaced: OwnKeyPlaced;
  /** Firstmate's own SSH key while it is being made, so two adds make one. */
  private makingOwnKey: Promise<OwnKey> | null = null;

  constructor(
    private readonly dir: string,
    private readonly writeFile: (file: string, value: unknown) => void,
    private readonly onProblem: (text: string) => void,
  ) {
    this.ownKeyPlaced = new OwnKeyPlaced(dir, writeFile, onProblem);
  }

  /**
   * The key the captain said was that Mac, for the address they typed, or
   * null when Firstmate has no yes for it. Null too when the list cannot be
   * read: a missing yes asks again, and a yes that cannot be read is never
   * replaced.
   */
  rememberedHost(address: string): HostKey | null {
    return this.hostTrust.get(address) ?? null;
  }

  /** Every address whose computer the captain said yes to. */
  trustedAddresses(): string[] {
    return [...this.hostTrust.keys()];
  }

  /** Whether the yeses cannot be read, so a new one must not be written. */
  hostTrustCannotBeRead(): boolean {
    return this.hostTrustUnreadable;
  }

  /**
   * Remembers the captain's yes for `address`. Writes Firstmate's own list
   * and the known-hosts file SSH reads for it, never the captain's SSH
   * settings. Refuses when the list cannot be read, so nothing in it is lost.
   */
  rememberHost(address: string, key: HostKey): void {
    if (this.hostTrustUnreadable)
      throw new Error(`The ${COMPUTER.many} ${HERE.this} has checked cannot be read.`);
    this.hostTrust.set(address, key);
    this.save();
  }

  /**
   * What ssh adds so it checks the remembered key and writes nothing of the
   * captain's. Null when nothing is remembered for `address`.
   */
  hostTrustOptions(address: string): string[] | null {
    const key = this.hostTrust.get(address);
    if (!key) return null;
    return hostTrustSshOptions(join(this.dir, HOST_TRUST_KNOWN_HOSTS), address, key);
  }

  /**
   * What every ssh to `address` adds: the remembered check, then, once
   * Firstmate's own key is let in there, that key first. Null when neither.
   */
  sshOptions(address: string): string[] | null {
    const trusted = this.hostTrustOptions(address) ?? [];
    const own = this.ownKeyPlaced.has(address) ? readOwnKey(this.dir) : null;
    const options = [...trusted, ...(own ? ownKeySshOptions(own) : [])];
    return options.length > 0 ? options : null;
  }

  /**
   * Firstmate's own SSH key (docs/devices.md, "The password, once"), made
   * in its own folder the first time it is needed.
   */
  ownSshKey(): Promise<OwnKey> {
    this.makingOwnKey ??= makeOwnKey(this.dir).finally(() => {
      this.makingOwnKey = null;
    });
    return this.makingOwnKey;
  }

  /** Whether Firstmate's own key was let in at `address`. */
  ownKeyPlacedIn(address: string): boolean {
    return this.ownKeyPlaced.has(address);
  }

  /** Remembers that Firstmate's own key is let in at `address`, so later SSH offers it. */
  ownKeyPlacedAt(address: string): void {
    this.ownKeyPlaced.add(address);
  }

  load(): void {
    const path = join(this.dir, HOST_TRUST_FILE);
    if (!existsSync(path)) return;
    try {
      const read = hostTrustFileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      this.hostTrust = new Map(Object.entries(read.hosts));
    } catch {
      this.hostTrustUnreadable = true;
      this.onProblem(`The ${COMPUTER.many} ${HERE.this} has checked cannot be read.`);
    }
  }

  private save(): void {
    const hosts = Object.fromEntries(this.hostTrust);
    this.writeFile(HOST_TRUST_FILE, { version: 1, hosts });
    const lines = [...this.hostTrust].map(([address, key]) => knownHostsLine(address, key));
    writePrivate(join(this.dir, HOST_TRUST_KNOWN_HOSTS), `${lines.join("\n")}\n`);
  }
}
