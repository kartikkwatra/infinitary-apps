import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostEnv } from "../hostEnv";
import { type LinuxInstallation, readLinuxInstallation } from "../update/linuxInstall";
import type { LinuxPackage } from "../update/releaseBuilds";
import { findOnPath } from "../userBin";
import type { Launcher } from "./serviceLifecycle";

/** The command a Linux package puts on the search path. */
const LINUX_COMMAND = "infinitary";

/**
 * How this app starts itself again from outside this run (docs/helper.md,
 * "In the background"): what the background starts at each login, and what
 * the command for another user on this computer runs. It must outlive this
 * run and the next update:
 *
 * - a Mac's app and a run from source start this run's own program (with
 *   the checkout's folder);
 * - the Ubuntu, Fedora and Arch packages start the package's launcher,
 *   which keeps Chromium's sandbox on wherever it can start and turns it
 *   off where it cannot, as in a container (docs/linux-packages.md, "The
 *   sandbox"); `program` keeps the program itself, and so does a package
 *   from before the launcher;
 * - an AppImage starts the AppImage file, never the folder its runtime
 *   mounted it at for this run, which only this run's user can enter and
 *   which goes when it ends;
 * - a Nix package starts the command its profile puts on the search path,
 *   never this version's place in the store, which a later update leaves to
 *   be collected; without one, the package's own wrapper there.
 */
export function appLauncher(options: {
  packaged: boolean;
  platform: string;
  execPath: string;
  /** The checkout's folder, which an unpackaged run loads. */
  appDir: string;
  resourcesDir: string;
  env: NodeJS.ProcessEnv;
  onPath?: (name: string) => string | undefined;
  /**
   * Start the program itself, never the package's launcher: for work from
   * another computer and the devices' commands, whose rule refuses a
   * computer without the sandbox (src/core/devices/homeAt.ts, "sandbox-off")
   * rather than run that work there.
   */
  program?: boolean;
}): Launcher {
  if (!options.packaged) return { executable: options.execPath, args: [options.appDir] };
  const own = { executable: options.execPath, args: [] };
  if (options.platform !== "linux") return own;
  const installation = readLinuxInstallation({
    chip: process.arch,
    resourcesDir: options.resourcesDir,
    execPath: options.execPath,
    env: options.env,
  });
  if (installation.package === "appimage" && installation.appImage)
    return { executable: installation.appImage, args: [] };
  if (installation.package !== "nix") {
    const launcher = options.program ? undefined : launcherOf(installation, options.resourcesDir);
    return launcher ? { executable: launcher, args: [] } : own;
  }
  const onPath = options.onPath ?? ((name: string) => findOnPath(name, hostEnv()));
  const profile = onPath(LINUX_COMMAND);
  if (profile && !profile.startsWith("/nix/store/")) return { executable: profile, args: [] };
  // The package's own wrapper, which puts its git on the search path: the
  // store keeps it until this version is collected.
  const wrapper = join(dirname(dirname(dirname(options.execPath))), "bin", LINUX_COMMAND);
  return existsSync(wrapper) ? { executable: wrapper, args: [] } : own;
}

/** The packages that install the launcher (electron-builder.linux.yml, packaging/linux/aur). */
const LAUNCHER_PACKAGES: ReadonlySet<LinuxPackage> = new Set(["deb", "rpm", "arch"]);

/**
 * The Ubuntu, Fedora and Arch packages' launcher (packaging/linux/launcher),
 * the program /usr/bin/infinitary leads to; undefined for any other
 * installation and for a package from before it. The Nix package copies the
 * Ubuntu package's folder, launcher included, but starts through its own
 * wrapper, so that launcher never counts.
 */
export function packageLauncher(options: {
  resourcesDir: string;
  execPath: string;
  env: NodeJS.ProcessEnv;
}): string | undefined {
  return launcherOf(
    readLinuxInstallation({ chip: process.arch, ...options }),
    options.resourcesDir,
  );
}

function launcherOf(installation: LinuxInstallation, resourcesDir: string): string | undefined {
  if (!installation.package || !LAUNCHER_PACKAGES.has(installation.package)) return undefined;
  const launcher = join(resourcesDir, "launcher", LINUX_COMMAND);
  return existsSync(launcher) ? launcher : undefined;
}
