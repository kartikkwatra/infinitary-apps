import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_EFFECT_WORDS,
  INTEGRATIONS_MCP_WORDS,
  type IntegrationActionView,
  type IntegrationEffect,
  type IntegrationPlacesView,
  type IntegrationView,
} from "@shared/integrations";
import { memo, useRef, useState } from "react";
import { Badge, Switch } from "../design";
import { integrationEventLabel } from "./automationParts";
import { GroupedActions } from "./IntegrationGroups";
import { ActionPlaceKept, ActionPlaces, DirectionYeses, TaskYeses } from "./IntegrationPlaces";
import { ActionRule, AskerLine } from "./IntegrationRule";

/**
 * An open row's actions: what each does, its rule, and its switch; then
 * what it can tell - an MCP server's "A resource changed" - which a rule
 * in Automation listens to.
 */
export function IntegrationActions({
  integration,
  places,
  onForget,
  onAction,
  onRule,
  onGroupRule,
}: {
  integration: IntegrationView;
  places: IntegrationPlacesView;
  onForget: (action: string, scope: string) => void;
  onAction: (name: string, enabled: boolean) => void;
  onRule: (name: string, allowed: boolean) => void;
  onGroupRule: (effect: IntegrationEffect, allowed: boolean) => void;
}) {
  // The same three functions on every draw, calling the newest ones given, so
  // an action whose line did not change is not drawn again.
  const given = useRef({ onForget, onAction, onRule });
  given.current = { onForget, onAction, onRule };
  const [calls] = useState(() => ({
    onForget: (action: string, scope: string) => given.current.onForget(action, scope),
    onAction: (name: string, enabled: boolean) => given.current.onAction(name, enabled),
    onRule: (name: string, allowed: boolean) => given.current.onRule(name, allowed),
  }));
  const asker = integration.asker;
  const groupRules = integration.groupRules;
  const line = (action: IntegrationActionView) => (
    <IntegrationActionLine
      key={action.name}
      action={action}
      asker={asker}
      places={places.places.filter(
        (place) => place.integration === integration.id && place.action === action.name,
      )}
      {...calls}
    />
  );
  return (
    <>
      <AskerLine integration={integration} />
      <ul
        className="fm-integrations-actions"
        aria-label={m.settingsIntegrationsActionsLabel({ name: integration.name })}
        data-integration-actions={integration.id}
      >
        {groupRules ? (
          <GroupedActions
            integration={{ ...integration, groupRules }}
            renderAction={line}
            onGroupRule={onGroupRule}
          />
        ) : (
          integration.actions.map(line)
        )}
        {integration.events?.map((event) => (
          <li key={`event-${event.name}`} data-integration-event={event.name}>
            <span className="fm-integrations-action-label">
              {integrationEventLabel(integration, event)}
            </span>
            <Badge tone="outline">{INTEGRATIONS_MCP_WORDS.events}</Badge>
            <span />
            <span />
          </li>
        ))}
      </ul>
      <TaskYeses integration={integration} tasks={places.tasks} />
      {integration.actions.some((action) => action.name === "write") &&
      (integration.kind === "github" || integration.host) ? (
        <DirectionYeses directions={places.directions} />
      ) : null}
    </>
  );
}

type ActionLineProps = {
  action: IntegrationActionView;
  asker: string | undefined;
  places: IntegrationPlacesView["places"];
  onForget: (action: string, scope: string) => void;
  onAction: (name: string, enabled: boolean) => void;
  onRule: (name: string, allowed: boolean) => void;
};

/**
 * Every view the core sends is new objects, so a line compares what it
 * shows: on a server of hundreds of actions, drawing every line again for
 * each change held the window's thread over 50 ms.
 */
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameLine = (a: ActionLineProps, b: ActionLineProps) =>
  a.asker === b.asker &&
  a.onForget === b.onForget &&
  a.onAction === b.onAction &&
  a.onRule === b.onRule &&
  sameJson(a.action, b.action) &&
  sameJson(a.places, b.places);

/** One action's line - its label, effect, rule and switch - and the places under it. */
const IntegrationActionLine = memo(function IntegrationActionLine({
  action,
  asker,
  places,
  onForget,
  onAction,
  onRule,
}: ActionLineProps) {
  return (
    <>
      <li data-integration-action={action.name}>
        <span className="fm-integrations-action-label">
          {action.label}
          {action.destructive && (
            <span
              className="fm-integrations-action-destructive"
              data-integration-action-destructive={action.name}
            >
              <Badge tone="danger">{m.settingsIntegrationsDestructive()}</Badge>
            </span>
          )}
          {action.blocked && (
            <span
              className="fm-integrations-action-blocked"
              data-integration-action-blocked={action.name}
            >
              {m.integrationsMcpBlocked()}
            </span>
          )}
        </span>
        <Badge tone="outline">{INTEGRATION_EFFECT_WORDS[action.effect]}</Badge>
        <ActionRule action={action} asker={asker} onRule={onRule} />
        <Switch
          checked={action.enabled}
          aria-label={`${action.label} on`}
          onChange={(enabled) => onAction(action.name, enabled)}
        />
      </li>
      <ActionPlaceKept action={action} asker={asker} />
      <ActionPlaces action={action.name} places={places} onForget={onForget} />
    </>
  );
}, sameLine);
