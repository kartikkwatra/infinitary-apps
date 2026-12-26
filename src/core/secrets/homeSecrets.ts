import { approvesSecretUses, type DeviceView, isControllingComputer } from "@shared/devices";
import type { FmEvent } from "@shared/events";
import { saidLine } from "@shared/i18n/said";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import type { AppPaths } from "../paths";
import type { PlacedSessions } from "../placed/placedSessions";
import type { PageKeys } from "./bringSource";
import { appCommandFolders } from "./commandFolders";
import { SIGNED_SECRET_REMOVALS } from "./fromAWindow";
import { hostSecretsInstall, startSecrets } from "./wiring";

type SecretsOptions = Parameters<typeof startSecrets>[0];

/**
 * The home's Secrets (docs/secrets.md), built once the crew it raises cards
 * through holds the stack, with which paired devices may approve a use.
 */
export function startHomeSecrets({
  host,
  paths,
  placed,
  beforeAct,
  supervisor,
  tasks,
  emit,
  homeName,
  deviceById,
  workDevices,
  devices,
  broadcastEvent,
  alwaysOff,
  pageKeys,
}: {
  host: Pick<HostCapabilities, "secrets" | "app">;
  paths: Pick<AppPaths, "userData" | "worktreesDir">;
  placed: Pick<PlacedSessions, "copyFolder">;
  beforeAct: SecretsOptions["beforeUse"];
  supervisor: SecretsOptions["supervisor"];
  tasks: SecretsOptions["tasks"];
  emit: CoreEventSink;
  homeName: () => string;
  deviceById: (id: string) => DeviceView | undefined;
  workDevices: HomeDevices["work"];
  devices: HomeDevices["pairing"];
  broadcastEvent: (event: FmEvent) => void;
  /** The home's own policy turns Always allowed off (`SecretsSettingsOptions.alwaysOff`). */
  alwaysOff: () => boolean;
  pageKeys: () => PageKeys | undefined;
}) {
  const approvingComputer = (id: string) => {
    const device = deviceById(id);
    return !!device && isControllingComputer(device) && approvesSecretUses(device);
  };
  const { secrets, secretBrings } = startSecrets({
    host: host.secrets,
    install: hostSecretsInstall(host.app),
    userData: paths.userData,
    worktreesDir: paths.worktreesDir,
    commandFolders: appCommandFolders(host.app),
    placedCopyFolder: (computer, task) => placed.copyFolder(computer, task),
    beforeUse: beforeAct,
    alwaysOff,
    pageKeys,
    supervisor,
    tasks,
    emit,
    homeName,
    computerName: (device) => deviceById(device)?.name,
    approvingComputer,
    approvingMac: (id) =>
      workDevices.viewSupports(id, SIGNED_SECRET_REMOVALS) && approvingComputer(id),
    approves: (id) => {
      const device = devices.list().find((listed) => listed.id === id);
      return !device || approvesSecretUses(device);
    },
    controller: (id) => {
      const device = deviceById(id);
      return !!device && isControllingComputer(device) && device.abilities?.control.on !== false;
    },
    note: (line) => broadcastEvent({ type: "firstmate_note", ...saidLine(line), tone: "info" }),
  });
  workDevices.onViewDevice(() => emit("inf:secrets:changed", {}));
  return { secrets, secretBrings };
}
