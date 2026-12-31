import * as m from "@shared/i18n/messages.generated";
import type {
  IntegrationSettingsPatch,
  IntegrationsView,
  IntegrationView,
} from "@shared/integrations";
import type { IntegrationActionSpec } from "./binding";
import type { IntegrationConnectionNames, IntegrationRow as Row } from "./connectionNames";
import { commandRevision, replaceCommand } from "./connectionRows";
import { assertNameFree } from "./nameRefusals";
import { IntegrationRefusal, type IntegrationsServiceOptions } from "./serviceTypes";
import type { IntegrationSettings } from "./store";
import type { ConnectionUseOnGate } from "./useOn";

/** What an edit reads and tells of the integrations service, which owns the rows. */
export type ConnectionEditsHost = {
  byId: (id: string) => Row;
  viewOf: (row: Row) => IntegrationView;
  grant: (row: Row, spec: IntegrationActionSpec, allowed: boolean) => IntegrationsView;
  changed: () => IntegrationsView;
};

/**
 * What the captain edits of one connection: the command a program runs by,
 * and its settings - name, paused, which actions are off and Use on.
 */
export class ConnectionEdits {
  constructor(
    private readonly options: Pick<IntegrationsServiceOptions, "store" | "ruleChanged">,
    private readonly names: IntegrationConnectionNames,
    private readonly useOn: ConnectionUseOnGate,
    private readonly host: ConnectionEditsHost,
  ) {}

  async editRuns(id: string, runs: string, expected?: string): Promise<IntegrationsView> {
    const row = this.host.byId(id);
    if (!row.binding.editRuns || !row.connection.canEditRuns)
      throw new IntegrationRefusal(m.integrationsMcpEditUnavailable());
    if (expected !== undefined && expected !== commandRevision(row))
      throw new IntegrationRefusal(m.integrationsMcpEditChanged());
    let saved: Row | undefined;
    await row.binding.editRuns(id, runs, (save) => {
      const ref = replaceCommand(this.options.store, row, save);
      const connection = row.binding.connections().find((entry) => entry.id === id);
      if (connection)
        saved = { ...row, connection, ref, settings: this.options.store.read()[id] ?? {} };
    });
    try {
      return this.host.changed();
    } catch (error) {
      if (!saved || !(error instanceof Error) || !("code" in error)) throw error;
      // A receipt must not replace a list or row a caller has read more recently.
      const revision = commandRevision(saved);
      return {
        integrations: [],
        addable: [],
        refreshPending: { id, name: this.names.rowName(saved), revision },
      };
    }
  }

  configure(id: string, patch: IntegrationSettingsPatch): IntegrationsView {
    const row = this.host.byId(id);
    const all = this.options.store.read();
    const next: IntegrationSettings = { ...(all[id] ?? {}) };
    if (patch.name !== undefined) {
      // A reset is a rename to the default name, checked the same way (INF-938).
      const name = patch.name ?? this.names.defaultName(row);
      assertNameFree(this.names, name, id);
      if (name === this.names.defaultName(row)) delete next.name;
      else next.name = name;
      delete next.renamed;
    }
    if (patch.paused !== undefined) {
      if (patch.paused) next.paused = true;
      else delete next.paused;
    }
    if (patch.actions) {
      const known = new Set(row.connection.actions.map((spec) => spec.name));
      const unknown = Object.keys(patch.actions).filter((name) => !known.has(name));
      if (unknown.length > 0)
        throw new IntegrationRefusal(
          `${this.host.viewOf(row).name} has no action ${unknown.join(", ")}. Its actions: ${[...known].join(", ")}.`,
        );
      const off = new Set(next.off ?? []);
      for (const [name, on] of Object.entries(patch.actions)) {
        const spec = row.connection.actions.find((entry) => entry.name === name);
        if (spec && on !== !off.has(name)) this.host.grant(row, spec, false);
        if (on) off.delete(name);
        else off.add(name);
      }
      if (off.size > 0) next.off = [...off].sort();
      else delete next.off;
    }
    if (patch.useOn !== undefined) this.useOn.save(row, patch.useOn);
    if (Object.keys(next).length > 0) all[id] = next;
    else delete all[id];
    this.options.store.write(all);
    const view = this.host.changed();
    // Only once the switch is saved, since a redrawn question reads it (`actionRule`).
    if (patch.actions) this.options.ruleChanged?.();
    return view;
  }
}
