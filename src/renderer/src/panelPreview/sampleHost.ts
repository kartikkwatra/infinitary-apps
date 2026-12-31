import { type PanelSamples, sampleIntegration, sampleRead } from "@shared/panelPreview";
import type { StoreValue } from "@shared/personal/contracts";
import type { PersonalStoreResponse } from "@shared/personal/manifest";
import type { PersonalStoreRequest } from "@shared/personal/storeRequest";
import {
  PANEL_BODY_ACTION,
  PANEL_INTEGRATIONS_ACTION,
  type PanelBodySaid,
} from "@shared/plugins/frameDocument";
import {
  PANEL_CARD_ACTIONS,
  PANEL_DRAFT_ACTION,
  PANEL_LINE_PEEK_ACTION,
  PANEL_OPEN_SETTINGS_ACTION,
  PANEL_POINT_ACTIONS,
} from "@shared/plugins/panelActionIds";
import { readCatalog } from "@shared/reads";
import type { FrameControllerDeps } from "../plugins/frames/frameControllerDeps";
import { PANEL_RAIL_ACTIONS } from "../plugins/panelRail";
import { PANEL_SETTINGS_ACTION } from "../plugins/panelSettingChange";
import { PANEL_TASKS_ACTIONS } from "../plugins/panelTasks";
import { ReadExecutor } from "../plugins/reads/executor";

/**
 * What a panel hears while its preview is drawn (docs/listing-share.md, "A panel's pictures"): the
 * made-up answers alone. This page has no preload, so nothing here could ask the app for a real one, and
 * an ask no sample answers is named to the crewmate and never answered from anywhere else: a read, an
 * integration's call and the network are refused, and a stored value reads as one never kept.
 */

type AnyCatalog = ConstructorParameters<typeof ReadExecutor>[1];

/** The catalog's own checks of what a panel asks, with nothing that would send the ask anywhere. */
function checkedNames(): AnyCatalog {
  return Object.fromEntries(
    Object.entries(readCatalog).map(([name, entry]) => [
      name,
      { ...entry, toRequest: (args: unknown) => args, invalidate: {}, held: undefined },
    ]),
  ) as unknown as AnyCatalog;
}

function sampleStore(entries: Record<string, unknown>, missing: Set<string>) {
  const held = new Map(Object.entries(entries) as [string, StoreValue][]);
  // A sample says no time of its own, so each reads as kept when the drawing began.
  const updatedAt = Date.now();
  return async (request: PersonalStoreRequest): Promise<PersonalStoreResponse> => {
    if (request.op === "get") {
      const value = held.get(request.key);
      if (value !== undefined) return { value };
      missing.add(`stored value ${JSON.stringify(request.key)}`);
      return {};
    }
    if (request.op === "list") {
      const { prefix = "" } = request;
      const keys = [...held.keys()].filter((key) => key.startsWith(prefix)).sort();
      if (keys.length === 0) missing.add(`stored values under ${JSON.stringify(prefix)}`);
      return {
        entries: keys.map((key) => ({ key, value: held.get(key) as StoreValue, updatedAt })),
      };
    }
    if (request.op === "set") held.set(request.key, request.value);
    else held.delete(request.key);
    return {};
  };
}

export type SampleHost = {
  deps: FrameControllerDeps;
  actions: readonly string[];
  onAction: (id: string, value: unknown) => Promise<unknown>;
  /** Each ask the samples do not answer, once. */
  unanswered: () => string[];
  /** How many asks were made so far: a page still asking is still drawing. */
  asked: () => number;
};

export function sampleHost(
  samples: PanelSamples,
  onBody: (said: PanelBodySaid) => void,
): SampleHost {
  const missing = new Set<string>();
  let asks = 0;
  const executor = new ReadExecutor(
    {
      read: async (name, args) => {
        asks += 1;
        const sample = sampleRead(samples, name, args);
        if (sample) return sample.answer;
        missing.add(`read ${name} ${JSON.stringify(args ?? {})}`);
        // i18n-exempt: read by the panel's code, as a failed read's own words are
        throw new Error(`no made-up answer for the read "${name}"`);
      },
      onEvent: () => () => {},
      onPush: () => () => {},
    },
    checkedNames(),
  );
  return {
    deps: {
      executor,
      fetch: async ({ alias, request }) => {
        missing.add(`network ${alias} ${request.path}`);
        return {
          ok: false,
          // i18n-exempt: read by the panel's code, as a refused fetch's own words are
          error: { code: "capability_not_granted", message: "a preview reaches no network" },
        };
      },
      store: { request: sampleStore(samples.store, missing), onChange: () => () => {} },
    },
    actions: [
      ...PANEL_CARD_ACTIONS,
      ...PANEL_POINT_ACTIONS,
      ...PANEL_TASKS_ACTIONS,
      ...PANEL_RAIL_ACTIONS,
      PANEL_LINE_PEEK_ACTION,
      PANEL_DRAFT_ACTION,
      PANEL_OPEN_SETTINGS_ACTION,
      PANEL_SETTINGS_ACTION,
      PANEL_INTEGRATIONS_ACTION,
      PANEL_BODY_ACTION,
    ],
    onAction: async (id, value) => {
      asks += 1;
      if (id === PANEL_BODY_ACTION) return onBody(value as PanelBodySaid);
      if (id === PANEL_INTEGRATIONS_ACTION) {
        const { answer, answered, ask } = sampleIntegration(samples, value);
        if (!answered) missing.add(`integration ${ask}`);
        return answer;
      }
      // Nobody presses anything here: a card reaches no stack, and a pointing or a move happens nowhere.
      if (id === "cards.open") return [];
      if (id === "cards.emit") {
        const card = value as { id?: unknown; view?: unknown } | null;
        return String(card?.id ?? card?.view ?? "");
      }
      return id.startsWith("rail.") || id === "cards.close" ? undefined : false;
    },
    unanswered: () => [...missing],
    asked: () => asks,
  };
}
