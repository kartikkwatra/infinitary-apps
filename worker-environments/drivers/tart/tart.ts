import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { type Platform, providerFailed, refused } from "../../lib/protocol.ts";
import {
  call,
  type Found,
  lastLine,
  type NewContainer,
  type Output,
  type Questions,
  type Runtime,
  type RuntimeEnv,
  type RuntimeHost,
  type Size,
} from "../container/runtimes.ts";

/** The first that starts a suspended Linux guest again, and that takes a network of the caller's own. */
const PAUSES_FROM = [2, 42];
/** Ubuntu waits two minutes for a network it is not given before its agent starts. */
const ANSWER_MS = 300_000;
const ANSWER_ONCE_MS = 5_000;
const LOOK_MS = 200;

export const SIZES = {
  linux: { usual: { cpus: 2, memoryMiB: 4096 }, least: { cpus: 1, memoryMiB: 512 } },
  // Less than this and Tart refuses the size, since macOS does not start in it.
  macos: { usual: { cpus: 4, memoryMiB: 8192 }, least: { cpus: 4, memoryMiB: 4096 } },
} satisfies Record<string, { usual: Size; least: Size }>;

/**
 * Gives Tart a network whose other end nobody reads: no route, no address and
 * no way to this computer. Both ends stay open in Tart's own process, so the
 * network lasts as long as the machine. Node cannot make this kind of socket.
 */
const DEAD_END = `
use Socket;
use Fcntl;
socketpair(my $guest, my $nobody, AF_UNIX, SOCK_DGRAM, PF_UNSPEC) or die "socketpair: $!\\n";
fcntl($_, F_SETFD, 0) or die "fcntl: $!\\n" for $guest, $nobody;
exec @ARGV[0, 1], "--net-fd=" . fileno($guest), @ARGV[2 .. $#ARGV] or die "tart: $!\\n";
`;

const AS_ROOT = `as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }`;

/** <seconds> <the same, as BSD's date takes it>: sets the guest's clock where it differs, and says it. */
const CLOCK = `
${AS_ROOT}
behind=$(($1 - $(date +%s)))
if [ "$behind" -gt 1 ] || [ "$behind" -lt -1 ]; then
  if [ "$(uname)" = Darwin ]; then as_root date -u "$2"; else as_root date -u -s "@$1"; fi >/dev/null
fi
date +%s
`;
const CLOCK_TURNS = 10;

/**
 * After each start and resume, as the guest's own user: makes the workspace,
 * and says the PATH a person's own shell has there, which Tart's agent does
 * not give a command.
 */
const PREPARE = `
${AS_ROOT}
if [ ! -d "$1" ]; then
  top=$1
  while parent=$(dirname -- "$top") && [ ! -e "$parent" ]; do top=$parent; done
  if [ "$parent" = / ] && [ "$(uname)" = Darwin ]; then
    # macOS seals its root folder, and makes there only the links this file names.
    real=$HOME/.workenv$top
    mkdir -p -- "$real" || exit 1
    printf '%s\\t%s\\n' "\${top#/}" "\${real#/}" | as_root tee -a /etc/synthetic.conf >/dev/null || exit 1
    # Its exit code says nothing: the look below does.
    as_root /System/Library/Filesystems/apfs.fs/Contents/Resources/apfs.util -t >/dev/null 2>&1
    [ -d "$top" ] || { echo "macOS did not make $top" >&2; exit 1; }
    mkdir -p -- "$1" || exit 1
  else
    mkdir -p -- "$1" 2>/dev/null || {
      as_root mkdir -p -- "$1" && as_root chown -R "$(id -u):$(id -g)" "$top" || exit 1
    }
  fi
fi
[ -w "$1" ] || { echo "$1 cannot be written by $(id -un)" >&2; exit 1; }
"\${SHELL:-/bin/sh}" -lc 'printf "\\n%s\\n" "$PATH"' 2>/dev/null </dev/null | tail -n 1
`;

/**
 * Held by one caller at a time, whose lock ends with it: a second word to a
 * machine being saved ends it with its memory lost.
 */
const SUSPEND = `
running() { tart get "$1" --format json | tr -d ' \\n' | grep -q '"State":"running"'; }
running "$1" || exit 0
tart suspend "$1" || exit 1
turn=0
while [ "$turn" -lt 600 ] && running "$1"; do
  sleep 0.2
  turn=$((turn + 1))
done
`;

type Machine = { State: "running" | "stopped" | "suspended"; OS: keyof typeof SYSTEMS };
type Kept = {
  os: Platform["os"];
  network: "none" | "open";
  labels: Record<string, string>;
  size: Size;
  /** Made so that it can be suspended, which an older Tart's machine cannot be under a newer one. */
  pauses: boolean;
};

const SYSTEMS = { linux: "linux", darwin: "macos" } as const;
const ABSENT = /does not exist/;
/** macOS holds every program on a Mac to two macOS guests at a time. */
const GUESTS_FULL = /system limit/i;
/** Why an image did not arrive that is not the image's own fault. */
const OUTSIDE = /space|network|timed out|offline|connect/i;
const digits = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/**
 * Tart's machines behind the same driver as containers. Tart keeps no labels,
 * so a machine's name holds its owner, and the rest is in the folder the
 * driver keeps of each id, beside its own record (`FileLedger`).
 */
export class Tart implements Runtime {
  readonly name = "tart";
  readonly isolation = "vm";
  readonly wholeCpus = true;
  readonly #folder: string;
  readonly #ownerLabel: string;
  readonly #env: RuntimeEnv;
  readonly #questions: Questions | undefined;

  constructor(
    /** The ledger's folder. */
    folder: string,
    /** The label that says whose a machine is. */
    ownerLabel: string,
    env: RuntimeEnv = () => process.env,
    /** Ends the program answering `host` or `list`, as `RUNTIMES` says of the containers'. */
    questions?: Questions,
  ) {
    this.#folder = folder;
    this.#ownerLabel = ownerLabel;
    this.#questions = questions;
    // Else a clone may delete the person's other images to make room.
    this.#env = () => ({ ...env(), TART_NO_AUTO_PRUNE: "1" });
  }

  #call(args: readonly string[], timeout?: number): Promise<Output> {
    return call("tart", args, this.#env, undefined, timeout);
  }

  async #must(args: readonly string[], questions?: Questions): Promise<string> {
    const { code, stdout, stderr } = await call("tart", args, this.#env, questions);
    if (code !== 0) throw providerFailed(`tart ${args[0]}: ${lastLine(stderr)}`, true);
    return stdout;
  }

  sizeOf(os: Platform["os"]) {
    return SIZES[os as keyof typeof SIZES];
  }

  async host(): Promise<RuntimeHost> {
    if (process.platform !== "darwin" || process.arch !== "arm64")
      throw providerFailed("Tart needs a Mac with Apple silicon", false);
    const pauses = await this.#pauses(this.#questions);
    return {
      arch: "arm64",
      cpus: availableParallelism(),
      memoryMiB: Math.floor(totalmem() / 2 ** 20),
      limitsCpus: true,
      limitsMemory: true,
      systems: ["linux", "macos"],
      capabilities: {
        base: ["vmImage"],
        workspace: ["inside"],
        folders: false,
        egress: pauses ? ["none", "open"] : ["open"],
        lease: "none",
        methods: [
          "environment/start",
          ...(pauses ? ["environment/pause", "environment/resume"] : []),
        ],
      },
    };
  }

  async #pauses(questions?: Questions): Promise<boolean> {
    const version = (await this.#must(["--version"], questions)).trim();
    const [major = 0, minor = 0] = version.split(".").map(Number);
    const [first = 0, second = 0] = PAUSES_FROM;
    return major > first || (major === first && minor >= second);
  }

  #file(name: string, file: string): string {
    return join(this.#folder, name, file);
  }

  async #read(name: string, file: string): Promise<string | undefined> {
    try {
      return await readFile(this.#file(name, file), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async #write(name: string, file: string, text: string): Promise<void> {
    await mkdir(join(this.#folder, name), { recursive: true, mode: 0o700 });
    const draft = this.#file(name, `draft-${randomUUID()}`);
    await writeFile(draft, text, { mode: 0o600 });
    await rename(draft, this.#file(name, file));
  }

  #machineOf(name: string, owner: string): string {
    return `${this.#prefix(owner)}${name.replace(/^workenv-/, "")}`;
  }

  #prefix(owner: string): string {
    return `workenv-${digits(owner, 16)}-`;
  }

  async create(container: NewContainer): Promise<void> {
    const { name, image, os, network, labels, env, cpus, memoryMiB } = container;
    const machine = this.#machineOf(name, labels[this.#ownerLabel] ?? "");
    const size = { cpus, memoryMiB };
    const kept: Kept = { os, network, labels, size, pauses: await this.#pauses() };
    // Written first: a machine made just before the driver ends is still found.
    await this.#write(name, "kept", JSON.stringify(kept));
    await this.#write(name, "workspace", env.WORKENV_WORKSPACE ?? "/");
    await this.#write(name, "machine", machine);
    const { code, stderr } = await this.#call(["clone", image, machine]);
    if (code !== 0) {
      const why = lastLine(stderr);
      if (OUTSIDE.test(why)) throw providerFailed(`tart clone: ${why}`, true);
      throw refused("base.vmImage", why);
    }
    const made = SYSTEMS[(await this.#get(machine))?.OS ?? "linux"];
    if (made !== os) {
      await this.remove(name);
      throw refused("platform.os", `the image is a ${made} guest`);
    }
  }

  async #get(machine: string, questions?: Questions): Promise<Machine | undefined> {
    const args = ["get", machine, "--format", "json"];
    const { code, stdout, stderr } = await call("tart", args, this.#env, questions);
    if (code === 0) return JSON.parse(stdout) as Machine;
    if (ABSENT.test(stderr)) return undefined;
    throw providerFailed(`tart get: ${lastLine(stderr)}`, true);
  }

  async inspect(name: string, questions?: Questions): Promise<Found | undefined> {
    const machine = await this.#read(name, "machine");
    const made = machine && (await this.#get(machine, questions));
    if (!made) return undefined;
    const { labels } = await this.#kept(name);
    return {
      handle: name,
      labels,
      running: made.State === "running",
      paused: made.State === "suspended",
      ...((await this.#read(name, "started")) !== undefined && { startedAt: "before" }),
    };
  }

  async #kept(name: string): Promise<Kept> {
    return JSON.parse((await this.#read(name, "kept")) as string) as Kept;
  }

  async list(_label: string, owner: string): Promise<Found[]> {
    const args = ["list", "--source", "local", "--format", "json"];
    const all = JSON.parse(await this.#must(args, this.#questions)) as { Name: string }[];
    const prefix = this.#prefix(owner);
    const found = await Promise.all(
      all
        .filter(({ Name }) => Name.startsWith(prefix))
        .map(({ Name }) => this.inspect(`workenv-${Name.slice(prefix.length)}`, this.#questions)),
    );
    return found.filter((one) => one !== undefined);
  }

  async run(handle: string, script: string, args: readonly string[] = []): Promise<Output> {
    const path = await this.#read(handle, "path");
    // i18n-exempt: a shell script
    const inside = path ? `PATH=$1; export PATH; shift\n${script}` : script;
    const words = ["/bin/sh", "-c", inside, "workenv", ...(path ? [path] : []), ...args];
    return this.#call(["exec", await this.#machine(handle), ...words]);
  }

  async #machine(name: string): Promise<string> {
    return (await this.#read(name, "machine")) as string;
  }

  /** The machine's own process, which no driver's end may end. */
  async start(handle: string): Promise<void> {
    const machine = await this.#machine(handle);
    const { network, pauses, size } = await this.#kept(handle);
    // Here and not at create, which can be cut short after its clone.
    if ((await this.#read(handle, "started")) === undefined) {
      const { cpus, memoryMiB } = size;
      await this.#must(["set", machine, "--cpu", String(cpus), "--memory", String(memoryMiB)]);
    }
    const args = [
      "tart",
      "run",
      ...["--no-graphics", "--no-audio", "--no-clipboard"],
      ...(pauses ? ["--suspendable"] : []),
      machine,
    ];
    const [command = "", ...rest] =
      network === "none" ? ["/usr/bin/perl", "-e", DEAD_END, ...args] : args;
    const said = this.#file(handle, `run-${randomUUID()}.log`);
    const log = openSync(said, "w", 0o600);
    const child = spawn(command, rest, {
      detached: true,
      stdio: ["ignore", log, log],
      env: this.#env(),
    });
    closeSync(log);
    child.unref();
    let over = false;
    child.once("error", () => (over = true));
    child.once("exit", () => (over = true));
    try {
      await this.#answers(machine, () => over);
    } catch (error) {
      const why = lastLine(await readFile(said, "utf8").catch(() => ""));
      if (over && GUESTS_FULL.test(why))
        throw providerFailed(
          "macOS runs at most two macOS guests at a time on one Mac, and both places are taken",
          true,
        );
      if (over && why) throw providerFailed(`tart run: ${why}`, true);
      throw error;
    } finally {
      // Tart writes on to it, and nobody reads that.
      await rm(said, { force: true });
    }
  }

  /** Waits until the guest runs a command. `over` says that the process this driver started for it has ended. */
  async #answers(machine: string, over: () => boolean = () => true): Promise<void> {
    const until = Date.now() + ANSWER_MS;
    while (Date.now() < until) {
      const said = await this.#call(["exec", machine, "/usr/bin/true"], ANSWER_ONCE_MS);
      if (said.code === 0) return;
      // Another caller's process can hold the machine, and this one's then ends at once.
      if (over() && (await this.#get(machine))?.State !== "running")
        throw providerFailed("the machine is not running", true);
      await setTimeout(LOOK_MS);
    }
    throw providerFailed("Tart's agent in the guest does not answer", true);
  }

  async prepare(handle: string, path: string): Promise<void> {
    await this.#answers(await this.#machine(handle));
    // Here and not at start: a driver can end while its machine boots, and the next finds it running.
    await this.#write(handle, "started", "");
    await this.#setClock(handle);
    const { code, stdout, stderr } = await this.run(handle, PREPARE, [path]);
    if (code !== 0) throw refused("workspace.path", lastLine(stderr) || "it cannot be made");
    await this.#write(handle, "path", stdout.trim());
  }

  /**
   * The clock stood still while the machine did. A guest just resumed can take
   * seconds to run a command, and the time it was sent is then old by as much.
   */
  async #setClock(handle: string): Promise<void> {
    for (let turn = 0; turn < CLOCK_TURNS; turn++) {
      const now = new Date();
      const stamp = now.toISOString().replace(/\D/g, "");
      // Month, day, hour, minute, year, second.
      const bsd = `${stamp.slice(4, 12)}${stamp.slice(0, 4)}.${stamp.slice(12, 14)}`;
      const seconds = String(Math.floor(now.getTime() / 1000));
      const { stdout } = await this.run(handle, CLOCK, [seconds, bsd]);
      if (Math.abs(Number(stdout.trim() || Number.NaN) - Date.now() / 1000) < 2) return;
    }
    throw providerFailed("the guest's clock could not be set", true);
  }

  async pause(handle: string): Promise<void> {
    const machine = await this.#machine(handle);
    if (!(await this.#kept(handle)).pauses)
      throw refused("id", "an older Tart made this machine, and it cannot be paused");
    const args = [
      "-k",
      this.#file(handle, "pausing"),
      "/bin/sh",
      "-c",
      SUSPEND,
      "workenv",
      machine,
    ];
    const { code, stderr } = await call("/usr/bin/lockf", args, this.#env);
    if (code !== 0) throw providerFailed(`tart suspend: ${lastLine(stderr)}`, true);
    const state = (await this.#get(machine))?.State;
    if (state === "running") throw providerFailed("the machine was not paused in time", true);
    if (state !== "suspended")
      throw providerFailed("the machine ended as it was being paused", false);
  }

  resume(handle: string): Promise<void> {
    return this.start(handle);
  }

  async remove(handle: string): Promise<void> {
    const machine = await this.#machine(handle);
    for (let turn = 0; ; turn++) {
      // Not running is the common case after a pause or a stop, and no failure.
      await this.#call(["stop", "--timeout", "0", machine]);
      const { code, stderr } = await this.#call(["delete", machine]);
      if (code === 0 || ABSENT.test(stderr)) break;
      // A start that was on its way can have run it in between.
      if (turn === 5) throw providerFailed(`tart delete: ${lastLine(stderr)}`, true);
      await setTimeout(LOOK_MS);
    }
  }
}
