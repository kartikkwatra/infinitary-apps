import { FACT_GAP } from "@shared/factGap";
import { AUTOMATIC_COMPUTER, AUTOMATIC_WORD } from "@shared/placement";
import { type RepoView, runsHereOnly } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { runsInLabel } from "@shared/runsInWords";
import { type DeviceSignIns, signInPlace, wordedPlace } from "@shared/signIns";
import { type KeyboardEventHandler, useEffect, useState } from "react";
import "./devices.css";
import { awayWord, type DeviceView, deviceTakesWork } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { useFirstMatePlace } from "../devices/useFirstMatePlace";

/**
 * A project's Runs on (design skill `components/devices/RunsOn`;
 * docs/helper.md, "Runs on"): where its next task starts, this Mac, a
 * computer that runs work or a cloud sandbox. Settings -> Projects draws it
 * only where there is such a place to choose.
 */

/**
 * The computers that run work, as the home last heard each, or null where
 * the first mate offers no Devices. Follows every change the home pushes.
 */
export function useWorkComputers(): DeviceSignIns[] | null {
  const [computers, setComputers] = useState<DeviceSignIns[] | null>(null);
  const [noWork, setNoWork] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    let shown = false;
    void window.infinitary.devices
      .shown()
      .then(({ shown: offered }) => {
        if (!live || !offered) return;
        shown = true;
        void window.infinitary.devices.signIns().then((next) => live && setComputers(next));
        void window.infinitary.devices
          .list()
          .then((next) => live && setNoWork(noWorkOf(next)))
          .catch(() => {});
      })
      .catch(() => {});
    const off = window.infinitary.devices.onSignIns((next) => {
      if (shown) setComputers(next);
    });
    const offDevices = window.infinitary.devices.onDevices((next) => setNoWork(noWorkOf(next)));
    return () => {
      live = false;
      off();
      offDevices();
    };
  }, []);
  // A computer whose Can take work is off is offered for no new task
  // (docs/devices.md, "What a computer can do"); the one a project names stays as its own option.
  return computers && computers.filter((computer) => !noWork.has(computer.deviceId));
}

function noWorkOf(devices: readonly DeviceView[]): ReadonlySet<string> {
  return new Set(devices.filter((device) => !deviceTakesWork(device)).map((device) => device.id));
}

/** Why a computer cannot take work now, after a middle dot, or nothing. */
function notNow(computer: DeviceSignIns): string {
  if (computer.updating) return `${FACT_GAP}${awayWord(false, true, computer.restarting)}`;
  if (!(computer.reach === "in-reach"))
    return `${FACT_GAP}${awayWord(computer.reach === "connecting")}`;
  if (computer.signIns && computer.signIns.accounts.length === 0)
    return `${FACT_GAP}${m.settingsRunsOnNoSignIns()}`;
  return "";
}

/** The row's place words live with the row's other words, which the phone runs too. */
export { runsOnWhere } from "./projectsWords";

/** The control in the Runs on row: one select, or "This Mac" as text where only this Mac can run it. */
export function RunsOnControl({
  repo,
  computers,
  cloud,
  onKeyDown,
  onChoose,
}: {
  repo: RepoView;
  computers: readonly DeviceSignIns[];
  /** Whether the first mate's computer offers cloud sandboxes. */
  cloud: boolean;
  onKeyDown?: KeyboardEventHandler | undefined;
  onChoose: (deviceId: string | null) => void;
}) {
  const place = useFirstMatePlace();
  if (runsHereOnly(repo))
    return <span style={{ fontSize: "var(--text-sm)", color: "var(--fg-3)" }}>{place.This}</span>;
  const macs = computers.filter((computer) => !computer.onThisMac);
  const users = computers.filter((computer) => computer.onThisMac);
  const gone =
    repo.runsOn &&
    repo.runsOn !== AUTOMATIC_COMPUTER &&
    repo.runsOn !== CLOUD &&
    !computers.some((computer) => computer.deviceId === repo.runsOn);
  const option = (computer: DeviceSignIns) => (
    <option key={computer.deviceId} value={computer.deviceId}>
      {wordedPlace(signInPlace(computer)).label}
      {notNow(computer)}
    </option>
  );
  return (
    <select
      aria-label={m.settingsRunsOnLabel()}
      className="fm-runs-on"
      data-runs-on=""
      value={repo.runsOn ?? ""}
      onKeyDown={onKeyDown}
      onChange={(event) => onChoose(event.target.value || null)}
    >
      {(computers.length > 0 || repo.runsOn === AUTOMATIC_COMPUTER) && (
        <option value={AUTOMATIC_COMPUTER}>{AUTOMATIC_WORD}</option>
      )}
      <option value="">{place.This}</option>
      {macs.length > 0 && (
        <optgroup label={m.settingsRunsOnYourComputers()}>{macs.map(option)}</optgroup>
      )}
      {users.length > 0 && (
        <optgroup label={m.settingsRunsOnAnotherUser()}>{users.map(option)}</optgroup>
      )}
      {(cloud || repo.runsOn === CLOUD) && <option value={CLOUD}>{runsInLabel(CLOUD)}</option>}
      {gone && repo.runsOn && <option value={repo.runsOn}>{m.settingsRunsOnRemoved()}</option>}
    </select>
  );
}

export function runsOnDescription(repo: RepoView): string {
  if (repo.runsOn === CLOUD) return m.settingsProjectsRunsInCloudNote();
  if (repo.runsOn === AUTOMATIC_COMPUTER) return m.settingsRunsOnAutomaticDescription();
  return runsHereOnly(repo) ?? m.settingsRunsOnDescription();
}
