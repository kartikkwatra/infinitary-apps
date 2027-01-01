import * as m from "@shared/i18n/messages.generated";
import { HELP_ADDRESS } from "@shared/sitePages";
import type { DataRefusal } from "../storage/dataFolderRefusal";
import type { StartHold } from "./arrivingState";

/**
 * No first mate starts while a move or a takeover is placed on this
 * computer or taken back (docs/devices.md, "The app while a move is
 * placed"): the app says so in a refusal window, and the work service goes
 * on with it.
 */
export class ArrivingHeldError extends Error {
  constructor(readonly here: StartHold) {
    // i18n-exempt: the error's own message, read only in a log; the window reads `refusal`
    super(`No first mate starts while a move is ${here.doing} here.`);
    this.name = "ArrivingHeldError";
  }

  /** Read when the window shows it, in the language the app speaks then. */
  get refusal(): DataRefusal {
    if (this.here.doing === "placing")
      return {
        title: m.devicesArrivingTitle(),
        message: m.devicesArrivingMessage(),
        next: m.devicesArrivingNext(),
      };
    const { held, damaged } = this.here;
    if (damaged)
      return {
        title: m.devicesUndoingDamagedTitle(),
        message: m.devicesUndoingDamagedMessage({ path: damaged }),
        next: m.devicesUndoingDamagedNext({ address: HELP_ADDRESS }),
      };
    return {
      title: m.devicesUndoingTitle(),
      message: m.devicesUndoingMessage(),
      next: held ? m.devicesUndoingHeld({ path: held }) : m.devicesArrivingNext(),
    };
  }
}
