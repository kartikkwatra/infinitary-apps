import { type ComputerSize, GIB } from "@core/browser/browserLimit";

/**
 * How many panel mounts the window holds at once, sized from this computer
 * as task browsers are (`docs/ui-plugins.md`, "The frame realm").
 */

/**
 * Memory budgeted per open panel mount, in MiB. Each mount is a frame and
 * renderer process of its own carrying the panel library and whatever the
 * panel draws, so a mount on ordinary content fits in 256 MiB; four mounts
 * per GB gives 64 on a 16 GB computer and 128 on 32 GB.
 */
const PANEL_MOUNT_MEMORY_BUDGET = 256;
const PANEL_MOUNTS_FLOOR = 32;
const PANEL_MOUNTS_CEILING = 256;

/**
 * Whole GB rounded to the nearest, since Linux reports a little less than
 * is installed (a 16 GB machine reads about 15.6), then one mount per
 * 256 MiB, from 32 up to 256. An unreadable reading (NaN) falls to the
 * floor, so both rails still hold a full arrangement and every panel can
 * draw.
 */
export function panelMountLimit(size: ComputerSize): number {
  const gib = Math.round(size.memoryBytes / GIB);
  // 1 GiB is 1024 MiB, so the number of 256 MiB mounts is gib * 4.
  const byMemory = gib * (1024 / PANEL_MOUNT_MEMORY_BUDGET);
  const limit = Math.min(byMemory, PANEL_MOUNTS_CEILING);
  return limit >= PANEL_MOUNTS_FLOOR ? limit : PANEL_MOUNTS_FLOOR;
}
