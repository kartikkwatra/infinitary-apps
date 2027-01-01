import { join } from "node:path";
import type { HostChildProcess, HostChildSpawner } from "@core/host";
import { hostEnv } from "@core/hostEnv";
import { readFoldersApart } from "@core/workspace/folderReads";
import { utilityProcess } from "electron";
import { stopsWithoutWaiting } from "./stopWithoutWaiting";

/**
 * The app's folder reads run in a utility process from now on
 * (src/core/workspace/folderReads.ts), from the built `folderReadProcess`
 * entry. The packaged app's run-as-node fuse is off, so Node's own `fork`
 * would start the whole app.
 */
export function readFoldersInUtilityProcess(mainDir: string): void {
  readFoldersApart(folderReadSpawner(join(mainDir, "folderReadProcess.js")));
}

function folderReadSpawner(entryPath: string): HostChildSpawner {
  return {
    spawn: (): HostChildProcess => {
      // A grace of 0: it only reads, so nothing is left half done, and the app's exit runs no
      // timer to send a later SIGKILL.
      const child = stopsWithoutWaiting(
        utilityProcess.fork(entryPath, [], {
          // i18n-exempt: System process name, not app interface text.
          serviceName: "Infinitary Folder Reads",
          stdio: "ignore",
          env: hostEnv(),
        }),
        0,
      );
      let exited = false;
      const exitListeners: ((code: number | null) => void)[] = [];
      child.once("exit", (code) => {
        exited = true;
        for (const listener of exitListeners) listener(code);
      });
      return {
        get pid() {
          return child.pid;
        },
        postMessage: (message) => {
          if (!exited) child.postMessage(message);
        },
        onMessage: (listener) => child.on("message", listener),
        onExit: (listener) => {
          exitListeners.push(listener);
        },
        kill: () => {
          if (!exited) child.kill();
        },
      };
    },
  };
}
