import type { ThisMac } from "@shared/devices";
import { isView } from "../devices/viewWords";

/**
 * Whether the first mate's computer offers the settings menu on a plan's
 * approval and reads what its press carries (docs/task-graph.md, "Settings
 * picked at approval"): always here, and on a view once its home lists the
 * `build-menu` change. Against an older home, which refuses a press that
 * carries settings, the button draws no chevron and approves as it did.
 */
export function homeTakesBuildMenu(mac: ThisMac | null): boolean {
  return !isView(mac) || mac.buildMenu === true;
}
