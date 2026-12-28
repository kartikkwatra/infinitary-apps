import type { SignInsNow } from "../computers/computers";
import type { DeviceSignIns } from "../devices/deviceSignIns";
import type { HostCapabilities } from "../host";
import { HomeImages, type HomeImagesOptions } from "../image/homeImages";
import type { AppPaths } from "../paths";
import type { AccountVault } from "../pi/accountVault";
import type { PlacedSessions } from "../placed/placedSessions";
import type { QuotaService } from "../quota/quotaService";
import type { HomeRouting } from "../routing/homeRouting";
import { openHomeWebSearch } from "../search/openHomeWebSearch";
import type { SessionBinder } from "../session/binding";
import type { SessionFactories } from "../session/session";
import { grokVideoStandIns, type StandIns } from "../standIns";
import type { SettingsStore } from "../storage/settingsStore";
import { HomeVideos, type HomeVideosOptions } from "../video/homeVideos";
import { VideoRequests } from "../video/videoRequests";

/**
 * The tools the home serves its crew on the person's own accounts and keys:
 * web search, pictures and short videos.
 */
export function openHomeCrewTools({
  host,
  paths,
  standIns,
  integrationKeys,
  settings,
  vault,
  sessionFactories,
  crewBinder,
  homeRouting,
  quota,
  placed,
  deviceSignIns,
  recordUsage,
}: {
  host: Pick<HostCapabilities, "app" | "mediaProbe">;
  paths: Pick<AppPaths, "userData">;
  standIns: StandIns;
  integrationKeys: Parameters<typeof openHomeWebSearch>[0]["keys"];
  settings: Pick<SettingsStore, "getImageGeneration" | "getVideoGeneration"> &
    Parameters<typeof openHomeWebSearch>[0]["settings"];
  vault: Pick<AccountVault, "list">;
  sessionFactories: SessionFactories;
  crewBinder: Pick<SessionBinder, "bindAccount">;
  homeRouting: Pick<HomeRouting, "accounts" | "routableModels" | "slots">;
  quota: Pick<QuotaService, "latestModels">;
  placed: Pick<PlacedSessions, "served">;
  deviceSignIns: Pick<DeviceSignIns, "deviceIds">;
  recordUsage: HomeImagesOptions["recordUsage"] &
    HomeVideosOptions["recordUsage"] &
    Parameters<typeof openHomeWebSearch>[0]["recordUsage"];
}) {
  const { routableModels, slots } = homeRouting;
  // The search services the person adds with their own keys and the routed search (docs/web-search.md).
  const { webSearchKeys, webSearch } = openHomeWebSearch({
    keys: integrationKeys,
    settings,
    packaged: host.app.packaged,
    accounts: (providerId) => vault.list(providerId),
    sessions: sessionFactories,
    bindAccount: (accountId, providerId) => crewBinder.bindAccount(accountId, providerId),
    selectAccount: (taskId, providerId) => homeRouting.accounts.selectForSpawn(taskId, providerId),
    availableModels: () => routableModels(),
    catalog: () => quota.latestModels()?.models ?? [],
    // A task on a computer that runs work searches with a model its sign-ins serve.
    poolThere: async (deviceId, taskId) => {
      const pool = await placed.served(deviceId, false, taskId);
      return { available: slots.routable(pool.available).models, catalog: pool.catalog };
    },
    recordUsage,
  });
  // The crew's pictures from a Codex plan or Grok subscription, from the Image generation
  // list (docs/image-generation.md), reading each computer's accounts through the port once
  // `attachSignIns` hands it over.
  let crewSignIns: (machineId: string) => SignInsNow | null = () => null;
  const images = new HomeImages({
    choice: () => settings.getImageGeneration(),
    signIns: (machineId) => crewSignIns(machineId),
    workComputers: () => deviceSignIns.deviceIds(),
    sessions: sessionFactories,
    bindAccount: (accountId, providerId) => crewBinder.bindAccount(accountId, providerId),
    availableModels: () => routableModels(),
    catalog: () => quota.latestModels()?.models ?? [],
    recordUsage,
  });
  // Its videos from a Grok subscription, from the Video generation list (docs/video-generation.md).
  const videos = new HomeVideos({
    choice: () => settings.getVideoGeneration(),
    signIns: (machineId) => crewSignIns(machineId),
    workComputers: () => deviceSignIns.deviceIds(),
    bindAccount: (accountId, providerId) => crewBinder.bindAccount(accountId, providerId),
    requests: new VideoRequests(paths.userData),
    probe: host.mediaProbe,
    ...grokVideoStandIns(standIns),
    recordUsage,
  });
  return {
    webSearchKeys,
    webSearch,
    images,
    videos,
    attachSignIns(signIns: (machineId: string) => SignInsNow | null): void {
      crewSignIns = signIns;
    },
  };
}
