import type { IntegrationView } from "@shared/integrations";
import type { McpPolicy } from "@shared/mcpPolicy";
import { ANSWER_CHANGED } from "./answerWatch";
import {
  type IntegrationAnswer,
  type IntegrationCaller,
  type IntegrationLook,
  PlaceError,
} from "./binding";
import type { CallConsent } from "./callConsent";
import type { IntegrationConnectionNames, IntegrationRow as Row } from "./connectionNames";
import { KEYS_NOT_READY_WORDS } from "./keysReady";
import { mcpRefusal } from "./mcpLimits";
import { fenceLook, keptLabelOf } from "./rowFence";
import {
  type IntegrationListen,
  IntegrationRefusal,
  type IntegrationsServiceOptions,
} from "./serviceTypes";
import type { ConnectionUseOnGate } from "./useOn";
import { watchConsent } from "./watchConsent";

/** What the events read of the integrations service, which owns the rows. */
export type ConnectionEventsHost = {
  rows: () => Row[];
  find: (name: string, rows: Row[]) => Row | IntegrationAnswer;
  byId: (id: string, rows?: Row[]) => Row;
  viewOf: (row: Row) => IntegrationView;
  mcpPolicy: () => McpPolicy;
  keysReady: () => Promise<boolean>;
};

/**
 * The events a connection tells of (docs/integrations.md, "What an
 * integration can tell"): what an Automation rule may listen for, and each
 * look at one.
 */
export class ConnectionEvents {
  constructor(
    private readonly options: IntegrationsServiceOptions,
    private readonly names: IntegrationConnectionNames,
    private readonly useOn: ConnectionUseOnGate,
    private readonly consent: CallConsent,
    private readonly host: ConnectionEventsHost,
  ) {}

  /**
   * An event a rule may listen for, by its integration's id or name and
   * the event's name; undefined when nothing connected declares it.
   */
  listenable(integration: string, event: string): IntegrationListen | undefined {
    return this.listenableIn(this.host.rows(), integration, event);
  }

  /**
   * `listenable` and `look` from one read of what is connected, read at first
   * use, for a caller asking about many rules in one synchronous pass (the
   * Automation list, the scheduler's tick); a look takes its row before it awaits.
   */
  reading(): Pick<ConnectionEvents, "listenable" | "look"> {
    let rows: Row[] | undefined;
    const read = () => (rows ??= this.host.rows());
    return {
      listenable: (integration, event) => this.listenableIn(read(), integration, event),
      look: (id, event, cursor, filter, connection, reader, project) =>
        this.look(id, event, cursor, filter, connection, reader, project, read()),
    };
  }

  private listenableIn(
    rows: Row[],
    integration: string,
    event: string,
  ): IntegrationListen | undefined {
    const row = this.host.find(integration, rows);
    if (!("connection" in row)) return undefined;
    const spec = row.connection.events?.find((entry) => entry.name === event);
    if (!spec) return undefined;
    return {
      integration: row.connection.id,
      connection: row.ref,
      name: this.names.rowName(row),
      event: spec.name,
      label: spec.label,
      kind: row.binding.kind,
      every: spec.every,
      ...(spec.shared ? { shared: true } : {}),
      ...(spec.filters ? { filters: [...spec.filters] } : {}),
      ...(spec.checkFilter ? { checkFilter: spec.checkFilter } : {}),
      ...(spec.atOnce ? { atOnce: true } : {}),
      ...(row.settings.paused ? { paused: true } : {}),
      ...this.useOn.listen(row),
      ...(spec.watches
        ? {
            watch: {
              signIn: row.connection.forgeSignIn ?? row.ref,
              consent: (filter: Record<string, string> | undefined) =>
                this.watchConsent(row, spec.name, filter),
            },
          }
        : {}),
    };
  }

  /** Whether a watch may make the read its filter names (`watchConsent`). */
  private watchConsent(row: Row, event: string, filter: Record<string, string> | undefined) {
    const spec = row.connection.events?.find((entry) => entry.name === event);
    const name = this.names.rowName(row);
    return watchConsent(spec, filter, {
      name,
      actions: row.connection.actions,
      off: row.settings.off,
      denied: (action) => mcpRefusal(this.host.mcpPolicy(), row.connection, name, action),
      goes: (action, input) =>
        "goes" in this.consent.cover({ kind: "firstmate" }, row, action, input),
    });
  }

  /**
   * Look for one of an integration's events since the cursor
   * (`IntegrationBinding.look`); with `connection`, only while the id
   * still stands for that connection.
   */
  async look(
    id: string,
    event: string,
    cursor: string | null,
    filter?: Record<string, string>,
    connection?: string,
    reader: IntegrationCaller = { kind: "firstmate" },
    /**
     * The rule's project, which Use on reads when its events reach the first
     * mate; a hold's rule reads its task's, and a panel keeps its own Allow.
     */
    project: string | null = null,
    rows?: Row[],
    /** Unfenced, for words that reach no model: Settings' Preview of a watch. */
    raw = false,
  ): Promise<IntegrationLook> {
    if (!(await this.host.keysReady())) throw new IntegrationRefusal(KEYS_NOT_READY_WORDS);
    const row = this.host.byId(id, rows);
    const view = this.host.viewOf(row);
    if (connection !== undefined && connection !== row.ref)
      throw new IntegrationRefusal(
        `${view.name} was removed or replaced since the rule was saved.`,
      );
    const outside = this.useOn.refused(
      reader,
      row,
      reader.kind === "firstmate" ? project : undefined,
    );
    if (outside) throw new IntegrationRefusal(outside.text);
    if (view.paused) throw new IntegrationRefusal(`${view.name} is paused.`);
    const names = (row.connection.events ?? []).map((spec) => spec.name);
    if (!row.binding.look || !names.includes(event))
      throw new IntegrationRefusal(
        names.length > 0
          ? `${view.name} has no event "${event}". Its events: ${names.join(", ")}.`
          : `${view.name} tells of nothing.`,
      );
    const fields = row.connection.events?.find((spec) => spec.name === event)?.filters ?? [];
    if (Object.keys(filter ?? {}).some((key) => !fields.some((field) => field.name === key)))
      throw new IntegrationRefusal("This event does not declare that filter.");
    const consent = event === ANSWER_CHANGED && this.watchConsent(row, event, filter);
    if (typeof consent === "object") throw new IntegrationRefusal(consent.off);
    const looking = row.binding.look(row.connection.id, event, cursor, filter);
    if (raw) return looking;
    // Why a look failed reaches the rule's notice, its row and the app's log, none kept by the day.
    const look = await looking.catch((error: unknown) => {
      if (error instanceof PlaceError && error.said && keptLabelOf(row)) throw new Error(error.own);
      throw error;
    });
    return fenceLook(this.options, row, event, look, reader);
  }
}
