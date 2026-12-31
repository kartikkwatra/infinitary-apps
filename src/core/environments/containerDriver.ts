import { join } from "node:path";
import type { ContainerRuntime } from "@shared/runsIn";
import {
  ContainerDriver,
  DEFAULT_CPUS,
  DEFAULT_MEMORY_MIB,
  OWNER,
} from "../../../worker-environments/drivers/container/driver.ts";
import { FileLedger, ledgerFolder } from "../../../worker-environments/drivers/container/ledger.ts";
import {
  type Questions,
  RUNTIMES,
  type Runtime,
  type Size,
} from "../../../worker-environments/drivers/container/runtimes.ts";
import { SIZES, Tart } from "../../../worker-environments/drivers/tart/tart.ts";
import type { Platform } from "../../../worker-environments/lib/protocol.ts";
import type { Handlers } from "../../../worker-environments/lib/serve.ts";
import { hostEnv } from "../hostEnv";
import { type Connection, DriverHost } from "./driverHost";

type Program = {
  /** The command on the search path, and the name of its driver's folder of records. */
  command: string;
  /** The folder of the exec face's script, under `worker-environments/drivers`. */
  driver: string;
  /** The guest's system, for a virtual machine. */
  os?: Platform["os"];
  /** What one gets that asks for no size, and the least it starts with. */
  size: { usual: Size; least?: Size };
  runtime: (records: string, questions?: Questions) => Runtime;
};

const inContainers = (command: keyof typeof RUNTIMES): Program => ({
  command,
  driver: "container",
  size: { usual: { cpus: DEFAULT_CPUS, memoryMiB: DEFAULT_MEMORY_MIB } },
  runtime: (_records, questions) => RUNTIMES[command](() => hostEnv(), questions),
});

const inGuests = (os: "linux" | "macos"): Program => ({
  command: "tart",
  driver: "tart",
  os,
  size: SIZES[os],
  runtime: (records, questions) => new Tart(records, OWNER, () => hostEnv(), questions),
});

/** The program and the driver behind each choice of Runs in. Both kinds of guest share Tart's. */
export const PROGRAMS: Readonly<Record<ContainerRuntime, Program>> = {
  docker: inContainers("docker"),
  podman: inContainers("podman"),
  container: inContainers("container"),
  "tart-linux": inGuests("linux"),
  "tart-macos": inGuests("macos"),
};

export type ContainerHostOptions = {
  runtime: ContainerRuntime;
  /** Where the driver keeps its record of each id, shared by its two faces. */
  stateDir: string;
  /** The `worker-environments` folder, outside the app's archive so that a shell can read it. */
  scriptsDir: string;
  owner: string;
  log?: (line: string) => void;
  /** Holds the runtime's questions, which end together (`RUNTIMES`). */
  questions?: Questions;
};

/** A driver's serve face without its process: the same methods, called here. */
export const inProcess = (driver: ContainerDriver) => handled(driver.handlers());

export function handled(handlers: Handlers): Connection {
  return {
    lost: false,
    request: (method, params) => {
      const handler = handlers[method] as (given: typeof params) => Promise<never>;
      return handler(params);
    },
    close: async () => undefined,
  };
}

/**
 * Where a choice's exec face is: its script, and the two words it takes first.
 */
export function execFace(
  runtime: ContainerRuntime,
  { scriptsDir, stateDir }: Pick<ContainerHostOptions, "scriptsDir" | "stateDir">,
): readonly [script: string, command: string, records: string] {
  const { command, driver } = PROGRAMS[runtime];
  return [
    join(scriptsDir, "drivers", driver, "exec.sh"),
    command,
    ledgerFolder(command, { WORKENV_DRIVER_STATE: stateDir }),
  ];
}

/**
 * The container and Tart drivers behind the same host as any other. Their
 * serve face runs in this process, since the packaged app can start no Node
 * program, and their exec face is the shell script each driver itself uses.
 */
export function containerHost(options: ContainerHostOptions): DriverHost {
  const face = execFace(options.runtime, options);
  const folder = face[2];
  const driver = new ContainerDriver(
    PROGRAMS[options.runtime].runtime(folder, options.questions),
    new FileLedger(folder),
  );
  return new DriverHost({
    driver: { command: "/bin/sh", args: face },
    owner: options.owner,
    ...(options.log ? { log: options.log } : {}),
    connect: () => inProcess(driver),
  });
}
