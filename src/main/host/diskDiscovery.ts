import { hostEnv } from "@core/hostEnv";
import { DiscoveryProbes, type DiskDiscovery, threadDiscovery } from "@core/placed/diskVolumes";
import { utilityProcess } from "electron";
import { stopsWithoutWaiting } from "./stopWithoutWaiting";

/**
 * One killable process reads every path the reader has not placed on a volume yet; folders that
 * each answered before are read again on a kept thread, so a recheck at rest starts no process and
 * no thread. The same entry measures what tasks' folders hold, in a process of its own.
 */
export function diskDiscovery(entry: string): DiskDiscovery {
  const start = (
    request: unknown,
    message: (message: unknown) => void,
    exited: () => void,
  ): (() => void) => {
    const probe = stopsWithoutWaiting(
      utilityProcess.fork(entry, [], {
        // i18n-exempt: System process name, not app interface text.
        serviceName: "Infinitary Disk Discovery",
        stdio: "ignore",
        env: hostEnv(),
      }),
    );
    probe.on("message", message);
    probe.once("exit", exited);
    probe.once("spawn", () => probe.postMessage(request));
    return () => probe.kill();
  };
  return Object.assign(new DiscoveryProbes(start).discover, {
    recheck: threadDiscovery(),
    ownSpace: start,
  });
}
