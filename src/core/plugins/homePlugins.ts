import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { FmEvent } from "@shared/events";
import { BUILTIN_SURFACES } from "@shared/surfaces";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { Ticker } from "../orchestrator/ticker";
import type { AppPaths } from "../paths";
import { bindPanelRemoval, type PanelRemovalParts } from "../personal/panelRemoval";
import type { PersonalExtensions } from "../personal/personalExtensions";
import type { PersonalStore } from "../personal/personalStore";
import type { ShellPreferencesService } from "../preferences/shellPreferences";
import { PROJECT_PANEL_CONSENT, type ProjectPanels } from "../projectFiles/projectPanels";
import {
  PROJECT_RUNBOOK_CONSENT,
  type ProjectRunbookCards,
  type ProjectRunbooks,
} from "../projectFiles/projectRunbooks";
import type { Runbooks } from "../runbooks/runbooks";
import { ListingIndex } from "./listingIndex";
import { PluginInstaller } from "./pluginInstaller";
import type { PluginRecords } from "./pluginRecords";

/**
 * Reconcile staged installs before exposing the installer and binding removal
 * to the same workspace, plugin and runbook owners.
 */
export async function startHomePlugins({
  pluginRecords,
  runbooks,
  projectRunbooks,
  projectPanels,
  paths,
  personalStore,
  supervisor,
  broadcastEvent,
  personal,
  preferences,
  tasks,
  ticker,
  listingsUrl,
}: {
  pluginRecords: PluginRecords;
  runbooks: Runbooks;
  /** Runbooks from a project's own folder, whose add card is the host's as an added runbook's is. */
  projectRunbooks?: Pick<ProjectRunbooks, "bindCards" | "add" | "decline">;
  /** Panels from a project's own folder, whose add card is the host's as an added panel's is. */
  projectPanels?: Pick<ProjectPanels, "bindCards" | "add" | "decline">;
  paths: AppPaths;
  personalStore: PersonalStore;
  supervisor: Pick<CrewSupervisor, "cards" | "hostOps">;
  broadcastEvent: (event: FmEvent) => void;
  personal: Pick<
    PersonalExtensions,
    | "refresh"
    | "hasOwnFolder"
    | "offPanel"
    | "snapshot"
    | "remove"
    | "forgetPressed"
    | "forgetSlicePresses"
  >;
  preferences: Pick<ShellPreferencesService, "get" | "clearPanel">;
  tasks: PanelRemovalParts["tasks"];
  ticker: Pick<Ticker, "register" | "now">;
  /** The stand-in public list an unpackaged run names (`StandIns.listingsUrl`). */
  listingsUrl?: string;
}) {
  const listings = new ListingIndex({
    file: paths.listingsFile,
    ...(listingsUrl ? { url: listingsUrl } : {}),
    now: ticker.now,
  });
  // Install by talking (Phase A, A2a): the installer stages a plugin and
  // asks on the host's consent card; the supervisor routes the captain's
  // click on it (a host effect only his click on the card's controls runs).
  const pluginInstaller = new PluginInstaller({
    records: pluginRecords,
    listings,
    ...(pluginRecords.policy ? { policy: pluginRecords.policy } : {}),
    runbooks,
    pluginsDir: paths.pluginsDir,
    stagingDir: paths.pluginsStagingDir,
    checkCacheDir: join(paths.pluginsStagingDir, ".check"),
    store: personalStore,
    cards: {
      raise: (card) => supervisor.cards.hostCards.raiseHostCard(card),
      withdraw: (id, reason) => supervisor.cards.hostCards.withdrawHostCard(id, reason),
      has: (id) => supervisor.cards.has(id),
    },
    broadcast: (event) => broadcastEvent(event),
    refresh: () => personal.refresh(),
    offPanel: (id) => personal.offPanel(id, "installed"),
    hasOwnPanel: (id) => personal.hasOwnFolder(id),
    forgetPresses: (which) => personal.forgetSlicePresses(which),
    // An added plugin may not take the id of an app panel or of one of the
    // captain's own, whether or not the switch has them mounted right now.
    reservedIds: async () => [
      ...BUILTIN_SURFACES.map((surface) => surface.id),
      ...runbooks
        .list()
        .filter((book) => book.path)
        .map((book) => book.id),
      ...(await readdir(paths.personalWorkspaceDir, { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    ],
    panelsOn: () => preferences.get().panels.enabled,
    log: (message) => console.warn(`[infinitary] ${message}`),
  });
  const projectCards: ProjectRunbookCards = {
    raise: (card) => supervisor.cards.hostCards.raiseHostCard(card),
    withdraw: (id, reason) => supervisor.cards.hostCards.withdrawHostCard(id, reason),
    line: (text) => broadcastEvent({ type: "personalized", text }),
  };
  projectRunbooks?.bindCards(projectCards);
  projectPanels?.bindCards(projectCards);
  supervisor.hostOps.setPluginConsent({
    add: (id) => {
      // A project runbook's card names its id and the commit it showed (docs/runbooks.md, "From a project").
      if (projectRunbooks && id.startsWith(PROJECT_RUNBOOK_CONSENT)) {
        void projectRunbooks.add(id);
        return;
      }
      // A project panel's card names its switch's id and the commit it showed (docs/project-files.md, "Panels").
      if (projectPanels && id.startsWith(PROJECT_PANEL_CONSENT)) {
        void projectPanels.add(id);
        return;
      }
      void pluginInstaller.add(id).catch((error: unknown) => {
        broadcastEvent({
          type: "firstmate_note",
          text: `Could not add the panel "${id}": ${error instanceof Error ? error.message : String(error)}`,
        });
      });
    },
    decline: (id) =>
      projectRunbooks && id.startsWith(PROJECT_RUNBOOK_CONSENT)
        ? projectRunbooks.decline(id)
        : projectPanels && id.startsWith(PROJECT_PANEL_CONSENT)
          ? projectPanels.decline(id)
          : void pluginInstaller.decline(id),
  });
  await pluginInstaller.reconcile();
  // Hourly, so a computer that slept or was offline reads within the hour; the reader itself asks once a day.
  void listings.refreshDaily();
  ticker.register("listed-items", 60 * 60 * 1000, () => listings.refreshDaily());
  return {
    listings,
    pluginInstaller,
    removeRunbook: (id: string) =>
      pluginInstaller.install({ source: "path", spec: id, action: "remove" }),
    removePanel: bindPanelRemoval({
      personal,
      pluginInstaller,
      preferences,
      broadcastEvent,
      tasks,
      runbooks,
    }),
  };
}
