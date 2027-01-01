import {
  type CloudLimits,
  type CloudProvider,
  cloudLimitsSchema,
  cloudProviderSchema,
  DEFAULT_LEASE_MINUTES,
  DEFAULT_LIMIT_USD,
} from "@shared/cloudSandboxes";
import type { AppDatabase } from "./db";
import { prepared } from "./statements";

export type CloudConnection = CloudLimits & {
  id: string;
  provider: CloudProvider;
  /** The person's name for it, on a second account of a provider. */
  name?: string;
  /** Its key's hidden entry in Secrets. */
  ref: string;
  /** The provider last turned that key down. */
  refused: boolean;
};

type Row = {
  id: string;
  provider: string;
  name: string | null;
  ref: string;
  refused: number;
  limit_usd: number;
  lease_minutes: number;
};

/** The accounts a person connected and the projects they allowed at each (docs/saved-data/cloud-sandboxes.md). */
export class CloudConnectionStore {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /** In the person's order. One of a provider only a newer build knows is left out. */
  all(): CloudConnection[] {
    return this.rows().flatMap((row) => connectionOf(row) ?? []);
  }

  get(id: string): CloudConnection | undefined {
    return this.all().find((one) => one.id === id);
  }

  /** Every key's entry, a newer build's provider's among them, so that Secrets forgets none of them. */
  refs(): string[] {
    return this.rows().map(({ ref }) => ref);
  }

  /** Whether an id is taken, by a provider this build does not know too. */
  has(id: string): boolean {
    return this.rows().some((row) => row.id === id);
  }

  /** After every other, with the default limits. */
  add(one: Pick<CloudConnection, "id" | "provider" | "name" | "ref">): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      `INSERT INTO cloud_connections
         (id, provider, name, ref, refused, position, limit_usd, lease_minutes)
       VALUES (?, ?, ?, ?, 0, (SELECT COALESCE(MAX(position), 0) + 1 FROM cloud_connections), ?, ?)`,
    ).run(
      one.id,
      one.provider,
      one.name ?? null,
      one.ref,
      DEFAULT_LIMIT_USD,
      DEFAULT_LEASE_MINUTES,
    );
  }

  /** Answers the entry it replaced, for its caller to forget. */
  setKey(id: string, ref: string): string | undefined {
    const replaced = this.get(id)?.ref;
    // i18n-exempt: SQL, never shown
    prepared(this.db, "UPDATE cloud_connections SET ref = ?, refused = 0 WHERE id = ?").run(
      ref,
      id,
    );
    return replaced === ref ? undefined : replaced;
  }

  /** Whether the provider turned down the key under `ref`; one replaced since is left alone. Answers whether that is news. */
  mark(ref: string, refused: boolean): boolean {
    const { changes } = prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "UPDATE cloud_connections SET refused = ? WHERE ref = ? AND refused <> ?",
    ).run(Number(refused), ref, Number(refused));
    return changes > 0;
  }

  /** A limit left out stays, whatever the window that sent the other last read. */
  setLimits(id: string, limits: { [Name in keyof CloudLimits]?: CloudLimits[Name] | undefined }) {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      `UPDATE cloud_connections SET limit_usd = COALESCE(?, limit_usd),
         lease_minutes = COALESCE(?, lease_minutes) WHERE id = ?`,
    ).run(limits.limitUsd ?? null, limits.leaseMinutes ?? null, id);
  }

  /** Tried before every other from now on. */
  first(id: string): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      `UPDATE cloud_connections SET position =
         (SELECT MIN(position) - 1 FROM cloud_connections) WHERE id = ?`,
    ).run(id);
  }

  /** The repositories whose code the person said may go there. */
  allowed(id: string): string[] {
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT repo_id FROM cloud_yes WHERE connection = ? ORDER BY said_at, repo_id",
    ).all(id) as { repo_id: string }[];
    return rows.map(({ repo_id }) => repo_id);
  }

  allows(id: string, repoId: string): boolean {
    return (
      prepared(
        this.db,
        // i18n-exempt: SQL, never shown
        "SELECT 1 FROM cloud_yes WHERE connection = ? AND repo_id = ?",
      ).get(id, repoId) !== undefined
    );
  }

  /** The person's own click: each of these repositories at each of these connections, or none of it. */
  allow(ids: readonly string[], repoIds: readonly string[]): void {
    this.db.transaction(() => {
      const gone = ids.find((id) => !this.get(id));
      // i18n-exempt: a window that named a connection removed since; it draws the rows again
      if (gone !== undefined) throw new Error(`No cloud connection ${gone}.`);
      for (const id of ids)
        for (const repoId of repoIds)
          prepared(
            this.db,
            // i18n-exempt: SQL, never shown
            "INSERT OR IGNORE INTO cloud_yes (connection, repo_id, said_at) VALUES (?, ?, ?)",
          ).run(id, repoId, this.now());
    })();
  }

  /** Forgets it with every yes and cost of it, so an account added later under its id starts with none. */
  remove(id: string): void {
    this.db.transaction(() => {
      // i18n-exempt: SQL, never shown
      prepared(this.db, "DELETE FROM cloud_connections WHERE id = ?").run(id);
      // i18n-exempt: SQL, never shown
      prepared(this.db, "DELETE FROM cloud_yes WHERE connection = ?").run(id);
      // i18n-exempt: SQL, never shown
      prepared(this.db, "DELETE FROM cloud_spending WHERE connection = ?").run(id);
    })();
  }

  private rows(): Row[] {
    return prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT * FROM cloud_connections ORDER BY position",
    ).all() as Row[];
  }
}

function connectionOf(row: Row): CloudConnection | undefined {
  const provider = cloudProviderSchema.safeParse(row.provider).data;
  if (!provider) return undefined;
  return {
    ...cloudLimitsSchema.parse({ limitUsd: row.limit_usd, leaseMinutes: row.lease_minutes }),
    id: row.id,
    provider,
    ...(row.name === null ? {} : { name: row.name }),
    ref: row.ref,
    refused: row.refused !== 0,
  };
}
