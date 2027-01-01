import { homeFollowersOf } from "@shared/homeFollowers";
import type { HomeUpdate } from "@shared/homeUpdate";
import type { ThisMac } from "@shared/thisMac";
import type { UpdateChannel } from "@shared/update";
import { useEffect } from "react";
import { create } from "zustand";
import { isView, type ViewMac } from "../devices/viewWords";

/**
 * The first mate's computer's update as a window that controls it reads it
 * (docs/view.md, "Updating the first mate's computer"): one store, so the
 * row in Settings → General, the top-right notice and the Check for updates
 * command and menu item read and press the same thing.
 */
type State = {
  update: HomeUpdate | null;
  /** A pressed Check for updates is reading on that computer. */
  checking: boolean;
  /** The last pressed check did not reach that computer's release source. */
  checkFailed: boolean;
  /** The notice's Update was pressed: the row in Settings, once drawn, reads again and asks first. */
  armPending: boolean;
};

export const useHomeUpdateState = create<State>(() => ({
  update: null,
  checking: false,
  checkFailed: false,
  armPending: false,
}));

/**
 * The window controls a first mate's computer that leads updates from here
 * (`home-update-check`): its update notice, Check for updates and the app
 * menu's Check for Updates act on that computer, never on this one.
 */
export function homeLeads(thisMac: ThisMac | null): thisMac is ViewMac {
  return isView(thisMac) && thisMac.homeUpdates === true && thisMac.homeUpdateChecks === true;
}

/** The notice's Update: the row in Settings asks first, as its own Update does. */
export function askHomeUpdate(): void {
  useHomeUpdateState.setState({ armPending: true });
}

let reading = 0;
let pressed: Promise<void> | null = null;

/** The source answered after `before`, the last answer known then. */
const answeredSince = (update: HomeUpdate | null, before: number | undefined): boolean =>
  update?.checkedAt !== undefined && (before === undefined || update.checkedAt > before);

/** Keeps a reading; one whose source answered since ends what a failed check said. */
function keep(update: HomeUpdate): void {
  useHomeUpdateState.setState((state) => ({
    update,
    ...(answeredSince(update, state.update?.checkedAt) ? { checkFailed: false } : {}),
  }));
}

/** Reads that computer's update; an unanswered read keeps what was known and answers null. */
export async function readHomeUpdate(): Promise<HomeUpdate | null> {
  const own = ++reading;
  try {
    const update = await window.infinitary.update.home.status();
    if (own === reading) keep(update);
    return update;
  } catch {
    return null;
  }
}

/** Reads again whenever the Devices list says a following computer moved on, for as long as the caller is drawn. */
export function useFollowersMoving(): void {
  useEffect(() => {
    let before: string | null = null;
    return window.infinitary.devices.onDevices((devices) => {
      const followers = JSON.stringify(homeFollowersOf(devices));
      if (followers === before) return;
      before = followers;
      void readHomeUpdate();
    });
  }, []);
}

/**
 * Restart and Try again on this computer's own row and notice: its own
 * Update and restart, which on a window that controls another gets that
 * computer's exact version (`ownInstallUnderHome`). Asked here rather than of
 * the home, which refuses a window that may only read across a version split.
 */
export async function installHomeVersion(): Promise<void> {
  await window.infinitary.update.install().catch(() => {});
  await readHomeUpdate();
}

/** Keeps the answer to a press, such as Update or a check: newer than any read still out, which is dropped. */
export function heardHomeUpdate(update: HomeUpdate): void {
  reading++;
  keep(update);
}

/**
 * Check for updates on that computer: it reads its release source now, and a
 * second press joins the check already reading. A check whose answer is no
 * newer than the one before, or that is not answered, failed: the known
 * update stays offered.
 */
export function checkHomeUpdate(): Promise<void> {
  if (pressed) return pressed;
  const before = useHomeUpdateState.getState().update?.checkedAt;
  useHomeUpdateState.setState({ checking: true, checkFailed: false });
  pressed = (async () => {
    try {
      heardHomeUpdate(await window.infinitary.update.home.check());
    } catch {
      // Unanswered: what was known stays, and the line below says the check failed.
    } finally {
      pressed = null;
      // An unanswered check may still have reached the source, as a reading since then says.
      useHomeUpdateState.setState((state) => ({
        checking: false,
        checkFailed: !answeredSince(state.update, before),
      }));
    }
  })();
  return pressed;
}

/** Sets that computer's update channel, which every computer follows. */
export async function setHomeChannel(channel: UpdateChannel): Promise<HomeUpdate> {
  reading++;
  const update = await window.infinitary.update.home.setChannel(channel);
  heardHomeUpdate(update);
  return update;
}
