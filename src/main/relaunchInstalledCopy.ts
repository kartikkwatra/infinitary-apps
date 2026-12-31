import type { spawn } from "node:child_process";
import { personEnv } from "@core/hostEnv";
import { startAppImageAfterExit } from "./appImageRestart";

export type RelaunchChoice = "appimage" | "electron" | "held";

/**
 * Starts this copy again. On Linux an AppImage path is started from this
 * process once this process has ended. Any other path uses Electron's
 * relaunch. An isolated run starts nothing: its starter starts it again.
 * The new copy gets the person's own environment, since it hands what it
 * starts with to the person's terminals.
 */
export function relaunchInstalledCopy(options: {
  platform: NodeJS.Platform;
  isolated: boolean;
  execPath?: string;
  args: readonly string[];
  pid: number;
  electronRelaunch: (execPath: string | undefined, args: readonly string[]) => void;
  spawnImpl?: typeof spawn;
}): RelaunchChoice {
  if (options.isolated) return "held";
  if (options.platform === "linux" && options.execPath) {
    startAppImageAfterExit({
      target: options.execPath,
      args: options.args,
      env: personEnv(),
      pid: options.pid,
      spawnImpl: options.spawnImpl,
    });
    return "appimage";
  }
  options.electronRelaunch(options.execPath, options.args);
  return "electron";
}
