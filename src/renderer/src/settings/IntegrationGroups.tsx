import * as m from "@shared/i18n/messages.generated";
import type {
  IntegrationActionView,
  IntegrationEffect,
  IntegrationView,
} from "@shared/integrations";
import { Fragment, type ReactNode, useId, useState } from "react";
import { Button, Input } from "../design";
import { ruleWords } from "./IntegrationRule";

/**
 * An open connection's actions under one line per effect they have
 * (docs/integrations.md, "Group rules"): Reads, Changes and Sends, each
 * with its count and one button that sets every action of the group the
 * place does not mark destructive. A group of one draws as that action,
 * with its group's standing Always allowed on a line under it.
 * Only a home that takes the group press sends `groupRules`; without it the
 * actions draw one per line as before.
 */

const ORDER: readonly IntegrationEffect[] = ["reads", "changes", "sends"];

/**
 * Past this many actions a connection's groups start folded: about two
 * screens of action lines, where reaching the Changes line otherwise meant
 * scrolling past every read. Below it every group starts open, as the
 * actions drew before. The find field shows whenever a group line holds
 * several actions, whatever the count.
 */
export const ACTIONS_SHOWN_OPEN = 40;

/** What a group's one button shows: every action it sets allowed, none, or how many. */
export type GroupState = {
  rule: "allow" | "ask" | "mixed";
  allowed: number;
  count: number;
};

/**
 * A group's rule over the actions its press sets that are on: an action
 * turned Off keeps its rule but shows Off, and one marked destructive keeps
 * its own rule, so neither makes the line read Mixed.
 */
export function groupState(actions: readonly IntegrationActionView[]): GroupState {
  const set = actions.filter((action) => !action.destructive && action.enabled);
  const allowed = set.filter((action) => action.rule === "allow").length;
  const rule = allowed === 0 ? "ask" : allowed === set.length ? "allow" : "mixed";
  return { rule, allowed, count: set.length };
}

const GROUP_WORDS: Record<IntegrationEffect, () => string> = {
  reads: () => m.settingsIntegrationsGroupReads(),
  changes: () => m.settingsIntegrationsGroupChanges(),
  sends: () => m.settingsIntegrationsGroupSends(),
};

/**
 * The group's standing rule is Always allowed, so a tool the server adds
 * takes it, whatever the group's actions read now; a send's group never is.
 */
function standsAllowed(integration: IntegrationView, effect: IntegrationEffect): boolean {
  return effect !== "sends" && integration.groupRules?.includes(effect) === true;
}

function addedLater(integration: IntegrationView): string {
  return m.settingsIntegrationsGroupAddedLater({ rule: ruleWords("allow", integration.asker) });
}

function matches(action: IntegrationActionView, find: string): boolean {
  const words = find.trim().toLowerCase();
  return (
    words === "" ||
    action.label.toLowerCase().includes(words) ||
    action.name.toLowerCase().includes(words)
  );
}

export function GroupedActions({
  integration,
  renderAction,
  onGroupRule,
}: {
  integration: IntegrationView & {
    groupRules: NonNullable<IntegrationView["groupRules"]>;
  };
  renderAction: (action: IntegrationActionView) => ReactNode;
  onGroupRule: (effect: IntegrationEffect, allowed: boolean) => void;
}) {
  const many = integration.actions.length > ACTIONS_SHOWN_OPEN;
  const [open, setOpen] = useState<ReadonlySet<IntegrationEffect>>(() =>
    many ? new Set() : new Set(ORDER),
  );
  const [find, setFind] = useState("");
  const findId = useId();
  const groups = ORDER.map((effect) => ({
    effect,
    actions: integration.actions.filter((action) => action.effect === effect),
  })).filter((group) => group.actions.length > 0);
  const findable = groups.some((group) => group.actions.length > 1);
  const finding = findable && find.trim() !== "";
  const shown = finding ? integration.actions.filter((action) => matches(action, find)) : [];
  return (
    <>
      {findable && (
        <li className="fm-integrations-find" data-integration-find={integration.id}>
          <label className="fm-integrations-find-label" htmlFor={findId}>
            {m.settingsIntegrationsFind()}
          </label>
          <Input
            id={findId}
            value={find}
            placeholder={m.settingsIntegrationsFindPlaceholder()}
            onChange={(event) => setFind(event.target.value)}
          />
        </li>
      )}
      {groups.map(({ effect, actions }) => {
        const visible = finding ? actions.filter((action) => matches(action, find)) : actions;
        if (actions.length === 1)
          return visible.map((action) => (
            <Fragment key={action.name}>
              {renderAction(action)}
              {standsAllowed(integration, effect) && (
                <li
                  className="fm-integrations-added-later-line"
                  data-integration-group-added-later={effect}
                >
                  {addedLater(integration)}
                </li>
              )}
            </Fragment>
          ));
        const isOpen = finding ? visible.length > 0 : open.has(effect);
        return (
          <Fragment key={effect}>
            <GroupLine
              integration={integration}
              effect={effect}
              actions={actions}
              open={isOpen}
              onToggle={() =>
                setOpen((now) => {
                  const next = new Set(now);
                  if (next.has(effect)) next.delete(effect);
                  else next.add(effect);
                  return next;
                })
              }
              onGroupRule={onGroupRule}
            />
            {isOpen &&
              visible.map((action) => (
                <Fragment key={action.name}>{renderAction(action)}</Fragment>
              ))}
          </Fragment>
        );
      })}
      {finding && shown.length === 0 && (
        <li className="fm-integrations-find-none" data-integration-find-none={integration.id}>
          {m.settingsIntegrationsFindNone()}
        </li>
      )}
    </>
  );
}

/**
 * A group's line: its name and count, which fold and open its actions,
 * the standing rule a tool the server adds takes when it is Always allowed,
 * and its one rule button.
 */
function GroupLine({
  integration,
  effect,
  actions,
  open,
  onToggle,
  onGroupRule,
}: {
  integration: IntegrationView;
  effect: IntegrationEffect;
  actions: readonly IntegrationActionView[];
  open: boolean;
  onToggle: () => void;
  onGroupRule: (effect: IntegrationEffect, allowed: boolean) => void;
}) {
  const state = groupState(actions);
  const destructive = actions.filter((action) => action.destructive).length;
  const standing = standsAllowed(integration, effect);
  const name = GROUP_WORDS[effect]();
  const sends = effect === "sends";
  const words =
    state.rule === "mixed"
      ? m.settingsIntegrationsGroupMixed({
          allowed: String(state.allowed),
          count: String(state.count),
        })
      : ruleWords(state.rule, integration.asker);
  // A send reaches other people, so its group's press only ever asks.
  const allowed = sends ? false : state.rule !== "allow";
  const pressable = state.count > 0 && (!sends || state.rule !== "ask");
  const note =
    destructive === actions.length
      ? m.settingsIntegrationsGroupAllDestructive()
      : state.count === 0
        ? m.settingsIntegrationsGroupNoneOn()
        : sends
          ? m.settingsIntegrationsGroupNoteSends()
          : m.settingsIntegrationsGroupNote();
  return (
    <li className="fm-integrations-group" data-integration-group={effect}>
      <button
        type="button"
        className="fm-integrations-group-toggle"
        data-integration-group-toggle={effect}
        aria-expanded={open}
        onClick={onToggle}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ transform: open ? "none" : "rotate(-90deg)" }}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span className="fm-integrations-group-name">{name}</span>
        <span className="fm-integrations-group-count">
          {m.settingsIntegrationsActionCount({ count: actions.length })}
        </span>
        {standing && (
          <span
            className="fm-integrations-group-added-later"
            data-integration-group-added-later={effect}
          >
            {addedLater(integration)}
          </span>
        )}
        {destructive > 0 && (
          <span
            className="fm-integrations-group-destructive"
            data-integration-group-destructive={destructive}
          >
            {m.settingsIntegrationsGroupDestructive({ count: destructive })}
          </span>
        )}
      </button>
      <span />
      <Button
        variant="ghost"
        size="sm"
        className="fm-forges-state fm-integration-rule"
        data-integration-group-rule={state.rule}
        aria-label={m.settingsIntegrationsGroupRuleLabel({
          group: name,
          rule: words,
        })}
        off={!pressable}
        note={note}
        onClick={() => onGroupRule(effect, allowed)}
      >
        {words}
      </Button>
      <span />
    </li>
  );
}
