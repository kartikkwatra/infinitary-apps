import {
  type IntegrationView,
  integrationRenameWords,
  integrationRule,
} from "@shared/integrations";
import type { McpPolicy } from "@shared/mcpPolicy";
import { SEVERAL_WORDS } from "./accounts";
import { APP_EVENTS, appEventSource } from "./appEvents";
import {
  type IntegrationActionSpec,
  type IntegrationAnswer,
  type IntegrationCaller,
  listedAction,
} from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { eventShown } from "./eventViews";
import { DENIED_TOOL_WORDS, heldFacts } from "./heldWords";
import { mcpToolDenied } from "./mcpLimits";
import { placeAsksWords } from "./placeAsks";
import type { IntegrationsServiceOptions } from "./serviceTypes";
import { type ConnectionUseOnGate, USE_ON_ROSTER_WORDS } from "./useOn";

/** The store's type by the method that makes it: an import of `ruleReads.ts` here would stop it inheriting the store's tests (docs/testing/integrations-service-owners.md). */
type RuleReads = ReturnType<IntegrationsServiceOptions["store"]["ruleReads"]>;

/** What the roster reads of the integrations service, which owns the rows. */
export type RosterHost = {
  rows: () => Row[];
  find: (
    name: string,
    rows?: Row[],
    pinning?: boolean,
    caller?: IntegrationCaller,
  ) => Row | IntegrationAnswer;
  viewOf: (row: Row, reads?: RuleReads) => IntegrationView;
  allowed: (row: Row, spec: IntegrationActionSpec, reads?: RuleReads) => boolean;
  mcpPolicy: () => McpPolicy;
};

/**
 * What the integrations tell an agent of themselves (docs/integrations.md,
 * "How the first mate reaches them" and "How a crewmate reaches them"): the
 * first mate's one line, the list of what a caller may reach, and one
 * integration shown whole.
 */
export class IntegrationRoster {
  constructor(
    private readonly options: Pick<IntegrationsServiceOptions, "store">,
    private readonly useOn: ConnectionUseOnGate,
    private readonly host: RosterHost,
  ) {}

  /**
   * The first mate's roster line for its context block: each integration's
   * name and who it is signed in as, and nothing of its actions, so an
   * integration nobody uses costs one name. Undefined with none.
   */
  rosterLine(): string | undefined {
    const rows = this.host.rows();
    if (rows.length === 0) return undefined;
    const views = rows.map((row) => this.host.viewOf(row));
    const line = rows
      .map((row, index) => {
        const view = views[index] as IntegrationView;
        const facts = [
          view.account ? `signed in as ${view.account}` : undefined,
          row.shared ? `connection ${row.ref}` : undefined,
          // i18n-exempt: words served to the first mate, which stay English
          view.useOn || view.useOnUnread ? "limited by Use on" : undefined,
          view.paused ? "paused" : undefined,
          heldFacts(view).heldWhy,
          view.renamed ? integrationRenameWords(view.renamed) : undefined,
          view.health === "needs_reauth" ? "needs a sign-in again" : undefined,
        ].filter(Boolean);
        return facts.length > 0 ? `${view.name} (${facts.join(", ")})` : view.name;
      })
      .join("; ");
    const notes = [
      rows.some((row) => row.shared) ? SEVERAL_WORDS : undefined,
      views.some((view) => view.useOn || view.useOnUnread) ? USE_ON_ROSTER_WORDS : undefined,
    ].filter(Boolean);
    return notes.length > 0 ? `${line}. ${notes.join(" ")}` : line;
  }

  /**
   * Every integration a caller may reach, each action with its rule and the
   * input names it requires; the whole input shape is `show`'s. `keep` leaves
   * rows out of the one read, since each read of the rows tidies the rule files.
   */
  roster(keep: (row: Row) => boolean = () => true): Record<string, unknown>[] {
    return [
      ...this.host
        .rows()
        .filter(keep)
        .map((row) => this.rosterEntry(row)),
      ...APP_EVENTS.map((source) => ({
        name: source.name,
        id: source.id,
        kind: "app",
        events: source.events.map((event) => event.name),
      })),
    ];
  }

  rosterEntry(row: Row): Record<string, unknown> {
    const [reads, policy] = [this.options.store.ruleReads(), this.host.mcpPolicy()];
    const view = this.host.viewOf(row, reads);
    return {
      name: view.name,
      id: view.id,
      connection: row.ref,
      kind: view.kind,
      ...(view.renamed ? { renamed: view.renamed } : {}),
      ...(view.account ? { account: view.account } : {}),
      ...(row.shared ? { several: SEVERAL_WORDS } : {}),
      ...(view.useOn || view.useOnUnread ? { useOn: USE_ON_ROSTER_WORDS } : {}),
      ...(view.asker ? { asks: placeAsksWords(view.asker) } : {}),
      health: view.health,
      ...(view.paused ? { paused: true } : {}),
      ...heldFacts(view),
      actions: row.connection.actions.map((spec) => ({
        ...listedAction(
          spec,
          integrationRule(
            this.host.allowed(row, spec, reads),
            !row.settings.off?.includes(spec.name),
          ),
        ),
        ...(mcpToolDenied(policy, row.connection, spec) ? { denied: DENIED_TOOL_WORDS } : {}),
      })),
      ...(view.events ? { events: view.events.map((event) => event.name) } : {}),
    };
  }

  /**
   * One integration's actions with what each does and its input's JSON Schema.
   * With a caller, a connection its Use on keeps from that caller is refused, naming the setting.
   */
  show(name: string, caller?: IntegrationCaller): Record<string, unknown> | IntegrationAnswer {
    const own = appEventSource(name);
    if (own)
      return {
        integration: own.name,
        id: own.id,
        kind: "app",
        about: "The app's own events: always there, with nothing to connect and no actions.",
        actions: [],
        events: own.events.map((spec) => eventShown(own.id, spec)),
      };
    const row = this.host.find(name, undefined, false, caller);
    if (!("connection" in row)) return row;
    const outside = caller && this.useOn.refused(caller, row);
    if (outside) return outside;
    const [reads, policy] = [this.options.store.ruleReads(), this.host.mcpPolicy()];
    const view = this.host.viewOf(row, reads);
    return {
      integration: view.name,
      id: view.id,
      connection: row.ref,
      kind: view.kind,
      ...(view.renamed ? { renamed: view.renamed } : {}),
      ...(view.account ? { account: view.account } : {}),
      ...(row.shared ? { several: SEVERAL_WORDS } : {}),
      health: view.health,
      ...(view.paused ? { paused: true } : {}),
      ...heldFacts(view),
      ...(view.asker ? { asks: placeAsksWords(view.asker) } : {}),
      ...(row.connection.about ? { about: row.connection.about } : {}),
      actions: row.connection.actions.map((spec) => {
        const enabled = !row.settings.off?.includes(spec.name);
        return {
          name: spec.name,
          effect: spec.effect,
          rule: integrationRule(this.host.allowed(row, spec, reads), enabled),
          ...(mcpToolDenied(policy, row.connection, spec) ? { denied: DENIED_TOOL_WORDS } : {}),
          description: spec.offers ? `${spec.description} ${spec.offers}` : spec.description,
          input: spec.schema ?? spec.input.toJSONSchema(),
        };
      }),
      ...(row.connection.events?.length
        ? {
            events: row.connection.events.map((spec) => eventShown(view.id, spec)),
          }
        : {}),
    };
  }
}
