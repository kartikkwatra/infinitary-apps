import type { DeviceChip, DeviceSystem } from "@shared/devices";
import { desktopConventions, deviceChipOf, platformProfile } from "@shared/platform";

/** The sole reader of the process's platform; adapters can take an explicit profile in tests. */
export function hostPlatform(): NodeJS.Platform {
  return process.platform;
}

/**
 * The system's own version where Electron reads it (macOS's "27.2.0", not
 * Darwin's kernel number); undefined in plain Node, which has no such reader.
 */
export function hostSystemVersion(): string | undefined {
  return (process as { getSystemVersion?: () => string }).getSystemVersion?.();
}

export function hostPlatformProfile() {
  return platformProfile(hostPlatform());
}

/**
 * The kind of link the app makes to a folder (docs/windows.md, "The
 * installer"). On Windows it is a junction, which a standard account may
 * make: a folder symlink there needs Developer Mode or an administrator.
 * Node reads either back as a symbolic link. Delete one, or a folder that
 * may hold one, with `removeTreeSync` (./removeWhole.ts): Electron's `rmSync`
 * goes through a junction and empties the folder it leads to.
 */
export function folderLinkType(): "junction" | "dir" {
  return hostPlatformProfile().windows ? "junction" : "dir";
}

export function hostDesktop() {
  return desktopConventions(hostPlatform());
}

/**
 * What this device says it is in each hello (docs/devices.md, "What a device
 * is"): its system and chip, each left out where the record has no word for it.
 */
export function thisDeviceSystem(
  platform: string = hostPlatform(),
  arch: string = process.arch,
): { system?: DeviceSystem; chip?: DeviceChip } {
  const system = platformProfile(platform).system;
  const chip = deviceChipOf(arch);
  return { ...(system ? { system } : {}), ...(chip ? { chip } : {}) };
}

/** Windows' own shared app data folder, where it is installed in the usual place. */
export const WINDOWS_PROGRAM_DATA = "C:\\ProgramData";

/**
 * A folder every user of this computer can read and make a folder in, for a
 * thing that must be seen from any account here: `/tmp`, or on Windows,
 * which has none, its shared app data folder. Another account reads what is
 * left in that one by the rights it inherits, since Node sets no mode there.
 */
export function everyUsersFolder(
  platform: NodeJS.Platform = hostPlatform(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform !== "win32") return "/tmp";
  return env.ProgramData || env.ALLUSERSPROFILE || WINDOWS_PROGRAM_DATA;
}
