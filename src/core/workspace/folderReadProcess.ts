import type { FolderReadReply, FolderReadRequest } from "./folderReads";
import { isFolderReadKind, READS_HERE } from "./folderReadsHere";

/**
 * The process the app's folder reads run in (./folderReads.ts), so one macOS
 * holds behind its privacy question holds this process, which the app kills,
 * and never the app's own exit. The same file runs under Electron's
 * `utilityProcess` in the app and under a plain `fork` in tests, so it
 * speaks to whichever parent port it was given.
 */

type Port = {
  send: (message: FolderReadReply) => void;
  listen: (listener: (message: unknown) => void) => void;
};

function parentPort(): Port {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    return {
      send: (message) => electronPort.postMessage(message),
      listen: (listener) => electronPort.on("message", (event) => listener(event.data)),
    };
  }
  if (process.send) {
    const send = process.send.bind(process);
    return {
      send: (message) => {
        send(message);
      },
      listen: (listener) => process.on("message", listener),
    };
  }
  throw new Error("the folder read process has no parent to answer");
}

const port = parentPort();

port.listen((message) => {
  const request = message as Partial<FolderReadRequest> | null;
  if (typeof request?.id !== "number" || !isFolderReadKind(request.kind)) return;
  if (!Array.isArray(request.args) || !request.args.every((arg) => typeof arg === "string")) return;
  const { id, kind, args } = request;
  const read = READS_HERE[kind] as (...args: string[]) => Promise<unknown>;
  void read(...(args as string[])).then((answer) => port.send({ id, answer }));
});
