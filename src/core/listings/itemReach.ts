import type { ItemReach, ShareItem } from "@shared/listingShare";
import { manifestCapabilities, personalManifestSchema } from "@shared/personal/manifest";
import { consentSummary } from "@shared/plugins/manifest";

/**
 * What an item's own manifests ask for, and what one state of it asks for
 * beyond another (docs/listing-share.md, "Bringing changes in"): read from
 * the files, so the card says it whatever the crewmate wrote.
 */

/** One text file of an item, or undefined where it has none. */
type Read = (path: string) => string | undefined;

const NOTHING: ItemReach = { reads: [], views: [], integrations: [], moves: false, actions: [] };

const parsed = (text: string | undefined): unknown => {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
};

/** A panel's reach, or that of every panel in a runbook, together. */
export function reachOf(kind: ShareItem["kind"], read: Read): ItemReach {
  if (kind === "panel") return panelReach(read("manifest.json"));
  const { panels } = (parsed(read("runbook.json")) ?? {}) as { panels?: unknown };
  const folders = Array.isArray(panels) ? panels.map(String) : [];
  return folders
    .map((folder) => panelReach(read(`${folder}/manifest.json`)))
    .reduce(together, NOTHING);
}

function panelReach(text: string | undefined): ItemReach {
  const manifest = personalManifestSchema.safeParse(parsed(text));
  if (!manifest.success) return NOTHING;
  try {
    const { storageBytes: _kept, ...reach } = consentSummary(manifestCapabilities(manifest.data));
    return reach;
  } catch {
    return NOTHING;
  }
}

const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];

const together = (a: ItemReach, b: ItemReach): ItemReach => ({
  reads: union(a.reads, b.reads),
  views: union(a.views, b.views),
  integrations: [...a.integrations, ...b.integrations],
  moves: a.moves || b.moves,
  actions: union(a.actions, b.actions),
});

/** What `now` asks for that `was` did not, or undefined for nothing. */
export function moreReach(was: ItemReach, now: ItemReach): ItemReach | undefined {
  const beyond = (all: readonly string[] = [], held: readonly string[] = []) =>
    all.filter((one) => !held.includes(one));
  const integrations = now.integrations.flatMap((use) => {
    const held = was.integrations.filter((one) => one.integration === use.integration);
    const actions = beyond(
      use.actions,
      held.flatMap((one) => one.actions ?? []),
    );
    const events = beyond(
      use.events,
      held.flatMap((one) => one.events ?? []),
    );
    return actions.length > 0 || events.length > 0 ? [{ ...use, actions, events }] : [];
  });
  const more = {
    reads: beyond(now.reads, was.reads),
    views: beyond(now.views, was.views),
    integrations,
    moves: now.moves && !was.moves,
    actions: beyond(now.actions, was.actions),
  };
  const { reads, views, moves, actions } = more;
  return moves || [reads, views, integrations, actions].some((one) => one.length > 0)
    ? more
    : undefined;
}
