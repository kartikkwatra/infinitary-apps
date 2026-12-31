import { spawn } from "node:child_process";
import { arch, totalmem } from "node:os";
import {
  type Capabilities,
  type Isolation,
  type Platform,
  providerFailed,
  refused,
} from "../../lib/protocol.ts";

export type RuntimeName = "docker" | "podman" | "container";
export type Size = { cpus: number; memoryMiB: number };

/** What the runtime's computer has, and which limits it can hold a container to. */
export type RuntimeHost = {
  arch: Platform["arch"];
  cpus: number;
  memoryMiB: number;
  limitsCpus: boolean;
  limitsMemory: boolean;
  /** The guests' systems, the first for a spec that names none; absent, Linux alone. */
  systems?: Platform["os"][];
  /** Where it differs from what every container runtime here can do. */
  capabilities?: Partial<Capabilities>;
};

export type Mount = { source: string; path: string };

export type NewContainer = {
  name: string;
  image: string;
  os: Platform["os"];
  arch: Platform["arch"];
  cpus: number;
  memoryMiB: number;
  network: "none" | "open";
  mounts: readonly Mount[];
  /** Settings anyone may read, never a secret: a runtime stores them. */
  env: Record<string, string>;
  labels: Record<string, string>;
  /** Run by /bin/sh as the container's first process, with `args` as $1 on. */
  script: string;
  args: string[];
};

export type Found = {
  /** What names exactly this container, even after its name goes to another. */
  handle: string;
  labels: Record<string, string>;
  running: boolean;
  /** Its memory and its programs are kept, and nothing runs. */
  paused?: boolean;
  startedAt?: string;
};

/** The few operations of a container runtime the driver needs. None of them stops or changes the shared runtime. */
export interface Runtime {
  readonly name: RuntimeName | "tart";
  readonly isolation: Isolation;
  readonly wholeCpus: boolean;
  /** The size of a guest whose spec names none, and the least it can have; absent, a container's. */
  sizeOf?(os: Platform["os"]): { usual: Size; least: Size };
  host(): Promise<RuntimeHost>;
  create(container: NewContainer): Promise<void>;
  start(handle: string): Promise<void>;
  inspect(name: string): Promise<Found | undefined>;
  list(label: string, value: string): Promise<Found[]>;
  run(handle: string, script: string, args?: readonly string[]): Promise<Output>;
  remove(handle: string): Promise<void>;
  /** Makes the workspace folder after each start or resume; absent, one script does it in every container. */
  prepare?(handle: string, path: string): Promise<void>;
  /** Two calls can arrive at once, so each leaves a machine that is already so as it is. */
  pause?(handle: string): Promise<void>;
  resume?(handle: string): Promise<void>;
}

export type Output = { code: number; stdout: string; stderr: string };

/** The environment the runtime's own program runs in; absent, this process's. */
export type RuntimeEnv = () => NodeJS.ProcessEnv;

/**
 * How long Podman may take to finish an answer once its question is to end.
 * Its first answer on a computer took up to eight seconds, testing its store
 * nearly all the while. What waits for a stopped run waits 15 seconds
 * (`STOPPED_RUN_WAIT_MS`), so this and `GONE_MS` stay under that.
 */
const FINISH_MS = 10_000;
/** How long the programs ended by force may take to be gone. */
const GONE_MS = 1_000;

/**
 * The questions to runtimes that end together. On Linux, Podman tests its store
 * in the person's home as it answers, and ended by force there, whatever the
 * signal, it can leave a folder without permissions that a plain delete cannot
 * remove. So its question may finish for `finishMs` before it is ended.
 * Elsewhere that store is inside Podman's own virtual machine.
 */
export class Questions {
  readonly #finishMs: number;
  readonly #open = new Set<{ answer: Promise<unknown>; quit: () => void }>();
  #ended = false;

  constructor(finishMs = FINISH_MS) {
    this.#finishMs = finishMs;
  }

  get ended(): boolean {
    return this.#ended;
  }

  /** To be asked again, as of a runtime that did not answer: otherwise a container it was asked for reads as gone. */
  refuseEnded(): void {
    if (this.#ended) throw providerFailed("the questions to container runtimes have ended", true);
  }

  /** The program's answer, refused once the questions have ended. `kill` ends the program and what it started. */
  async follow(answer: Promise<Output>, kill: () => void, finishes: boolean): Promise<Output> {
    let late: NodeJS.Timeout | undefined;
    const quit = () => {
      if (finishes) late = setTimeout(kill, this.#finishMs);
      else kill();
    };
    const open = { answer, quit };
    this.#open.add(open);
    try {
      const output = await answer;
      this.refuseEnded();
      return output;
    } finally {
      clearTimeout(late);
      this.#open.delete(open);
    }
  }

  /** Ends every question and lets none start. Settles once their programs are gone, in bounded time. */
  async end(): Promise<void> {
    const first = !this.#ended;
    this.#ended = true;
    const open = [...this.#open];
    if (first) for (const { quit } of open) quit();
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(open.map(({ answer }) => answer)),
      new Promise<void>((resolve) => {
        limit = setTimeout(resolve, this.#finishMs + GONE_MS);
      }),
    ]);
    clearTimeout(limit);
  }
}

export async function call(
  command: string,
  args: readonly string[],
  env?: RuntimeEnv,
  questions?: Questions,
  /** Milliseconds after which it is ended, for a question that can go unanswered. */
  timeout?: number,
): Promise<Output> {
  questions?.refuseEnded();
  // Podman asks other programs, such as dpkg-query, so what it started ends only with its group.
  const ownGroup = questions !== undefined && process.platform !== "win32";
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: ownGroup,
    ...(timeout !== undefined && { timeout, killSignal: "SIGKILL" }),
    ...(env && { env: env() }),
  });
  const answer = new Promise<Output>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.once("error", (error) => reject(providerFailed(`${command}: ${error.message}`, false)));
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
  if (!questions) return answer;
  const kill = () => {
    try {
      if (ownGroup && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      // Every program of the group has ended.
    }
  };
  return questions.follow(answer, kill, command === "podman" && process.platform === "linux");
}

export const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

const ABSENT = /no such (?:container|object)|not found/i;
const NO_IMAGE =
  /not found|no such image|manifest|access denied|unauthorized|invalid reference|does not exist|name unknown|unable to find image/i;

abstract class CommandLine {
  abstract readonly name: RuntimeName;
  readonly #env: RuntimeEnv | undefined;
  protected readonly questions: Questions | undefined;

  constructor(env?: RuntimeEnv, questions?: Questions) {
    this.#env = env;
    this.questions = questions;
  }

  protected call(args: readonly string[], questions?: Questions): Promise<Output> {
    return call(this.name, args, this.#env, questions);
  }

  protected async must(args: readonly string[], questions?: Questions): Promise<string> {
    const { code, stdout, stderr } = await this.call(args, questions);
    if (code !== 0) throw providerFailed(`${this.name} ${args[0]}: ${lastLine(stderr)}`, true);
    return stdout;
  }

  /** A question that changes no container, so it may end part way (`Questions`). */
  protected ask(args: readonly string[]): Promise<string> {
    return this.must(args, this.questions);
  }

  protected async inspected<T>(name: string, questions?: Questions): Promise<T | undefined> {
    const { code, stdout, stderr } = await this.call(["inspect", name], questions);
    if (code === 0) return (JSON.parse(stdout) as T[])[0];
    if (ABSENT.test(stderr)) return undefined;
    throw providerFailed(`${this.name} inspect: ${lastLine(stderr)}`, true);
  }

  protected async createWith(flags: readonly string[], container: NewContainer): Promise<void> {
    const args = [
      "create",
      ...["--name", container.name],
      ...["--platform", `linux/${container.arch}`],
      ...["--memory", `${container.memoryMiB}M`],
      ...["--cpus", String(container.cpus)],
      ...(container.network === "none" ? ["--network", "none"] : []),
      ...Object.entries(container.labels).flatMap(([name, value]) => [
        "--label",
        `${name}=${value}`,
      ]),
      ...Object.entries(container.env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
      ...container.mounts.flatMap(({ source, path }) => [
        "--mount",
        `type=bind,source=${source},target=${path}`,
      ]),
      ...flags,
      ...["--entrypoint", "/bin/sh"],
      container.image,
      ...["-c", container.script, "workenv", ...container.args],
    ];
    const { code, stderr } = await this.call(args);
    if (code === 0) return;
    if (NO_IMAGE.test(stderr)) throw refused("base.image", lastLine(stderr));
    throw providerFailed(`${this.name} create: ${lastLine(stderr)}`, true);
  }

  async start(handle: string): Promise<void> {
    const { code, stderr } = await this.call(["start", handle]);
    if (code === 0) return;
    if (stderr.includes("/bin/sh")) throw refused("base.image", "the image has no /bin/sh");
    throw providerFailed(`${this.name} start: ${lastLine(stderr)}`, true);
  }

  run(handle: string, script: string, args: readonly string[] = []): Promise<Output> {
    return this.call(["exec", handle, "/bin/sh", "-c", script, "workenv", ...args]);
  }
}

type EngineContainer = {
  Id: string;
  Config: { Labels: Record<string, string> | null };
  State: { Running: boolean; StartedAt: string };
};

abstract class Engine extends CommandLine {
  readonly isolation = "container";
  readonly wholeCpus = false;

  create(container: NewContainer): Promise<void> {
    // Without a swap limit equal to it, a memory limit lets as much again go to swap.
    return this.createWith(["--memory-swap", `${container.memoryMiB}M`], container);
  }

  async inspect(name: string, questions?: Questions): Promise<Found | undefined> {
    const found = await this.inspected<EngineContainer>(name, questions);
    if (!found) return undefined;
    const { Running: running, StartedAt: startedAt } = found.State;
    return {
      handle: found.Id,
      labels: found.Config.Labels ?? {},
      running,
      // Both engines write year 1 for a container that never started.
      ...(startedAt && !startedAt.startsWith("0001") && { startedAt }),
    };
  }

  async list(label: string, value: string): Promise<Found[]> {
    const filter = ["--filter", `label=${label}=${value}`];
    const ids = await this.ask(["ps", "--all", "--quiet", "--no-trunc", ...filter]);
    const found = await Promise.all(
      ids
        .split("\n")
        .filter(Boolean)
        .map((id) => this.inspect(id, this.questions)),
    );
    return found.filter((one) => one !== undefined);
  }

  async remove(handle: string): Promise<void> {
    await this.must(["rm", "--force", "--volumes", handle]);
  }
}

const ARCHES: Record<string, Platform["arch"]> = {
  x86_64: "amd64",
  amd64: "amd64",
  aarch64: "arm64",
  arm64: "arm64",
};

function guestArch(name: string): Platform["arch"] {
  const known = ARCHES[name];
  if (!known) throw providerFailed(`no guests for ${name} processors`, false);
  return known;
}

class Docker extends Engine {
  readonly name = "docker";

  async host(): Promise<RuntimeHost> {
    const info = JSON.parse(await this.ask(["info", "--format", "{{json .}}"]));
    // Docker's client answers without its engine, with the reason in this list.
    if (info.ServerErrors?.length) throw providerFailed(`docker: ${info.ServerErrors[0]}`, true);
    if (info.OSType !== "linux")
      throw providerFailed("docker runs no linux containers here", false);
    return {
      arch: guestArch(info.Architecture),
      cpus: info.NCPU,
      memoryMiB: Math.floor(info.MemTotal / 2 ** 20),
      limitsCpus: info.CpuCfsQuota,
      limitsMemory: info.MemoryLimit,
    };
  }
}

class Podman extends Engine {
  readonly name = "podman";

  async host(): Promise<RuntimeHost> {
    const { host } = JSON.parse(await this.ask(["info", "--format", "json"]));
    // A rootless podman can lack a controller, and then ignores or refuses its limit.
    const controllers: string[] = host.cgroupControllers ?? [];
    return {
      arch: guestArch(host.arch),
      cpus: host.cpus,
      memoryMiB: Math.floor(host.memTotal / 2 ** 20),
      limitsCpus: controllers.includes("cpu"),
      limitsMemory: controllers.includes("memory"),
    };
  }
}

type AppleContainer = {
  configuration: { id: string; labels: Record<string, string> };
  status: { state: string; startedDate?: string };
};

class AppleContainers extends CommandLine {
  readonly name = "container";
  readonly isolation = "vm";
  readonly wholeCpus = true;

  async host(): Promise<RuntimeHost> {
    const status = JSON.parse(await this.ask(["system", "status", "--format", "json"]));
    if (status.status !== "running")
      throw providerFailed("container's service is not running", true);
    return {
      arch: guestArch(arch() === "x64" ? "amd64" : arch()),
      cpus: status.host.cpus,
      memoryMiB: Math.floor(totalmem() / 2 ** 20),
      limitsCpus: true,
      limitsMemory: true,
    };
  }

  create(container: NewContainer): Promise<void> {
    return this.createWith([], container);
  }

  #found({ configuration, status }: AppleContainer): Found {
    return {
      handle: configuration.id,
      labels: configuration.labels,
      running: status.state === "running",
      ...(status.startedDate && { startedAt: status.startedDate }),
    };
  }

  async inspect(name: string): Promise<Found | undefined> {
    const found = await this.inspected<AppleContainer>(name);
    return found && this.#found(found);
  }

  async list(label: string, value: string): Promise<Found[]> {
    const all: AppleContainer[] = JSON.parse(await this.ask(["list", "--all", "--format", "json"]));
    return all
      .filter(({ configuration }) => configuration.labels[label] === value)
      .map((one) => this.#found(one));
  }

  async remove(handle: string): Promise<void> {
    await this.must(["delete", "--force", handle]);
  }
}

/**
 * `questions` ends the program answering `host` or `list`, and what that started,
 * and no such program starts after it. Work on a container is left to finish.
 */
export const RUNTIMES: Record<RuntimeName, (env?: RuntimeEnv, questions?: Questions) => Runtime> = {
  docker: (env, questions) => new Docker(env, questions),
  podman: (env, questions) => new Podman(env, questions),
  container: (env, questions) => new AppleContainers(env, questions),
};
