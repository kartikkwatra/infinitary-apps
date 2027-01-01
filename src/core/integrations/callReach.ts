import * as m from "@shared/i18n/messages.generated";
import type { IntegrationView } from "@shared/integrations";
import type { McpPolicy } from "@shared/mcpPolicy";
import type { IntegrationActionSpec, IntegrationAnswer, IntegrationCaller } from "./binding";
import type { CallConsent } from "./callConsent";
import type { IntegrationConnectionNames, IntegrationRow as Row } from "./connectionNames";
import { mcpRefusal } from "./mcpLimits";
import type { PanelGrants } from "./panelGrants";
import { READER_REFUSED_KINDS, READER_WORDS } from "./readerReach";
import type { ConnectionUseOnGate } from "./useOn";

/** What a call's reach reads of the integrations service, which owns the rows. */
export type CallReachHost = {
  rows: () => Row[];
  rowsForPanels: () => Row[];
  find: (
    name: string,
    rows?: Row[],
    pinning?: boolean,
    caller?: IntegrationCaller,
  ) => Row | IntegrationAnswer;
  viewOf: (row: Row) => IntegrationView;
  mcpPolicy: (caller: IntegrationCaller) => McpPolicy;
  redact: (text: string) => string;
};

/** The connection and action a caller may call now. */
export type ReachedAction = { row: Row; view: IntegrationView; spec: IntegrationActionSpec };

/** Which connection and action a caller's call reaches, before any rule or yes is read. */
export class CallReach {
  constructor(
    private readonly names: IntegrationConnectionNames,
    private readonly useOn: ConnectionUseOnGate,
    private readonly grants: PanelGrants,
    private readonly consent: CallConsent,
    private readonly host: CallReachHost,
  ) {}

  /**
   * The connection by its name, a panel's manifest, a reader's reach, Use on,
   * paused, the administrator's limits, the kind's own preparation, the action
   * and Off. The service checks the input next (`IntegrationsService.checked`).
   */
  async reached(
    caller: IntegrationCaller,
    name: string,
    action: string,
  ): Promise<ReachedAction | IntegrationAnswer> {
    const rows = caller.kind === "panel" ? this.host.rowsForPanels() : this.host.rows();
    let row =
      caller.kind === "panel"
        ? this.grants.find(caller.panel, name, rows)
        : this.host.find(name, rows, false, caller);
    if (!("connection" in row)) return row;
    if (caller.kind === "panel") {
      const unnamed = this.grants.refusal(caller.panel, row, rows, { action });
      if (unnamed) return unnamed;
    }
    if (this.consent.isReader(caller) && READER_REFUSED_KINDS.has(row.binding.kind))
      return { text: READER_WORDS.forge, refused: "refused" };
    // Before any rule, yes or start of the place: no yes lets work outside Use on reach it.
    const outside = this.useOn.refused(caller, row);
    if (outside) return outside;
    if (row.settings.paused)
      return {
        text: `${this.host.viewOf(row).name} is paused. The captain resumes it in Settings → Integrations.`,
        refused: "refused",
      };
    // Before the kind prepares it, so a server this caller's policy blocks is never started for it.
    const blocked = mcpRefusal(
      this.host.mcpPolicy(caller),
      row.connection,
      this.names.rowName(row),
    );
    if (blocked) return { text: blocked, refused: "refused" };
    const ref = row.ref;
    try {
      await row.binding.prepare?.(row.connection.id);
    } catch (error) {
      const text = this.host.redact(String(error));
      panelRead(caller, row, this.names.rowName(row), action, text);
      return { text, refused: "refused" };
    }
    row = this.host.find(
      name,
      caller.kind === "panel" ? this.host.rowsForPanels() : undefined,
      false,
      caller,
    );
    if (!("connection" in row)) return row;
    if (row.ref !== ref) return { text: m.integrationsMcpEditChanged(), refused: "refused" };
    const limited = this.useOn.refused(caller, row);
    if (limited) return limited;
    const view = this.host.viewOf(row);
    if (view.paused)
      return {
        text: `${view.name} is paused. The captain resumes it in Settings → Integrations.`,
        refused: "refused",
      };
    const spec = row.connection.actions.find((entry) => entry.name === action);
    if (!spec)
      return {
        text: `${view.name} has no action "${action}". Its actions: ${row.connection.actions.map((entry) => entry.name).join(", ")}.`,
        refused: "invalid",
      };
    if (row.settings.off?.includes(spec.name))
      return {
        text: `${view.name}'s action ${spec.name} is off. The captain turns it on in Settings → Integrations.`,
        refused: "refused",
      };
    if (spec.unavailable) return { text: spec.unavailable, refused: "refused" };
    const denied = mcpRefusal(
      this.host.mcpPolicy(caller),
      row.connection,
      this.names.rowName(row),
      spec,
    );
    if (denied) return { text: denied, refused: "refused" };
    return { row, view, spec };
  }
}

/** A panel's call is counted toward its reads that keep failing, by where it reached and how it ended. */
export function panelRead(
  caller: IntegrationCaller,
  row: Row,
  place: string,
  action: string,
  failure: string | null,
): void {
  if (caller.kind !== "panel") return;
  caller.panel.reads?.({ kind: "call", integration: row.connection.id, place, action }, failure);
}
