import type { CoreServices } from "../coreServices";
import type { CoreHandlers } from "./catalogDispatch";

export function deviceReachHandlers(
  services: Pick<
    CoreServices,
    "devices" | "ownComputerName" | "nearbyMacs" | "privacyWatch" | "tasks"
  >,
): Pick<
  CoreHandlers,
  | "inf:devices:nearby"
  | "inf:devices:addresses"
  | "inf:devices:address:set"
  | "inf:devices:added-address:remove"
  | "inf:devices:added-address:add"
  | "inf:devices:mac-prompt"
  | "inf:devices:stop-command"
> {
  return {
    // Macs nearby while "By its address" is open (docs/devices.md, "Macs nearby").
    "inf:devices:nearby": (watching) => services.nearbyMacs.ask(watching),
    // Devices reads where devices find this computer: a Linux home looks at
    // its firewall again first (docs/devices.md, "A home's firewall").
    "inf:devices:addresses": () => services.devices.addressesAfterLook(),
    "inf:devices:address:set": (address) => services.devices.setAddress(address),
    "inf:devices:added-address:remove": (address) => services.devices.removeAddedAddress(address),
    // The dispatcher handles this before dispatch, where the paired window is known.
    "inf:devices:added-address:add": () => {
      throw new Error("Only a paired window gives an address.");
    },
    "inf:devices:mac-prompt": async (taskId) => {
      const computer = services.devices.names.own() ?? services.ownComputerName;
      if (!taskId) return (await services.nearbyMacs.needsPermission()) ? { computer } : null;
      const token = services.privacyWatch?.waitingOn(taskId);
      return token && services.tasks.get(taskId)?.status === "active" ? { computer, token } : null;
    },
    "inf:devices:stop-command": (taskId, token) =>
      services.privacyWatch?.stopCommand(taskId, token) ?? false,
  };
}
