import type {
  IntegrationActionView,
  IntegrationEffect,
  IntegrationPlacesView,
  IntegrationsView,
  IntegrationView,
} from "@shared/integrations";
import { useCallback, useState } from "react";
import type { SettingDraw } from "./settingSave";

/** The inbox's switch, and the button that makes its short name's link. */
export const INBOX_AT = "inbox";
export const INBOX_LINK_AT = "inbox-link";

/** Every refusal standing for one row (`rowAt`), whichever writer or ask it came from, each said once. */
export function rowErrors(
  id: string,
  ...all: (Readonly<Record<string, string>> | undefined)[]
): string[] {
  const words = all.flatMap((errors) =>
    Object.entries(errors ?? {}).flatMap(([at, said]) => (at.startsWith(`${id}\n`) ? [said] : [])),
  );
  return [...new Set(words)];
}

export const drawRow =
  (id: string, change: (row: IntegrationView) => IntegrationView): SettingDraw<IntegrationsView> =>
  (view) => ({
    ...view,
    integrations: view.integrations.map((row) => (row.id === id ? change(row) : row)),
  });

const drawActions = (
  id: string,
  sets: (action: IntegrationActionView) => boolean,
  change: Partial<IntegrationActionView>,
) =>
  drawRow(id, (row) => ({
    ...row,
    actions: row.actions.map((action) => (sets(action) ? { ...action, ...change } : action)),
  }));

const ruleOf = (allowed: boolean) => ({ rule: allowed ? ("allow" as const) : ("ask" as const) });

export const drawRule = (id: string, name: string, allowed: boolean) =>
  drawActions(id, (action) => action.name === name, ruleOf(allowed));

/** Turning an action on or off ends its Always allowed, so on again it asks. */
export const drawEnabled = (id: string, name: string, enabled: boolean) =>
  drawActions(id, (action) => action.name === name && action.enabled !== enabled, {
    enabled,
    rule: "ask",
  });

/** The effects whose standing rule is Always allowed once a group press is made; a send's never is. */
function standing(
  rules: IntegrationView["groupRules"],
  effect: IntegrationEffect,
  allowed: boolean,
): IntegrationView["groupRules"] {
  if (!rules || effect === "sends") return rules;
  if (!allowed) return rules.filter((one) => one !== effect);
  return rules.includes(effect) ? rules : [...rules, effect];
}

/** A group's press sets every action of its effect the place does not mark destructive, and the standing rule. */
export const drawGroupRule = (id: string, effect: IntegrationEffect, allowed: boolean) =>
  drawRow(id, (row) => ({
    ...row,
    groupRules: standing(row.groupRules, effect, allowed),
    actions: row.actions.map((action) =>
      action.effect === effect && !action.destructive ? { ...action, ...ruleOf(allowed) } : action,
    ),
  }));

export const drawPaused = (id: string, paused: boolean) =>
  drawRow(id, (row) => ({ ...row, paused }));

export const drawUseOn = (id: string, projects: string[] | null) =>
  drawRow(id, (row) => ({ ...row, useOn: projects ?? undefined, useOnUnread: undefined }));

export const drawYou = (id: string, member: string) =>
  drawRow(id, (row) =>
    row.discord?.team
      ? { ...row, discord: { ...row.discord, team: { ...row.discord.team, you: member } } }
      : row,
  );

export const drawRemoved =
  (id: string): SettingDraw<IntegrationsView> =>
  (view) => ({ ...view, integrations: view.integrations.filter((row) => row.id !== id) });

export const drawNotNow: SettingDraw<IntegrationsView> = (view) => ({
  ...view,
  otherAccount: undefined,
});

export const drawForgotten =
  (id: string, action: string, scope: string): SettingDraw<IntegrationPlacesView> =>
  (view) => ({
    ...view,
    places: view.places.filter(
      (place) => place.integration !== id || place.action !== action || place.scope !== scope,
    ),
  });

/**
 * Asks only a connection's own place can answer - a check, a key it is asked
 * with, a sign-in - kept out of the rows' ordered writer, since one can take
 * long and no other change waits for it. Each is sent at the press, names its
 * place in `working` until the answer, and leaves its refusal there.
 */
export function useIntegrationAsks() {
  const [working, setWorking] = useState<readonly string[]>([]);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const say = useCallback(
    (at: string, words: string | null) =>
      setErrors(({ [at]: _said, ...rest }) => (words === null ? rest : { ...rest, [at]: words })),
    [],
  );
  const ask = useCallback(
    async (at: string, run: () => Promise<unknown>) => {
      say(at, null);
      setWorking((now) => [...now, at]);
      try {
        await run();
      } catch (caught) {
        say(at, caught instanceof Error ? caught.message : String(caught));
      } finally {
        setWorking((now) => now.filter((_, index) => index !== now.indexOf(at)));
      }
    },
    [say],
  );
  return { working, errors, ask, say };
}
