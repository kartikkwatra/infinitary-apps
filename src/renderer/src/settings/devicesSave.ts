import type { DeviceAbility } from "@shared/deviceAbilities";
import { type DeviceView, type OwnComputerNames, ownNameOf } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { WorkHours } from "@shared/workHours";
import { useCallback, useEffect, useMemo } from "react";
import type { SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

type Edited = Promise<void>;

/** What a row changes on its own computer; each rejects with why it was not made. */
export type ComputerEdits = {
  /** Null goes back to the computer's own name. */
  rename: (name: string | null) => Edited;
  /** Null is any time. */
  setHours: (hours: WorkHours | null) => Edited;
  /** Answers how many runs wait there when turning it off would start them, and null once turned. */
  setScheduler: (on: boolean, startWaiting: boolean) => Promise<number | null>;
};

export type DeviceEdits = {
  of: (deviceId: string) => ComputerEdits;
  /** Answers "last" for the only switch still on, which the row asks to remove the device for. */
  setAbility: (deviceId: string, ability: DeviceAbility, on: boolean) => Promise<"last" | null>;
  /** Takes a device that only controls off the list. */
  drop: (deviceId: string) => Edited;
  removeWhenBack: (deviceId: string) => Edited;
  keep: (deviceId: string) => Edited;
};

type Writes<T> = Pick<ReturnType<typeof useSettingSave<T>>, "send" | "orSay">;

const onOne =
  (deviceId: string, change: (device: DeviceView) => DeviceView): SettingDraw<DeviceView[]> =>
  (devices) =>
    devices.map((device) => (device.id === deviceId ? change(device) : device));

const withHours = <T extends { workHours?: WorkHours | undefined }>(
  { workHours: _, ...rest }: T,
  hours: WorkHours | null,
) => (hours ? { ...rest, workHours: hours } : rest);

/** The scheduler's press: a refusal because runs wait is a question, not a failure. */
async function turnScheduler<T>(
  { send, orSay }: Writes<T>,
  computerId: string | null,
  on: boolean,
  startWaiting: boolean,
  draw: SettingDraw<T>,
): Promise<number | null> {
  const at = `scheduler:${computerId ?? "this"}`;
  const refused: { waiting?: number } = {};
  const made = send(
    async () => {
      const answer = await window.infinitary.devices.setScheduler(computerId, on, startWaiting);
      if (answer.ok) return;
      if (answer.refused === "waiting") refused.waiting = answer.waiting;
      throw new Error(m.settingsDevicesSchedulerUnreadable());
    },
    draw,
    at,
  );
  if (!(await made) && refused.waiting !== undefined) return refused.waiting;
  await orSay(made, at);
  return null;
}

/**
 * The devices on the list with the writer a row's own edits go through.
 * `ownEntry` is the device this window runs on, when it controls another
 * computer's first mate.
 */
export function useDevicesSave(ownEntry: string | undefined) {
  const save = useSettingSave<DeviceView[]>(() => window.infinitary.devices.list());
  const { send, orSay } = save;
  const setAbility = useCallback<DeviceEdits["setAbility"]>(
    async (deviceId, ability, on) => {
      const at = `ability:${ability}:${deviceId}`;
      const refused: { last?: true } = {};
      // A window turning off its own control is cut as the first mate keeps it, before the
      // answer can come back: that lost answer is the change.
      const cutsThisWindow = ability === "control" && !on && deviceId === ownEntry;
      const made = send(
        async () => {
          const answer = await window.infinitary.devices
            .setAbility(deviceId, ability, on)
            .catch((caught: unknown) => {
              if (cutsThisWindow) return { ok: true as const };
              throw caught;
            });
          if (answer.ok) return;
          if (answer.refused === "last") refused.last = true;
          throw new Error(
            answer.refused === "unreadable"
              ? m.settingsDevicesAbilityUnreadable()
              : m.settingsSaveFailed(),
          );
        },
        onOne(deviceId, (device) =>
          device.abilities
            ? {
                ...device,
                abilities: {
                  ...device.abilities,
                  [ability]: { ...device.abilities[ability], on },
                },
              }
            : device,
        ),
        at,
      );
      if (!(await made) && refused.last) return "last";
      await orSay(made, at);
      return null;
    },
    [send, orSay, ownEntry],
  );
  const edits = useMemo<DeviceEdits>(() => {
    const edit = (
      act: string,
      deviceId: string,
      write: () => Promise<unknown>,
      draw: SettingDraw<DeviceView[]>,
    ) => {
      const at = `${act}:${deviceId}`;
      return orSay(send(write, draw, at), at);
    };
    return {
      setAbility,
      of: (deviceId) => ({
        rename: (name) =>
          edit(
            "rename",
            deviceId,
            () => window.infinitary.devices.rename(deviceId, name),
            onOne(deviceId, ({ ownName, ...device }) => {
              const own = ownNameOf({ ...device, ownName });
              return name === null || name === own
                ? { ...device, name: own }
                : { ...device, name, ownName: own };
            }),
          ),
        setHours: (hours) =>
          edit(
            "hours",
            deviceId,
            () => window.infinitary.devices.setHours(deviceId, hours),
            onOne(deviceId, (device) => withHours(device, hours)),
          ),
        setScheduler: (on, startWaiting) =>
          turnScheduler(
            { send, orSay },
            deviceId,
            on,
            startWaiting,
            onOne(deviceId, (device) => ({ ...device, scheduler: on })),
          ),
      }),
      drop: (deviceId) =>
        edit(
          "removal",
          deviceId,
          () => window.infinitary.devices.remove(deviceId),
          (devices) => devices.filter((device) => device.id !== deviceId),
        ),
      removeWhenBack: (deviceId) =>
        edit(
          "removal",
          deviceId,
          () => window.infinitary.devices.remove(deviceId, "when-back"),
          // The home offers to carry a computer's tasks on only while no removal waits for it.
          onOne(deviceId, ({ carriesOn: _, ...device }) => ({ ...device, removal: "when-back" })),
        ),
      keep: (deviceId) =>
        edit(
          "removal",
          deviceId,
          () => window.infinitary.devices.keep(deviceId),
          onOne(deviceId, ({ removal: _, ...device }) => device),
        ),
    };
  }, [send, orSay, setAbility]);
  return { ...save, edits };
}

/**
 * The first mate's own computer: its name, the one chosen for it and what
 * its row edits, read again whenever the list changes. Null until it
 * answers, and on a home too old to answer, which cannot rename: no row
 * offers Rename then.
 */
export function useOwnComputerSave(devices: readonly DeviceView[]): {
  names: OwnComputerNames | null;
  edits: ComputerEdits;
} {
  const { value, refresh, send, orSay } = useSettingSave<OwnComputerNames>(() =>
    window.infinitary.devices.ownName(),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list is the sign to read again.
  useEffect(() => {
    void refresh();
  }, [devices, refresh]);
  const edits = useMemo<ComputerEdits>(
    () => ({
      rename: (name) =>
        orSay(
          send(
            () => window.infinitary.devices.rename("this", name),
            ({ chosen: _, ...own }) =>
              name === null || name === own.name ? own : { ...own, chosen: name },
            "rename",
          ),
          "rename",
        ),
      setHours: (hours) =>
        orSay(
          send(
            () => window.infinitary.devices.setHours("this", hours),
            (own) => withHours(own, hours),
            "hours",
          ),
          "hours",
        ),
      setScheduler: (on, startWaiting) =>
        turnScheduler({ send, orSay }, null, on, startWaiting, (own) => ({
          ...own,
          scheduler: on,
        })),
    }),
    [send, orSay],
  );
  return { names: value, edits };
}
