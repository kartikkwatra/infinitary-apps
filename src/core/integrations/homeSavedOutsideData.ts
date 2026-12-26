import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { FirstmateAgent } from "../orchestrator/firstmateAgent";
import { TICK_PERIOD_MS, type Ticker } from "../orchestrator/ticker";
import type { PanelOutsideData } from "../personal/panelOutsideData";
import type { PlacedSessions } from "../placed/placedSessions";
import type { InboxStore } from "../storage/inboxStore";
import type { ScheduleStore } from "../storage/scheduleStore";
import type { SettingsStore } from "../storage/settingsStore";
import type { TaskService } from "../tasks/taskService";
import { FIRSTMATE_READER } from "./outsideReads";
import { SavedOutsideData, type SavedOutsideDataOptions } from "./savedOutsideData";
import type { IntegrationsService } from "./service";

export function startHomeSavedOutsideData({
  paths,
  outsideReads,
  panelOutside,
  tasks,
  integrations,
  claudeLoginFolders,
  settings,
  firstmate,
  supervisor,
  placed,
  setAside,
  scheduleStore,
  inbox,
  ticker,
}: {
  paths: SavedOutsideDataOptions["paths"];
  outsideReads: SavedOutsideDataOptions["reads"];
  panelOutside: PanelOutsideData;
  tasks: Pick<TaskService, "get" | "list">;
  integrations: Pick<IntegrationsService, "kept" | "legacyCalls">;
  claudeLoginFolders: SavedOutsideDataOptions["claudeConfigDirs"];
  settings: Pick<SettingsStore, "getFirstmateClaudeSession" | "getFirstmateSessionFile">;
  firstmate: Pick<FirstmateAgent, "conversationBusy" | "releaseConversation" | "conversationHeld">;
  supervisor: Pick<CrewSupervisor, "sessions">;
  placed: Pick<PlacedSessions, "deleteOutside">;
  setAside: SavedOutsideDataOptions["setAside"];
  scheduleStore: Pick<ScheduleStore, "rewriteRuns">;
  inbox: Pick<InboxStore, "rewritePending">;
  ticker: Pick<Ticker, "now" | "register">;
}): SavedOutsideData {
  // Words from outside go once past their days, or now on the captain's delete or Google's removal
  // (docs/task-retention.md, "Words from outside"); a conversation is rewritten only between turns.
  const savedOutsideData = new SavedOutsideData({
    paths,
    reads: outsideReads,
    panels: panelOutside,
    task: (id) => tasks.get(id),
    tasks: () => tasks.list(),
    kept: () => integrations.kept(),
    legacy: () => integrations.legacyCalls(),
    claudeConfigDirs: claudeLoginFolders,
    firstmateClaudeSessions: () => {
      const current = settings.getFirstmateClaudeSession();
      return current ? [current] : [];
    },
    firstmateSessionFile: () => settings.getFirstmateSessionFile() ?? undefined,
    conversations: {
      busy: (reader) =>
        reader === FIRSTMATE_READER
          ? firstmate.conversationBusy()
          : supervisor.sessions.conversationBusy(reader),
      release: (reader) =>
        reader === FIRSTMATE_READER
          ? firstmate.releaseConversation()
          : supervisor.sessions.releaseConversation(reader),
      held: (reader) =>
        reader === FIRSTMATE_READER
          ? firstmate.conversationHeld()
          : supervisor.sessions.conversationHeld(reader),
    },
    // A crewmate on a computer that runs work: replaced there, by that computer.
    placed: (record, due, files, filesOnly) => placed.deleteOutside(record, due, files, filesOnly),
    runs: { rewrite: (scrub) => scheduleStore.rewriteRuns(scrub) },
    inbox: { rewrite: (scrub) => inbox.rewritePending(scrub) },
    setAside,
    now: ticker.now,
    log: (line) => console.warn(`[infinitary] ${line}`),
  });
  ticker.register("outside-data", TICK_PERIOD_MS, () => savedOutsideData.sweep());
  return savedOutsideData;
}
