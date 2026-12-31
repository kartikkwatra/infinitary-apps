import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Duplex } from "node:stream";
import {
  CLOUD,
  CONTAINER_RUNTIMES,
  type ContainerRuntime,
  type EnvironmentKind,
  isGuest,
  RUNTIME_NAMES,
  type RuntimeFact,
} from "@shared/runsIn";
import type { Account } from "../../../worker-environments/drivers/cloud/driver.ts";
import { Questions } from "../../../worker-environments/drivers/container/runtimes.ts";
import { carryServices } from "../../../worker-environments/lib/carry.ts";
import type { Exec, ExecValues } from "../../../worker-environments/lib/client.ts";
import { type Start, scriptInside } from "../../../worker-environments/lib/files.ts";
import {
  type Environment,
  EnvironmentError,
  providerFailed,
} from "../../../worker-environments/lib/protocol.ts";
import type { SaidPart } from "../../shared/i18n/said";
import type { AnswerReading, InsideLoopback } from "../browser/pageAnswers";
import { environmentGitRoute } from "../hostEnv";
import { KeyedTurns } from "../keyedTurns";
import type { TaskLoad } from "../placed/loadLine";
import { hostPlatform } from "../platform";
import type { LeftoverSweep } from "../tasks/leftoverPrograms";
import {
  enterInside,
  forgetInside,
  type InsideCopy,
  submodulesInside,
  takeOverInside,
} from "../workspace/insideCopy";
import { syncTaskClone, withCloneTurn } from "../workspace/taskClone";
import { UnsupportedWork } from "../workspace/workMove";
import { pathExists } from "../workspace/worktreeLink";
import type { CloudHosts, Hosts } from "./cloudDriver";
import type { MachineHooks } from "./cloudMachines";
import { containerHost, execFace, PROGRAMS } from "./containerDriver";
import { type ContainerRoom, holdRoom } from "./containerRoom";
import { dialInside } from "./dialInside";
import type { DriverHost, HostSpec } from "./driverHost";
import { newEnvironmentId, taskOfEnvironment } from "./environmentId";
import { gitCarrier } from "./gitCarrier";
import { projectBase } from "./projectBase";
import { RELAY_MISSING, RelayInside } from "./relayInside";
import { runtimeFact, runtimeRefusal } from "./runtimeFacts";
import { TaskFiles } from "./taskFiles";

/** What holds an environment: a container runtime of this computer, or one account at a cloud provider. */
type At = { runtime: ContainerRuntime } | { runtime: typeof CLOUD; connection: string };

/** What the app keeps of a task's environment, beside its other files and outside every folder shared with it. */
type Kept = At & {
  id: string;
  spec: HostSpec;
  /** The working copy and these folders are inside, and count there. Until it is written, those on this computer do. */
  entered?: { kept: readonly string[]; lent: readonly string[] };
  /**
   * All that a reading carries came here, and no command ran in it since
   * (`#rest`). What none carries was asked then too, while the machine still
   * ran; `true` alone says that this has no answer.
   */
  home?: true | Uncarried;
};
/** What a move off it needs to know of its working copy: the submodules to check out here, or why the work must stay. */
type Uncarried = { submodules?: string[]; stays?: string };
const KEPT_FILE = "environment.json";
/** The same record of a cloud sandbox its task has left, until it is deleted. */
const LEFT_FILE = "environment-left.json";
/** Which bytes of the task's files both sides have (`TaskFiles`). */
const CROSSED_FILE = "environment-files.json";

const RELAY_READY_MS = 15_000;
const RELAY_AGAIN_MS = 1_000;
/** As long as the same question of this computer's own loopback, and the start of the program that asks it. */
const PROBE_MS = 5_000;

/** What crosses into a command's variables, when the caller has it. Never a key, a sign-in or a path. */
const CROSSES = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_EDITOR",
  "GIT_TERMINAL_PROMPT",
  "GIT_CONFIG_PARAMETERS",
  "CARGO_NET_GIT_FETCH_WITH_CLI",
] as const;

// i18n-exempt: said to the first mate and an agent beside a failure's kind and field
const WORDS = {
  windows:
    "A container cannot hold a Windows computer's folders at their own paths, so its projects run in a working copy or on another computer",
  noCloud: "Only the first mate's computer runs work at a cloud provider, since it holds the key",
  gone: "This task's container or virtual machine is gone",
  sandboxGone:
    "its cloud sandbox is gone, and work it held since the last turn ended may be lost with it",
  leaving:
    "the person is disconnecting the account this sandbox runs in, so its work is on its way home",
  closed: "This task has closed",
  noRelay:
    "The image has neither perl nor BusyBox's nc, and git inside needs one of them to reach the code host",
  noGitRoute: "Infinitary's git endpoint is not open",
  noClone:
    "This task has no working copy of its own to put inside its container or virtual machine",
};

export type TaskEnvironmentsOptions = {
  /** The app's own folder for the driver's record, one for each profile. */
  stateDir: string;
  /** The `worker-environments` folder, outside the app's archive so that a shell can read it. */
  scriptsDir: string;
  /** This app profile, so that two of them on one computer never touch each other's containers. */
  owner: string;
  /** A task's own folder on this computer. Nothing directly in it is shared. */
  folderOf: (taskId: string) => string;
  /** Whether the task's commands run in a container, as its own record says, whether or not one is open. */
  runsInside: (taskId: string) => boolean;
  /** The computer's line of heavy runs, which counts each container once; none where it has no line. */
  load?: (taskId: string) => Pick<TaskLoad, "claim"> | undefined;
  /** Asks this computer for the reading a waiting container's place needs (`holdRoom`). */
  reading?: () => void;
  log?: (line: string) => void;
  /** Keeps every copy inside that can be, though the runtime could share it (`StandIns.copyInside`). */
  copyInside?: boolean;
  /** Holds the questions to a runtime; one of its own unless given. */
  questions?: Questions;
  /** Stands in for a container's driver host in a test. */
  hostOf?: (runtime: ContainerRuntime) => DriverHost;
  /** The person's accounts at cloud providers, on the first mate's computer, which holds the keys. */
  cloud?: EnvironmentClouds;
};

/** The accounts at cloud providers a person connected, each named by its connection (`cloudSandboxes`). */
export type EnvironmentClouds = {
  connections(): string[];
  /** The ways into one's machines, or none once the person removed it. */
  hosts(connection: string, hooks: MachineHooks): CloudHosts | undefined;
  /** As the person knows it, or nothing once they removed it. */
  name(connection: string): string | undefined;
  /** The one a task with no sandbox starts in. It throws the reason when none takes it. */
  choose(taskId: string): string;
  /** Why a task's commands cannot run now, in the sandbox it has or in a new one; undefined when they can. */
  refusal(taskId: string, at?: { connection: string; id: string }): SaidPart | undefined;
};

/** The tasks whose work could not be brought home, so nothing of where it is was given up. */
export class TasksStay extends Error {
  constructor(readonly tasks: readonly string[]) {
    // i18n-exempt: a log line; its caller words the refusal
    super(`the work of ${tasks.join(", ")} did not come home`);
  }
}

export type OpenTask = {
  taskId: string;
  runtime: EnvironmentKind;
  /** Its clone, where every command starts. */
  cwd: string;
  /** The task's folders beside the clone, each at its own path inside too. */
  folders: readonly string[];
  /** Those the app reads only the files of that a command names (`FilesPlace`). */
  lent?: readonly string[];
};

/** A task's open container. `enter` stands in for `bash`: `enter -c <command>` runs the command inside. */
export type TaskEnvironment = {
  /** What holds it, by the name a person knows. */
  name: string;
  enter: string;
  size: Environment["size"];
  /** How its files are reached when the working copy is inside; none for one shared with it. */
  inside?: { start: Start; files: InsideTaskFiles };
};

export type InsideTaskFiles = Pick<TaskFiles, "give" | "around">;

/** A task's environment by the name a person knows, whose machines it is on when they are not theirs, and its exec. */
export type InsideTask = {
  name: string;
  /** It is a virtual machine on one of the person's computers. */
  guest?: true;
  provider?: string;
  exec: (command: readonly string[], values?: ExecValues) => Promise<Exec>;
};

type Live = TaskEnvironment & {
  hosts: Hosts;
  id: string;
  /** What it was opened as, to open it elsewhere when its account is removed. */
  task: OpenTask;
  stopRelay: () => void;
};

/**
 * The environments of this computer's tasks (docs/worker-environments.md):
 * containers here, and machines at a cloud provider. One task has one, made
 * when its conversation opens and destroyed when the task closes. The
 * conversation, the app's commands and every key stay outside.
 *
 * A cloud machine stops when nobody works in it (`CloudMachines`), so before
 * that all it holds comes here, and what only reads the task then finds it
 * here without starting the machine.
 */
export class TaskEnvironments {
  readonly #options: TaskEnvironmentsOptions;
  /** Every question to a runtime here, for one asked beside these to end with them. */
  readonly questions: Questions;
  /** By program, since both kinds of guest are one driver's. */
  readonly #hosts = new Map<string, Hosts>();
  readonly #clouds = new Map<string, CloudHosts>();
  /** Accounts the person is removing: no command starts in their machines, whose work comes home. */
  readonly #leaving = new Set<string>();
  /** Conversations still open whose sandbox went with its account: their next command opens another. */
  readonly #lost = new Map<string, OpenTask>();
  /** Those whose work comes home now, before they stop: a command for it neither starts nor keeps one. */
  readonly #resting = new Set<string>();
  /** One change of a task's record at a time, between a command that starts and the work that came home. */
  readonly #records = new KeyedTurns();
  readonly #live = new Map<string, Live>();
  readonly #rooms = new Map<string, ContainerRoom>();
  readonly #closing = new Set<string>();
  /** One for each environment, so that every reading and writing of its files takes its turn. */
  readonly #files = new Map<string, TaskFiles>();
  readonly #probes = new Map<string, Promise<AnswerReading>>();
  /** One open or close at a time for each task, so that a close never leaves what an open was making. */
  readonly #turns = new Map<string, Promise<unknown>>();

  readonly #inside: RelayInside;

  constructor(options: TaskEnvironmentsOptions) {
    this.#options = options;
    this.questions = options.questions ?? new Questions();
    this.#inside = new RelayInside(join(options.scriptsDir, "helpers"));
  }

  #newHost(runtime: ContainerRuntime): DriverHost {
    const { stateDir, scriptsDir, owner, log, hostOf } = this.#options;
    return (
      hostOf?.(runtime) ??
      containerHost({
        runtime,
        stateDir,
        scriptsDir,
        owner,
        questions: this.questions,
        ...(log ? { log } : {}),
      })
    );
  }

  #account(connection: string): CloudHosts | undefined {
    const known = this.#clouds.get(connection);
    if (known) return known;
    if (!this.#options.cloud) throw new Error(WORDS.noCloud);
    const cloud = this.#options.cloud.hosts(connection, {
      woke: (id) => this.#woke(id),
      rest: (id, still) => this.#rest(id, still),
      works: async (id) => {
        if (this.#leaving.has(connection)) throw providerFailed(WORDS.leaving, false);
        await this.#works(id);
      },
    });
    if (cloud) this.#clouds.set(connection, cloud);
    return cloud;
  }

  /** The ways in, or none for an account the person removed, with which its machines went. */
  #hostOf(at: At): Hosts | undefined {
    if (at.runtime === CLOUD) return this.#account(at.connection);
    const { command } = PROGRAMS[at.runtime];
    let hosts = this.#hosts.get(command);
    if (!hosts) {
      const host = this.#newHost(at.runtime);
      hosts = { work: host, look: host, quiet: host };
      this.#hosts.set(command, hosts);
    }
    return hosts;
  }

  #host(at: At): Hosts {
    const hosts = this.#hostOf(at);
    if (!hosts) throw new Error(WORDS.gone);
    return hosts;
  }

  #nameOf(at: At): string {
    if (at.runtime !== CLOUD) return RUNTIME_NAMES[at.runtime];
    return this.#options.cloud?.name(at.connection) ?? CLOUD;
  }

  /** What a runtime here says of itself now (`runtimeFact`). */
  fact(runtime: ContainerRuntime): Promise<RuntimeFact> {
    // A driver's own start is kept by its host, so a runtime that did not answer is asked anew.
    return runtimeFact(runtime, () => this.#newHost(runtime).facts());
  }

  /** What a person has to do before a task's environment can open here; undefined when nothing they can. */
  async refusal(runtime: EnvironmentKind, taskId: string): Promise<SaidPart | undefined> {
    if (runtime === CLOUD) {
      const kept = await readKept(this.#keptFile(taskId));
      const has = kept?.runtime === CLOUD && kept.entered ? kept : undefined;
      return this.#options.cloud?.refusal(taskId, has);
    }
    return runtimeRefusal(await this.fact(runtime), null);
  }

  #inTurn<T>(taskId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(taskId) ?? Promise.resolve();
    const turn = before.then(work, work);
    const settled = turn.catch(() => undefined);
    this.#turns.set(taskId, settled);
    void settled.then(() => {
      if (this.#turns.get(taskId) === settled) this.#turns.delete(taskId);
    });
    return turn;
  }

  /**
   * The task's container, made now or found again after a restart. One that
   * stopped, as with its computer, is replaced: the clone and the task's
   * folders are outside it, and only what a command installed is lost. One
   * that holds the working copy is started again instead: a container now, a
   * cloud machine with its next command.
   */
  open(task: OpenTask): Promise<TaskEnvironment> {
    return this.#inTurn(task.taskId, () => this.#opened(task));
  }

  async #opened(task: OpenTask): Promise<TaskEnvironment> {
    try {
      return await this.#open(task);
    } catch (error) {
      this.#letGo(task.taskId);
      throw error;
    }
  }

  #takeRoom(
    taskId: string,
    { runtime, spec: { resources } }: Pick<Kept, "runtime" | "spec">,
  ): ContainerRoom | undefined {
    // It takes no processor of this computer's.
    if (runtime === CLOUD) return undefined;
    const load = this.#options.load?.(taskId);
    if (!load) return undefined;
    const { cpus, memoryMiB } = { ...PROGRAMS[runtime].size.usual, ...resources };
    const demand = { cpu: cpus, memoryBytes: memoryMiB * 2 ** 20 };
    const room = holdRoom(taskId, load, demand, this.#options.reading);
    this.#rooms.set(taskId, room);
    return room;
  }

  async #open(task: OpenTask): Promise<TaskEnvironment> {
    if (hostPlatform() === "win32") throw new Error(WORDS.windows);
    const route = environmentGitRoute(task.taskId);
    if (!route) throw new Error(WORDS.noGitRoute);
    this.#letGo(task.taskId);
    const file = this.#keptFile(task.taskId);
    let kept = await readKept(file);
    const at = await this.#placeOf(task, kept);
    const hosts = this.#host(at);
    const mode = await this.#copyMode(hosts.work);
    const asKept = kept && sameAt(kept, at) && kept.spec.workspace?.mode === mode;
    let environment = kept && asKept ? await found(hosts.work, kept) : undefined;
    if (kept && environment) {
      // It already has its processors and memory, so it takes its place in the line and waits for nothing.
      this.#takeRoom(task.taskId, kept);
    } else {
      if (kept) await this.#end(task.taskId, kept);
      const id = newEnvironmentId(task.taskId);
      const spec: HostSpec = {
        network: { egress: "open" },
        ...(await projectBase(task.cwd, at.runtime)),
        ...(at.runtime === CLOUD ? this.#account(at.connection)?.spec() : {}),
        ...(mode === "shared"
          ? {
              workspace: { mode, path: task.cwd, source: task.cwd },
              folders: await sharedFolders(task),
            }
          : { workspace: { mode, path: task.cwd } }),
        labels: { task: task.taskId },
      };
      const room = this.#takeRoom(task.taskId, { runtime: task.runtime, spec });
      // A close that came first found no place in line to give up.
      if (this.#closing.has(task.taskId)) throw new Error(WORDS.closed);
      await room?.given;
      kept = { ...at, id, spec };
      // Written first: a container made just before the app ends is still found by its close.
      await writeKept(file, kept);
      environment = await hosts.work.create(kept.id, kept.spec);
    }
    const { id } = kept;
    // Opening a conversation is no work, so it leaves a machine that has stopped as it is.
    const asleep = at.runtime === CLOUD && environment.state === "stopped";
    const inside = mode === "inside" ? await this.#moveIn(task, kept, asleep) : undefined;
    const enter = await this.#writeEnter(task.taskId, kept, route.parameters);
    const stopRelay = asleep ? () => {} : await this.#carryGit(hosts.quiet, id, route);
    const opened = {
      name: this.#nameOf(at),
      enter,
      size: environment.size,
      ...(inside ? { inside } : {}),
    };
    this.#lost.delete(task.taskId);
    this.#live.set(task.taskId, { ...opened, hosts, id, task, stopRelay });
    return at.runtime === CLOUD && inside
      ? { ...opened, inside: this.#wherever(task.taskId) }
      : opened;
  }

  /**
   * Where a task's environment goes. At a cloud provider a started task keeps
   * the account its sandbox is in, and so does one whose sandbox was made just
   * before the app ended; any other takes the one that is chosen now.
   */
  async #placeOf({ taskId, runtime }: OpenTask, kept: Kept | undefined): Promise<At> {
    if (runtime !== CLOUD) return { runtime };
    if (!this.#options.cloud) throw new Error(WORDS.noCloud);
    const hosts = kept?.runtime === CLOUD ? this.#hostOf(kept) : undefined;
    if (kept?.runtime === CLOUD && hosts && (kept.entered || (await holding(hosts.work, kept.id))))
      return { runtime, connection: kept.connection };
    return { runtime, connection: this.#options.cloud.choose(taskId) };
  }

  /** A task's files in whichever account its sandbox is, for a conversation that outlives the first. */
  #wherever(taskId: string): NonNullable<TaskEnvironment["inside"]> {
    const now = async () => {
      const lost = this.#lost.get(taskId);
      if (lost)
        await this.#inTurn(taskId, async () => {
          if (this.#lost.has(taskId)) await this.#opened(lost);
        });
      const inside = this.#live.get(taskId)?.inside;
      if (!inside) throw new Error(WORDS.gone);
      return inside;
    };
    return {
      start: async (command) => (await now()).start(command),
      files: {
        give: async () => (await now()).files.give(),
        around: async (said, run, words, failed) => {
          const inside = await now().catch(failed);
          return inside ? inside.files.around(said, run, words, failed) : run();
        },
      },
    };
  }

  /** Shared where the driver can: a person then sees the files as they change. */
  async #copyMode(host: DriverHost): Promise<"shared" | "inside"> {
    const { workspace } = (await host.facts()).capabilities;
    return workspace.includes("shared") && !this.#options.copyInside ? "shared" : "inside";
  }

  /** The working copy and the task's folders are inside after this, whatever was before. */
  async #moveIn(
    task: OpenTask,
    kept: Kept,
    asleep: boolean,
  ): Promise<{ start: Start; files: TaskFiles }> {
    const { cwd, taskId, folders, lent = [] } = task;
    const { start, address } = this.#copyIn(kept);
    if (asleep) return { start, files: this.#filesIn(taskId, kept) };
    // i18n-exempt: a shell script run inside
    await scriptInside(start, 'mkdir -p -- "$@"', folders);
    if (!kept.entered) {
      kept.entered = { kept: folders.filter((folder) => !lent.includes(folder)), lent };
      const entered = await withCloneTurn(cwd, async () => {
        await enterInside(cwd, { id: kept.id, path: cwd, start, address });
        await writeKept(this.#keptFile(taskId), kept);
        return true;
      });
      if (!entered) throw new Error(WORDS.noClone);
    }
    const files = this.#filesIn(taskId, kept);
    await files.give();
    return { start, files };
  }

  #copyIn(kept: Kept): InsideCopy {
    const { id, spec, home } = kept;
    const hosts = this.#host(kept);
    const host = () => (this.#resting.has(id) ? hosts.quiet : hosts.look);
    const path = spec.workspace?.path as string;
    return {
      id,
      path,
      start: (command) => host().exec(id, command),
      address: (options) => host().gitAddress(id, path, options),
      ...(home ? { home: true } : {}),
    };
  }

  #filesIn(taskId: string, kept: Kept): TaskFiles {
    let files = this.#files.get(kept.id);
    if (!files) {
      const { id, spec } = kept;
      const hosts = this.#host(kept);
      const path = spec.workspace?.path as string;
      const host = () => {
        if (this.#resting.has(id)) return hosts.quiet;
        const leaves = kept.runtime === CLOUD && this.#leaving.has(kept.connection);
        return leaves ? hosts.look : hosts.work;
      };
      files = new TaskFiles({
        id,
        // The app's commands are the crewmate's work too, such as one that reads a page served inside.
        start: (command) => host().exec(id, command),
        cwd: path,
        ...(kept.entered ?? { kept: [], lent: [] }),
        note: join(this.#options.folderOf(taskId), CROSSED_FILE),
      });
      this.#files.set(kept.id, files);
    }
    return files;
  }

  /**
   * The task's working copy inside its container, for the app to bring its
   * work from, or nothing while the clone on this computer is the copy that
   * counts: a task with none inside, or whose container is gone for good. A
   * runtime that does not answer throws, since that says nothing of either.
   */
  async copyInside(taskId: string): Promise<InsideCopy | undefined> {
    const kept = await readKept(this.#keptFile(taskId));
    const hosts = kept?.entered && this.#hostOf(kept);
    if (!hosts || !(await found(hosts.work, kept))) return undefined;
    return this.#copyIn(kept);
  }

  /**
   * Destroys a container once everything inside that only it holds is here:
   * the work, and the task's folders. One that cannot be read, or that holds
   * a file git there cannot, is not destroyed.
   */
  async #end(taskId: string, kept: Kept): Promise<void> {
    const host = this.#hostOf(kept)?.work;
    if (!kept.home) await this.#bringAll(taskId, kept);
    await host?.destroy(kept.id);
    this.#files.delete(kept.id);
    forgetInside(kept.id);
  }

  /**
   * All that only the environment holds, brought here; nothing for one that
   * is gone for good, which it answers. `keep` names files git ignores that come too.
   */
  async #bringAll(
    taskId: string,
    kept: Kept,
    keep: readonly string[] = [],
  ): Promise<"brought" | "gone"> {
    const host = this.#hostOf(kept)?.work;
    if (!host || !kept.entered || !(await found(host, kept))) return "gone";
    const copy = this.#copyIn(kept);
    const files = this.#filesIn(taskId, kept);
    await files.bringKept();
    await syncTaskClone(copy.path, { copy, whole: true });
    if (keep.length) await files.bringIgnored(keep);
    return "brought";
  }

  /**
   * Brings the work of a task in a cloud sandbox to its working copy here,
   * for a move off it (docs/helper/off-a-cloud-sandbox.md). The sandbox
   * stays as it is until `leaveCloud`. It throws when anything the sandbox
   * holds of the work did not arrive or cannot, such as a repository of its
   * own in the working copy, for a merge or the like under way in it,
   * and for one that is gone with work in it: the task's next turn there opens
   * another from what is here, and can move. One that stopped with its work
   * home starts only for `keep`, or when it was not asked before it stopped,
   * since the account may start none now.
   */
  bringHome(taskId: string, keep: readonly string[] = []): Promise<void> {
    return this.#inTurn(taskId, async () => {
      const kept = await readKept(this.#keptFile(taskId));
      if (kept?.runtime !== CLOUD) return;
      let held = kept.home;
      if (keep.length || typeof held !== "object") {
        // Without `home`, so that the sandbox itself is read.
        const { home: _, ...whole } = kept;
        if ((await this.#bringAll(taskId, whole, keep)) === "brought")
          held = await this.#uncarried(whole);
        else if (keep.length || (kept.entered && !kept.home)) throw new Error(WORDS.sandboxGone);
      }
      const { stays, submodules = [] } = typeof held === "object" ? held : {};
      if (stays !== undefined) throw new UnsupportedWork(stays);
      const cwd = kept.entered && kept.spec.workspace?.path;
      if (cwd) await withCloneTurn(cwd, () => takeOverInside(cwd, submodules));
    });
  }

  /** What no reading of the sandbox carries (`submodulesInside`). */
  async #uncarried(kept: Kept): Promise<Uncarried> {
    try {
      return { submodules: await submodulesInside(this.#copyIn(kept), kept.entered?.kept ?? []) };
    } catch (error) {
      if (error instanceof UnsupportedWork) return { stays: error.message };
      throw error;
    }
  }

  /**
   * From here the working copy on this computer is the one that counts, and
   * its sandbox only waits to be deleted (`deleteLeft`). Called once the task's
   * record says it runs here, and again by a launch that finds it said so.
   */
  leaveCloud(taskId: string): Promise<void> {
    return this.#inTurn(taskId, async () => {
      const file = this.#keptFile(taskId);
      const kept = await readKept(file);
      if (kept?.runtime !== CLOUD) return;
      this.#letGo(taskId);
      this.#lost.delete(taskId);
      this.#files.delete(kept.id);
      forgetInside(kept.id);
      await this.#records.run(kept.id, () =>
        rename(file, join(this.#options.folderOf(taskId), LEFT_FILE)),
      );
      await rm(join(this.#options.folderOf(taskId), CROSSED_FILE), { force: true });
      await rm(this.#enterPath(taskId), { force: true });
    });
  }

  /** The sandbox a task has left, for its stops to run in, or nothing once it is gone. */
  async leaving(taskId: string): Promise<LeftoverSweep["environment"]> {
    const left = await readKept(this.#leftFile(taskId));
    if (!left) return undefined;
    // Nothing runs in a machine that stopped, and one of an account the person removed went with it.
    const hosts = left.home || !left.entered ? undefined : this.#hostOf(left);
    let enter: string | undefined;
    if (hosts && (await found(hosts.work, left).catch(() => undefined))) {
      const { parameters = [] } = environmentGitRoute(taskId) ?? {};
      enter = await this.#writeEnter(leftName(taskId), left, parameters);
    }
    return {
      name: this.#nameOf(left),
      ...(enter ? { enter } : {}),
      close: () => this.deleteLeft(taskId),
    };
  }

  /** Deletes the sandbox a task has left, if one is still there. It throws while its provider does not. */
  deleteLeft(taskId: string): Promise<void> {
    return this.#inTurn(taskId, () => this.#deleteLeft(taskId));
  }

  /** Its work came here before the task left it, so nothing is read from it again. */
  async #deleteLeft(taskId: string): Promise<void> {
    const left = await readKept(this.#leftFile(taskId));
    if (!left) return;
    await this.#hostOf(left)?.work.destroy(left.id);
    await rm(this.#leftFile(taskId), { force: true });
    await rm(this.#enterPath(leftName(taskId)), { force: true });
  }

  /** Brings all that only a machine holds here before it stops, and notes it when no command has run since. */
  async #rest(id: string, still: () => boolean): Promise<void> {
    const taskId = taskOfEnvironment(id);
    const file = this.#keptFile(taskId);
    const kept = await readKept(file);
    if (kept?.id !== id || !kept.entered || kept.home) return;
    let home: NonNullable<Kept["home"]>;
    this.#resting.add(id);
    try {
      const copy = this.#copyIn(kept);
      await this.#filesIn(taskId, kept).bringKept();
      await syncTaskClone(copy.path, { copy, whole: true });
      home = await this.#uncarried(kept).catch((error: unknown) => {
        // The work is here all the same, so a close need not start the machine again.
        // i18n-exempt: a log line
        this.#options.log?.(`${id}: ${String(error)}`);
        return true;
      });
    } finally {
      this.#resting.delete(id);
    }
    await this.#records.run(id, async () => {
      const now = await readKept(file);
      if (now?.id === id && still()) await writeKept(file, { ...now, home });
    });
  }

  /** A command is about to run in it, so what came home may no longer be all it holds. */
  #works(id: string): Promise<void> {
    return this.#records.run(id, async () => {
      const file = this.#keptFile(taskOfEnvironment(id));
      const kept = await readKept(file);
      if (kept?.id !== id || !kept.home) return;
      const { home: _, ...rest } = kept;
      await writeKept(file, rest);
    });
  }

  /** A machine that stopped lost its streams, git's among them, though a relay inside can run on. */
  async #woke(id: string): Promise<void> {
    const taskId = taskOfEnvironment(id);
    const live = this.#live.get(taskId);
    const route = environmentGitRoute(taskId);
    if (live?.id !== id || !route) return;
    live.stopRelay();
    live.stopRelay = await this.#carryGit(live.hosts.quiet, id, route).catch((error: unknown) => {
      // The command that started it may need no code host, and git says so itself where one does.
      // i18n-exempt: a log line
      this.#options.log?.(`${id}: ${String(error)}`);
      return () => {};
    });
  }

  #keptFile(taskId: string): string {
    return join(this.#options.folderOf(taskId), KEPT_FILE);
  }

  #leftFile(taskId: string): string {
    return join(this.#options.folderOf(taskId), LEFT_FILE);
  }

  #enterPath(taskId: string): string {
    return join(this.#options.stateDir, "enter", taskId);
  }

  /**
   * The one way a command enters: a file outside every shared folder, so that
   * no command inside can change what the computer runs.
   */
  async #writeEnter(taskId: string, kept: Kept, parameters: readonly string[]): Promise<string> {
    const path = this.#enterPath(taskId);
    await mkdir(join(this.#options.stateDir, "enter"), { recursive: true, mode: 0o700 });
    const { runtime } = kept;
    const text = enterScript({
      face:
        runtime === CLOUD
          ? (this.#account(kept.connection)?.enter ?? [])
          : execFace(runtime, this.#options),
      id: kept.id,
      // The clone is the person's, and a command inside can run as root.
      parameters: [...parameters, "'safe.directory=*'"],
    });
    const draft = `${path}.${randomUUID().slice(0, 8)}`;
    await writeFile(draft, text, { mode: 0o700 });
    await chmod(draft, 0o700);
    await rename(draft, path);
    return path;
  }

  /** Holds the exec stream git's connections cross, and starts it again when it ends by itself. */
  async #carryGit(
    host: DriverHost,
    id: string,
    route: { port: number; keyFile: string },
  ): Promise<() => void> {
    const carrier = gitCarrier(route);
    let stopped = false;
    let running: { kill: (signal: NodeJS.Signals) => boolean } | undefined;
    let last: number | null | undefined;
    let heard = 0;
    const connect = () => {
      heard += 1;
      return carrier.connect();
    };
    const hold = async () => {
      while (!stopped) {
        const { child, ended } = await host.exec(id, await this.#inside.carry("git", route.port));
        running = child;
        if (stopped) child.kill("SIGTERM");
        child.stderr?.setEncoding("utf8").on("data", (text: string) => {
          // i18n-exempt: a log line
          this.#options.log?.(`git relay: ${text.trim()}`);
        });
        if (child.stdout && child.stdin)
          await carryServices({ output: child.stdout, input: child.stdin }, { git: connect });
        const end = await ended;
        last = end.code;
        // No environment left, or an image that has nothing to relay with: trying again changes neither.
        if ((end.failure && end.failure.retry !== true) || end.code === RELAY_MISSING) return;
        await pause(RELAY_AGAIN_MS);
      }
    };
    const holding = hold().catch((error: unknown) => {
      // i18n-exempt: a log line
      this.#options.log?.(`git relay: ${error instanceof Error ? error.message : String(error)}`);
    });
    const stop = () => {
      stopped = true;
      running?.kill("SIGTERM");
      carrier.close();
    };
    const deadline = Date.now() + RELAY_READY_MS;
    let over = false;
    void holding.then(() => {
      over = true;
    });
    while (!over && Date.now() < deadline) {
      const before = heard;
      if (await answersInside(this.#dial(host, id, route.port))) {
        // A relay from before a wake can hold the port and answer, and its connections reach nobody.
        for (let turn = 0; turn < 10 && heard === before; turn++) await pause(100);
        if (heard > before) return stop;
      }
      await pause(100);
    }
    stop();
    throw new Error(
      last === RELAY_MISSING ? WORDS.noRelay : `${WORDS.gone}, or its git relay did not start`,
    );
  }

  /**
   * What a task's close does with its container, or nothing for a task in a
   * working copy. It reads the task's own record, so one whose conversation
   * was never opened since a restart is closed the same way.
   */
  async closing(taskId: string): Promise<LeftoverSweep["environment"]> {
    const kept = await readKept(this.#keptFile(taskId));
    if (!kept) {
      const left = await this.leaving(taskId);
      return left && { ...left, close: () => this.close(taskId) };
    }
    const enter = this.#enterPath(taskId);
    // Nothing runs in a machine that stopped, and a stop would start it.
    const runs = !kept.home && this.#hostOf(kept) !== undefined && (await pathExists(enter));
    if (runs && kept.runtime === CLOUD && !this.#live.has(taskId)) {
      // The file names a gate that ended with the app that wrote it, and a gate opens with the driver's first answer.
      await this.#host(kept).work.facts();
      const { parameters = [] } = environmentGitRoute(taskId) ?? {};
      await this.#writeEnter(taskId, kept, parameters);
    }
    return {
      name: this.#nameOf(kept),
      ...(runs ? { enter } : {}),
      close: () => this.close(taskId),
    };
  }

  /**
   * The program that runs this task's commands inside, for a command the app
   * starts itself, or nothing for a task in a working copy. It throws for a
   * container that is not open now, so such a command never runs here instead.
   */
  enterOf(taskId: string): string | undefined {
    const live = this.#live.get(taskId);
    if (!live && this.#options.runsInside(taskId)) throw new Error(WORDS.gone);
    return live?.enter;
  }

  /**
   * The task's open environment for a program the app starts there itself with
   * values in its variables (docs/secrets.md, "In a task's environment"), or
   * nothing for a task in a working copy. It throws as `enterOf` does.
   */
  async insideOf(taskId: string): Promise<InsideTask | undefined> {
    const live = this.#live.get(taskId);
    if (!live && this.#options.runsInside(taskId)) throw new Error(WORDS.gone);
    if (!live) return undefined;
    const { provider } = await live.hosts.work.facts();
    return {
      name: live.name,
      ...(live.task.runtime !== CLOUD && isGuest(live.task.runtime) && { guest: true }),
      ...(provider === null ? {} : { provider }),
      exec: (command, values) => live.hosts.work.exec(live.id, command, values),
    };
  }

  /**
   * The loopback the task's browser reaches in place of this computer's, or
   * nothing for a task in a working copy. A container that is not open now
   * answers nothing, and is never replaced by whatever listens on that port
   * here.
   */
  async loopback(taskId: string): Promise<InsideLoopback | undefined> {
    if (!this.#live.has(taskId) && !this.#options.runsInside(taskId)) return undefined;
    const connect = (port: number): Duplex => {
      const live = this.#live.get(taskId);
      return live ? this.#dial(live.hosts.quiet, live.id, port) : nothingThere();
    };
    return {
      connect,
      // A wait for a page asks several times a second, and each ask starts a program inside.
      probe: (_host, port) => {
        const key = `${taskId}:${port}`;
        const asked = this.#probes.get(key) ?? reads(connect(port));
        this.#probes.set(key, asked);
        void asked.then(() => this.#probes.delete(key));
        return asked;
      },
    };
  }

  #dial(host: DriverHost, id: string, port: number): Duplex {
    return dialInside(
      this.#inside.dial(port).then((words) => host.exec(id, words)),
      port,
    );
  }

  #letGo(taskId: string): void {
    this.#live.get(taskId)?.stopRelay();
    this.#live.delete(taskId);
    this.#rooms.get(taskId)?.free();
    this.#rooms.delete(taskId);
  }

  /**
   * Destroys the task's container, if it has one, and nothing else, once what
   * only it holds is here (`#end`). The task's stops have run by then, and its
   * folders stay for their own cleanup. A runtime that does not answer throws,
   * and the record stays for a later close.
   */
  close(taskId: string): Promise<void> {
    // An open still waiting for room would otherwise hold this close's turn.
    this.#closing.add(taskId);
    this.#rooms.get(taskId)?.free();
    return this.#inTurn(taskId, async () => {
      this.#closing.delete(taskId);
      this.#letGo(taskId);
      this.#lost.delete(taskId);
      const kept = await readKept(this.#keptFile(taskId));
      if (kept) {
        await this.#end(taskId, kept);
        await this.#forget(taskId);
      }
      await this.#deleteLeft(taskId);
    });
  }

  /** Removes what the app keeps of a container that is gone. */
  async #forget(taskId: string): Promise<void> {
    await rm(this.#keptFile(taskId), { force: true });
    await rm(join(this.#options.folderOf(taskId), CROSSED_FILE), { force: true });
    await rm(this.#enterPath(taskId), { force: true });
  }

  /**
   * Destroys what this app's closed tasks left, such as a container whose
   * runtime did not answer its close. `isOpen` is asked for each one just
   * before, so a task that opens meanwhile keeps its own. A runtime no task
   * here has used is not asked: Podman's first answer makes a store of its own
   * in the person's home folder. Answers with the runtimes that did not say
   * what they hold; one no longer installed holds nothing.
   */
  async sweep(isOpen: (taskId: string) => boolean): Promise<EnvironmentKind[]> {
    const unanswered: EnvironmentKind[] = [];
    const { stateDir, cloud, log } = this.#options;
    const clean = async (at: At) => {
      const host = this.#host(at).work;
      for (const { id } of await host.list()) {
        const taskId = taskOfEnvironment(id);
        await this.#inTurn(taskId, async () => {
          if (isOpen(taskId)) return;
          const kept = await readKept(this.#keptFile(taskId));
          try {
            if ((await readKept(this.#leftFile(taskId)))?.id === id)
              return await this.#deleteLeft(taskId);
            if (kept?.id !== id) return await host.destroy(id);
            await this.#end(taskId, kept);
            await this.#forget(taskId);
          } catch (error) {
            // It may still hold work, and the next start tries again.
            unanswered.push(at.runtime);
            // i18n-exempt: a log line
            log?.(`${id} stays: ${String(error)}`);
          }
        });
      }
    };
    const asked = new Set<string>();
    for (const runtime of CONTAINER_RUNTIMES) {
      const { command } = PROGRAMS[runtime];
      if (asked.has(command)) continue;
      asked.add(command);
      if (!(await pathExists(join(stateDir, command)))) continue;
      const { state } = await this.fact(runtime);
      if (state === "stopped") unanswered.push(runtime);
      if (state === "ready") await clean({ runtime });
    }
    const accounts: string[] = await readdir(join(stateDir, CLOUD)).catch(() => []);
    // No keys here, so nobody can ask what these accounts hold. Their machines stop by their own leases.
    if (!cloud && accounts.length) unanswered.push(CLOUD);
    for (const connection of cloud?.connections() ?? []) {
      if (!accounts.includes(connection)) continue;
      await clean({ runtime: CLOUD, connection }).catch(() => unanswered.push(CLOUD));
    }
    return unanswered;
  }

  /** Every machine of a cloud account now, this app's and any other. */
  async account(connection: string): Promise<Account> {
    const cloud = this.#account(connection);
    if (!cloud) throw new Error(WORDS.gone);
    return cloud.account();
  }

  /**
   * Leaves a cloud account for good: the work of each task there comes home,
   * then its machine is deleted. One that fails stays with its machine, and is
   * named in what is thrown (`TasksStay`). The conversations go on, and their
   * next command opens a sandbox somewhere else. `refused` is an account whose
   * key no longer works: nobody can ask what else it holds, so with no task's
   * work left there it goes too.
   */
  async leave(connection: string, tasks: Iterable<string>, refused: boolean): Promise<void> {
    const cloud = this.#account(connection);
    if (!cloud) return;
    this.#leaving.add(connection);
    try {
      const stay: string[] = [];
      for (const taskId of tasks)
        await this.#inTurn(taskId, async () => {
          const kept = await readKept(this.#keptFile(taskId));
          if (kept?.runtime !== CLOUD || kept.connection !== connection) return;
          try {
            await this.#end(taskId, kept);
          } catch (error) {
            // i18n-exempt: a log line
            this.#options.log?.(`${kept.id} stays: ${String(error)}`);
            stay.push(taskId);
            return;
          }
          const task = this.#live.get(taskId)?.task;
          this.#letGo(taskId);
          await this.#forget(taskId);
          if (task) this.#lost.set(taskId, task);
        });
      if (stay.length) throw new TasksStay(stay);
      const left = await cloud.work.list().catch((error: unknown) => {
        if (refused) return [];
        throw error;
      });
      for (const { id } of left) await cloud.work.destroy(id);
      this.#clouds.delete(connection);
      await cloud.close();
    } finally {
      this.#leaving.delete(connection);
    }
  }

  /** Lets every relay and every question to a runtime go when the app quits, and no question starts after it. Settles once no question runs (`Questions.end`). Environments stay, for their tasks to find again. */
  dispose(): Promise<void> {
    const ended = this.questions.end();
    for (const taskId of new Set([...this.#live.keys(), ...this.#rooms.keys()]))
      this.#letGo(taskId);
    for (const cloud of this.#clouds.values()) void cloud.close();
    return ended;
  }
}

const sameAt = (one: At, other: At) =>
  one.runtime === CLOUD
    ? other.runtime === CLOUD && one.connection === other.connection
    : one.runtime === other.runtime;

/** The name of the way into a sandbox its task has left, beside the one it may have now. */
const leftName = (taskId: string) => `${taskId}.left`;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whether a connection opened; it is closed either way. */
export function answersInside(connection: Duplex): Promise<boolean> {
  return new Promise((resolve) => {
    connection.once("connect", () => {
      resolve(true);
      connection.destroy();
    });
    connection.once("error", () => resolve(false));
    connection.once("close", () => resolve(false));
  });
}

/** What a connection's own end says of the port it was for; it is closed either way. */
function reads(connection: Duplex): Promise<AnswerReading> {
  return new Promise((resolve) => {
    const late = setTimeout(() => done("unknown"), PROBE_MS);
    const done = (reading: AnswerReading) => {
      clearTimeout(late);
      resolve(reading);
      connection.destroy();
    };
    connection.once("connect", () => done("answered"));
    connection.once("error", (error: NodeJS.ErrnoException) =>
      done(error.code === "ECONNREFUSED" ? "refused" : "unknown"),
    );
  });
}

function nothingThere(): Duplex {
  const none = new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() });
  return none.destroy(new Error(WORDS.gone));
}

/**
 * The task's folders at their own paths, and behind a link at the real one
 * too: Claude's client writes the folder a command left its shell in to its
 * scratch folder's real path, and a `cd` would otherwise end with its command.
 */
async function sharedFolders({ cwd, folders }: OpenTask): Promise<HostSpec["folders"]> {
  const own = folders.map((folder) => ({ path: folder, source: folder }));
  const real = await Promise.all(
    [cwd, ...folders].map(async (folder) => ({ path: await realpath(folder), source: folder })),
  );
  return [...own, ...real.filter(({ path, source }) => path !== source)];
}

async function found(
  host: DriverHost,
  { id, spec, entered }: Kept,
): Promise<Environment | undefined> {
  if (entered) return holding(host, id);
  try {
    // Creating again finishes what an app that ended in between had begun.
    const environment = await host.create(id, spec);
    return environment.state === "ready" ? environment : undefined;
  } catch (error) {
    // Its own runtime not answering is no reason to give up a container that may hold work.
    if (error instanceof EnvironmentError && error.failure.retry === true) throw error;
    return undefined;
  }
}

/**
 * The environment that holds a task's working copy, running unless it costs
 * something to run, or nothing once it is gone for good. Anything else throws,
 * so that no failure is taken for an empty hand and another environment made
 * beside the one with the work.
 */
async function holding(host: DriverHost, id: string): Promise<Environment | undefined> {
  let environment: Environment;
  try {
    environment = await host.get(id);
  } catch (error) {
    // A driver refuses to tell of an id it no longer has.
    if (error instanceof EnvironmentError && error.failure.kind === "spec") return undefined;
    throw error;
  }
  if (environment.state === "paused") return host.resume(id);
  if (environment.state !== "stopped") return environment;
  const { capabilities } = await host.facts();
  // A paid one costs from its start, and its next command starts it (`CloudMachines`).
  return capabilities.paid ? environment : host.start(id);
}

async function readKept(file: string): Promise<Kept | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return JSON.parse(text) as Kept;
}

async function writeKept(file: string, kept: Kept): Promise<void> {
  const draft = `${file}.${randomUUID().slice(0, 8)}`;
  await writeFile(draft, JSON.stringify(kept), { mode: 0o600 });
  await rename(draft, file);
}

const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

function enterScript(of: {
  face: readonly string[];
  id: string;
  parameters: readonly string[];
}): string {
  // i18n-exempt: a shell script
  const inside = [
    // A folder that is not shared is not there; the command then starts in the clone.
    'cd -- "$1" 2>/dev/null',
    'if command -v bash >/dev/null 2>&1; then exec bash -c "$2"; fi',
    'exec sh -c "$2"',
  ].join("\n");
  return `#!/bin/sh
# Written by Infinitary: runs a command in this task's environment, as bash -c
# would on the computer. enter -c <command>
if [ "$1" != -c ] || [ $# -ne 2 ]; then
  echo "enter -c <command>" >&2
  exit 64
fi
command=$2
GIT_TERMINAL_PROMPT=0
GIT_CONFIG_PARAMETERS=${quoted(of.parameters.join(" "))}
export GIT_TERMINAL_PROMPT GIT_CONFIG_PARAMETERS
set --
for name in ${CROSSES.join(" ")}; do
  eval "[ -z \\"\\\${$name+set}\\" ]" || set -- "$@" --env "$name"
done
exec /bin/sh ${of.face.map(quoted).join(" ")} exec "$@" ${quoted(of.id)} -- \\
  /bin/sh -c ${quoted(inside)} workenv "$PWD" "$command"
`;
}
