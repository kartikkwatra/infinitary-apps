import type { DeviceView } from "@shared/devices";
import { wordedDeviceLabel } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { StandbyReady, StandbyView, StandbyViews } from "@shared/standby";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../design";
import { useHereAs } from "../devices/useFirstMatePlace";
import { sinceWhen } from "../devices/viewWords";
import { LookForSpace, ReachTried } from "./HomeMove";
import { pendingWhile } from "./PressedButton";
import { SignInsThere } from "./SignInsThere";
import { useSettingSave } from "./useSettingSave";

const NO_COPIES: StandbyViews = { standbys: [] };

/**
 * Keeping a copy of the first mate on other computers (design skill
 * `components/devices/DevicesTab`, "Keeping a copy"): where each copy
 * stands, and a second home that answers with this one's number, as the
 * first mate pushes them, with the writer that starts and stops a copy.
 */
export function useStandbySave() {
  const save = useSettingSave<StandbyViews>(() => window.infinitary.devices.standby.list());
  const { apply, refresh, save: write, send, orSay } = save;
  useEffect(() => {
    const standby = window.infinitary?.devices?.standby;
    if (!standby) return;
    const stop = standby.onViews(apply);
    void refresh();
    return stop;
  }, [apply, refresh]);
  const keep = useCallback(
    (deviceId: string, on: boolean): Promise<void> => {
      const { standby } = window.infinitary.devices;
      const name = async () => {
        const answer = await standby.name(deviceId, on);
        if (!answer.ok) throw new Error(answer.text);
      };
      // How a new copy stands is the home's to say, so its switch works until the list says it.
      const start = async () => {
        await name();
        return standby.list();
      };
      const without = (views: StandbyViews): StandbyViews => ({
        ...views,
        standbys: views.standbys.filter((view) => view.deviceId !== deviceId),
      });
      return orSay(
        on ? write(start, undefined, deviceId) : send(name, without, deviceId),
        deviceId,
      );
    },
    [write, send, orSay],
  );
  return {
    views: save.value ?? NO_COPIES,
    saved: save.saved ?? NO_COPIES,
    asked: save.working,
    keep,
  };
}

export function StandbyLine({ view, now }: { view: StandbyView; now: number }) {
  const count =
    view.state === "copying" && view.total && view.done !== undefined
      ? `${Math.min(100, Math.floor((view.done / view.total) * 100))}%`
      : null;
  const text =
    view.state === "copying"
      ? m.settingsDevicesStandbyCopying()
      : view.state === "in-sync"
        ? m.settingsDevicesStandbyInSync()
        : view.state === "catching-up"
          ? m.settingsDevicesStandbyCatchingUp({ count: view.behind ?? 0 })
          : view.state === "needs-update"
            ? m.settingsDevicesStandbyNeedsUpdate()
            : view.copyAt === null
              ? m.settingsDevicesStandbyAwayNone()
              : m.settingsDevicesStandbyAway({ time: sinceWhen(view.copyAt, now) });
  return (
    <span
      className="fm-devices-version"
      data-standby={view.state}
      data-tone={view.state === "needs-update" ? "warn" : undefined}
    >
      {text}
      {count && <span className="fm-devices-move-count">{count}</span>}
    </span>
  );
}

/**
 * The Ready to take over list under a computer's row (design skill
 * `components/devices/DevicesTab`, "Keeping a copy"): the copy's own line,
 * then each gap a move there would show, with Stop keeping a copy and Close.
 */
export function StandbyQuestion({
  device,
  view,
  onStop,
  onClose,
}: {
  device: DeviceView;
  /** Its copy's line, so the list is read again once its secrets moved. */
  view?: StandbyView | undefined;
  /** Stops keeping it; rejects with why not. */
  onStop: () => Promise<void>;
  onClose: () => void;
}) {
  const here = useHereAs();
  const label = wordedDeviceLabel(device);
  const [ready, setReady] = useState<StandbyReady | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState<"secrets" | "stop" | null>(null);
  const secrets = view?.secrets;
  // The list is read again when the copy's own state or its secrets move, so
  // a line read while a change was on its way does not stay.
  const copyState = view?.state;
  useEffect(() => {
    let current = true;
    // Once the computer answered, its own line says where its secrets stand.
    if (secrets !== "asking") setSaid(null);
    void copyState;
    window.infinitary.devices.standby
      .ready(device.id)
      .then((answer) => {
        if (current) setReady(answer);
      })
      .catch(() => {
        if (current) setProblem(m.settingsDevicesMoveCouldNot({ device: label }));
      });
    return () => {
      current = false;
    };
  }, [device.id, label, secrets, copyState]);
  const keepSecrets = () => {
    setProblem(null);
    setAsking("secrets");
    void window.infinitary.devices.standby
      .keepSecrets(device.id)
      .then((answer) => {
        if (answer.ok) setSaid(answer.text);
        else setProblem(answer.text);
      })
      .catch(() => setProblem(m.settingsDevicesMoveCouldNot({ device: label })))
      .finally(() => setAsking(null));
  };
  const stop = () => {
    setProblem(null);
    setAsking("stop");
    onStop().then(onClose, (caught: unknown) => {
      setAsking(null);
      setProblem(
        caught instanceof Error ? caught.message : m.settingsDevicesMoveCouldNot({ device: label }),
      );
    });
  };
  return (
    <div className="fm-devices-aside" data-standby-ready={device.id}>
      <div className="fm-devices-question">
        {m.settingsDevicesStandbyQuestion({ device: label })}
      </div>
      <div className="fm-devices-aside-say">{m.settingsDevicesStandbySay({ device: label })}</div>
      {ready === null && !problem ? (
        <div className="fm-devices-aside-say" role="status">
          {m.settingsDevicesMoveChecking({ device: label })}
        </div>
      ) : ready ? (
        <ul className="fm-devices-move-gaps" data-standby-gaps="">
          {ready.gaps.map((gap) => (
            <li key={gap.id} data-level={gap.level} data-tone={gap.tone} data-gap={gap.id}>
              {here(gap.text)}
              <ReachTried gap={gap} />
              <LookForSpace deviceId={device.id} label={label} gap={gap} />
              {gap.id === "secrets" && gap.level === "blocks" && secrets !== "asking" && (
                <div className="fm-devices-aside-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    {...pendingWhile(asking === "secrets")}
                    onClick={keepSecrets}
                  >
                    {m.settingsDevicesStandbyKeepSecrets()}
                  </Button>
                </div>
              )}
              {gap.id === "sign-ins" && gap.level === "blocks" && ready.missing && (
                <SignInsThere deviceId={device.id} missing={ready.missing} />
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {said && !problem && (
        <div className="fm-devices-aside-say" role="status">
          {here(said)}
        </div>
      )}
      {problem && (
        <div className="fm-devices-aside-say" data-tone="warn" role="alert">
          {here(problem)}
        </div>
      )}
      <div className="fm-devices-aside-actions">
        <Button variant="ghost" size="sm" {...pendingWhile(asking === "stop")} onClick={stop}>
          {m.settingsDevicesStandbyStop()}
        </Button>
        <Button variant="ghost" size="sm" autoFocus onClick={onClose}>
          {m.settingsDevicesStandbyClose()}
        </Button>
      </div>
    </div>
  );
}
