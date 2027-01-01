import { Worker } from "node:worker_threads";
import { hostEnv } from "../hostEnv";
import { READ_VOLUME } from "./diskVolumeProbe";
import { DISCOVERY_DONE } from "./diskVolumes";
import type { OwnSpaceRequest } from "./ownSpace";

const port = (
  process as typeof process & {
    parentPort?: {
      once: (event: "message", receive: (message: { data: unknown }) => void) => void;
      postMessage: (message: unknown) => void;
    };
  }
).parentPort;

/** One request for each process: the paths whose volumes to read, or the folders to measure. */
port?.once("message", ({ data }) => {
  if (!Array.isArray(data)) {
    const request = data as OwnSpaceRequest;
    // Loaded only here: it brings the Mac's native calls, which reading a volume never needs.
    void import("./ownSpace")
      .then(({ measureOwnSpace }) =>
        measureOwnSpace(request, (message) => port.postMessage(message)),
      )
      .finally(() => port.postMessage(DISCOVERY_DONE));
    return;
  }
  if (!data.every((path) => typeof path === "string")) return;
  const worker = new Worker(READ_VOLUME, { eval: true, workerData: data, env: hostEnv() });
  worker.on("message", (answer) => port.postMessage(answer));
  worker.once("exit", () => port.postMessage(DISCOVERY_DONE));
});
