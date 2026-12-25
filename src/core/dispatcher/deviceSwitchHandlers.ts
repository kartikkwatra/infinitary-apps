import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { askingView } from "../askedFromAView";
import type { CoreServices } from "../coreServices";
import { setDeviceAbility, setDeviceScheduler } from "../devices/abilityChanges";

type DeviceSwitchHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    "inf:devices:own-name" | "inf:devices:set-ability" | "inf:devices:set-scheduler"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * This computer's own row and the switches on each computer's row in Settings, Devices
 * (docs/devices.md, "What a computer can do"; docs/load-scheduler.md). A switch turned
 * from another computer's window names that window in its Activity line.
 */
export function deviceSwitchHandlers(services: CoreServices): DeviceSwitchHandlers {
  return {
    "inf:devices:own-name": () => {
      const names = services.devices.names.ownNames(services.ownComputerName);
      const awake = services.ownAwakeLine();
      return {
        ...names,
        ...(awake ? { awake } : {}),
        scheduler: services.loadScheduler.isOn(null),
      };
    },
    "inf:devices:set-ability": (deviceId, ability, on) =>
      setDeviceAbility(services, deviceId, ability, on, askingView()),
    "inf:devices:set-scheduler": (computerId, on, startWaiting) =>
      setDeviceScheduler(services, computerId, on, startWaiting === true, askingView()),
  };
}
