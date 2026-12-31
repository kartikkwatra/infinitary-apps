import type { DeviceSignIns } from "@shared/signIns";
import { useEffect, useState } from "react";
import type { SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

const NONE: DeviceSignIns[] = [];

/** What a press changes in what one computer said of its sign-ins, drawn over every computer's. */
export const onDevice =
  (
    deviceId: string,
    change: (said: NonNullable<DeviceSignIns["signIns"]>) => NonNullable<DeviceSignIns["signIns"]>,
  ): SettingDraw<DeviceSignIns[]> =>
  (devices) =>
    devices.map((device) =>
      device.deviceId === deviceId && device.signIns
        ? { ...device, signIns: change(device.signIns) }
        : device,
    );

/**
 * What each computer that runs work says of its sign-ins, with the writer its
 * edits go through. The core owns each flow: step events invalidate its whole
 * view, never rebuild it here.
 */
export function useDeviceSignInsSave() {
  const save = useSettingSave(() => window.infinitary.devices.signIns());
  const [shown, setShown] = useState(false);
  const { apply, refresh } = save;
  useEffect(() => {
    let live = true;
    const offDevices = window.infinitary.devices.onSignIns(apply);
    const offStep = window.infinitary.devices.onSignIn(() => void refresh());
    void window.infinitary.devices
      .shown()
      .then(({ shown: offered }) => {
        if (!live) return;
        setShown(offered);
        if (offered) void refresh();
      })
      .catch(() => {});
    return () => {
      live = false;
      offDevices();
      offStep();
    };
  }, [apply, refresh]);
  return { ...save, devices: (shown ? save.value : null) ?? NONE };
}

export function useDeviceSignIns(): DeviceSignIns[] {
  return useDeviceSignInsSave().devices;
}
