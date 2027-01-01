import {
  INTEGRATION_KIND_NAMES,
  type IntegrationKind,
  integrationNameSchema,
} from "@shared/integrations";
import { appEventSource } from "./appEvents";
import type { IntegrationBinding, IntegrationConnection } from "./binding";
import type { IntegrationSettings, IntegrationSettingsStore } from "./store";

/**
 * A connection with its kind's binding, its settings and its reference:
 * which connection its id stands for now ("Which connection").
 */
export type IntegrationRow = {
  binding: IntegrationBinding;
  connection: IntegrationConnection;
  settings: IntegrationSettings;
  ref: string;
  /** Another row reaches the same service now (`markShared`, `./accounts`). */
  shared?: true;
  /** How many times it had been signed in again, this run of the app, when this row was read. */
  turn?: number;
};

type Holder =
  | { row: IntegrationRow }
  | { claim: IntegrationKind }
  | { reserved: string; signedOut: boolean }
  | { app: string };

export class IntegrationConnectionNames {
  /**
   * Names and ids an addition or a sign-in holds while it waits for the
   * place (docs/integrations.md, "Names"), by their compared form: another
   * addition, sign-in or rename cannot take one before it is published or
   * let go (INF-948).
   */
  private readonly claims = new Map<string, { kind: IntegrationKind; by: symbol }>();

  constructor(
    private readonly bindings: readonly IntegrationBinding[],
    private readonly store: IntegrationSettingsStore,
    private readonly rows: () => IntegrationRow[],
  ) {}

  /**
   * Older settings and sign-ins outside the service can introduce clashes.
   * Repair before any view or lookup, even while signed out. A binding's
   * identity takes precedence over row order, and only names change: ids
   * and references keep asks, events, keys and settings attached.
   */
  repairNames(rows: IntegrationRow[], settings: Record<string, IntegrationSettings>): void {
    // `several` marks an identity whose kind may keep its name on another row.
    const held = new Map<string, { id: string; owner: string; several?: IntegrationKind }>();
    for (const entry of this.reservedNames(settings))
      if (!held.has(this.nameKey(entry.name)))
        held.set(this.nameKey(entry.name), {
          id: entry.id,
          owner: entry.owner,
          ...(entry.several ? { several: entry.kind } : {}),
        });
    for (const row of rows)
      if (!held.has(this.nameKey(row.connection.id)))
        held.set(this.nameKey(row.connection.id), {
          id: row.connection.id,
          owner: this.rowName(row),
        });
    const used = new Set([...held.keys(), ...rows.map((row) => this.nameKey(this.rowName(row)))]);
    let changed = false;
    // The order a binding lists its rows in never decides who keeps a name.
    const byId = [...rows].sort((a, b) => (a.connection.id < b.connection.id ? -1 : 1));
    for (const row of byId) {
      const from = this.rowName(row);
      const holder = held.get(this.nameKey(from));
      if (!holder) {
        held.set(this.nameKey(from), { id: row.connection.id, owner: from });
        continue;
      }
      if (holder.id === row.connection.id) continue;
      // A kind that takes several keeps its own name on the rows left once
      // its first is removed, as `holder` lets that kind's rows through.
      if (
        holder.several === row.binding.kind &&
        !rows.some((entry) => entry.connection.id === holder.id)
      )
        continue;
      const holderKind = rows.find((entry) => entry.connection.id === holder.id)?.binding.kind;
      // The kind tells two kinds apart; the id tells two of one kind apart.
      const base =
        holderKind === row.binding.kind
          ? `${from} (${row.connection.id})`
          : `${from} ${INTEGRATION_KIND_NAMES[row.binding.kind]}`;
      let name: string;
      let number = 1;
      do {
        const suffix = number === 1 ? "" : ` ${number}`;
        name = `${base.slice(0, (integrationNameSchema.maxLength ?? base.length) - suffix.length)}${suffix}`;
        number++;
      } while (used.has(this.nameKey(name)));
      used.add(this.nameKey(name));
      held.set(this.nameKey(name), { id: row.connection.id, owner: name });
      row.settings = { ...row.settings, name, renamed: { from, for: holder.owner } };
      settings[row.connection.id] = row.settings;
      changed = true;
    }
    if (changed) this.store.write(settings);
  }

  /** The permanent identity and saved name of each binding that declares one. */
  private reservedNames(settings = this.store.read()) {
    return this.bindings.flatMap(({ identity, kind }) => {
      if (!identity) return [];
      return [identity.id, identity.name, settings[identity.id]?.name ?? identity.name].map(
        (name) => ({
          id: identity.id,
          kind,
          name,
          owner: identity.name,
          several: identity.several,
        }),
      );
    });
  }

  nameKey(name: string): string {
    return name.trim().toLowerCase();
  }

  rowName(row: IntegrationRow): string {
    return row.settings.name ?? this.defaultName(row);
  }

  /**
   * A row's name until the person renames it, carrying its account while
   * another row reaches the same service and the place says who it is
   * (docs/integrations.md, "Several accounts"). An MCP server's name is the
   * one the person gave when adding it, so it never takes the account.
   */
  defaultName(row: IntegrationRow): string {
    const base = row.connection.name ?? INTEGRATION_KIND_NAMES[row.binding.kind];
    if (row.binding.kind === "mcp") return base;
    return row.shared && row.connection.account ? `${base} (${row.connection.account})` : base;
  }

  /**
   * Who holds a name or an id now, in the one compared form: a row's id or
   * name, an addition or sign-in waiting for its place, or a binding's
   * identity while signed out. `except` leaves out a row's own id, or every
   * holder of one kind (a sign-in replacing its own row or an earlier try).
   */
  holder(name: string, except?: { id?: string; kind?: IntegrationKind }): Holder | undefined {
    const wanted = this.nameKey(name);
    const rows = this.rows().filter(
      (entry) => entry.connection.id !== except?.id && entry.binding.kind !== except?.kind,
    );
    const named = rows.find((entry) => this.nameKey(this.rowName(entry)) === wanted);
    if (named) return { row: named };
    const claim = this.claims.get(wanted);
    if (claim && claim.kind !== except?.kind) return { claim: claim.kind };
    // The app's own event sources are named like integrations (`APP_EVENTS`).
    const app = appEventSource(name);
    if (app) return { app: app.name };
    // A kind that takes several lets its own rows keep its name while its first is gone.
    const all = this.rows();
    const asking = all.find((entry) => entry.connection.id === except?.id)?.binding.kind;
    const reserved = this.reservedNames().find(
      (entry) =>
        entry.id !== except?.id &&
        entry.kind !== except?.kind &&
        !(
          entry.several &&
          entry.kind === asking &&
          !all.some((row) => row.connection.id === entry.id)
        ) &&
        this.nameKey(entry.name) === wanted,
    );
    if (reserved)
      return {
        reserved: reserved.owner,
        signedOut: !rows.some((entry) => entry.connection.id === reserved.id),
      };
    const byId = rows.find((entry) => entry.connection.id === wanted);
    return byId ? { row: byId } : undefined;
  }

  /** Hold a name or an id for one addition or sign-in until it lets go. */
  claim(name: string, kind: IntegrationKind, by: symbol): void {
    this.claims.set(this.nameKey(name), { kind, by });
  }

  release(by: symbol): void {
    for (const [key, claim] of this.claims) if (claim.by === by) this.claims.delete(key);
  }
}
