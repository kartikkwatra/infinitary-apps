import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostEnv } from "../hostEnv";

/**
 * The GitHub Codespaces a run is sent to (docs/heavy-runs.md, "Running on
 * GitHub"), reached through the person's own GitHub CLI sign-in. Every
 * machine belongs to their private `infinitary-runs` repository, so the
 * token GitHub puts on it can write only there.
 */

export const RUNS_REPOSITORY = "infinitary-runs";
/** GitHub stops a machine this long idle, the backstop for an app that quit. */
export const MACHINE_IDLE_MINUTES = 30;
/** A stopped machine keeps its caches this long, then GitHub deletes it. */
const MACHINE_KEPT_MINUTES = 3 * 24 * 60;
const MACHINE_START_MS = 6 * 60_000;
/** A setup or one transfer may take this long. */
const REMOTE_MS = 30 * 60_000;
const OUTPUT_MAX_BYTES = 32 * 1024 * 1024;

export type RunMachine = {
  name: string;
  cores: number;
  /** What a refusal calls it: one of the person's own computers by its name. Absent for GitHub's machine. */
  label?: string;
  /**
   * The folder its copy of an absolute path starts under: none on GitHub's
   * machine, which lays a checkout at its own path, and a cache folder on one
   * of the person's own computers, whose folders are not the app's to make.
   */
  root?: string;
  /** Runs a bash script there. */
  run: (script: string, signal?: AbortSignal) => Promise<{ code: number; stdout: string }>;
  /** Copies `files`, paths under `folder`, into `to` there. */
  send: (folder: string, to: string, files: string[], signal?: AbortSignal) => Promise<void>;
  /** Unpacks `paths`, under `from` there, into `into` here. */
  fetch: (from: string, paths: string[], into: string, signal?: AbortSignal) => Promise<void>;
};

/** What a refusal served to the crewmate calls the machine. */
// i18n-exempt: served to the crewmate by the load command
export const machineName = (machine: Pick<RunMachine, "label">): string =>
  machine.label ?? "GitHub's machine";

export type CodespacesAccount = {
  login: string;
  /** GitHub's free core-hours a month for this account's plan. */
  freeCoreHours: number;
  /** What GitHub says this month used, where the sign-in may read it. */
  usedCoreHours?: number;
};

export type Codespaces = {
  /** The signed-in account with its private runs repository, or why none. */
  account: () => Promise<CodespacesAccount | { why: string }>;
  /**
   * A started machine of at least `cores`, reachable over ssh. `named` hears of
   * it before the wait for it to start, so a machine given up on meanwhile is
   * still counted and stopped.
   */
  open: (
    cores: number,
    named: (name: string, cores: number) => Promise<void>,
    signal: AbortSignal,
  ) => Promise<RunMachine>;
  /** The same machine again after a restart, started if GitHub stopped it. */
  reopen: (name: string, signal: AbortSignal) => Promise<RunMachine>;
  /** The machine if it is up; a stopped one is left stopped and answers none. */
  running: (name: string, signal: AbortSignal) => Promise<RunMachine | undefined>;
  stop: (name: string) => Promise<void>;
};

export const shellQuote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** The month's core-hours in GitHub's usage summary, or undefined when it names none. */
export function usedCoreHours(summary: unknown): number | undefined {
  const items = (summary as { usageItems?: unknown }).usageItems;
  if (!Array.isArray(items)) return undefined;
  let used = 0;
  for (const item of items as Record<string, unknown>[]) {
    if (!/codespaces/i.test(String(item.product))) continue;
    const quantity = Number(item.grossQuantity);
    const unit = String(item.unitType);
    const cores = Number(/(\d+)[ _-]?core/i.exec(String(item.sku))?.[1]);
    if (!Number.isFinite(quantity)) continue;
    if (/core[ _-]?hours?/i.test(unit)) used += quantity;
    else if (/hour/i.test(unit) && Number.isFinite(cores)) used += quantity * cores;
  }
  return used;
}

type Listed = { name: string; display_name: string; state: string };

export function ghCodespaces(options: {
  /** The GitHub CLI, or none when it is not installed. */
  program: () => string | undefined;
  /** Where the ssh settings of each machine are kept. */
  folder: string;
  /** Names this computer's machines apart from another's on the same account. */
  install: () => Promise<string>;
}): Codespaces {
  const gh = (args: string[], signal?: AbortSignal): Promise<string> => {
    const program = options.program();
    if (!program) return Promise.reject(new Error("GitHub CLI is not installed"));
    return new Promise((resolve, reject) => {
      execFile(
        program,
        args,
        { env: hostEnv(), timeout: 2 * 60_000, maxBuffer: OUTPUT_MAX_BYTES, signal },
        (error, stdout, stderr) => {
          if (!error) return resolve(stdout);
          const said = String(stderr).trim().split("\n")[0];
          reject(new Error(said || error.message));
        },
      );
    });
  };
  const api = async <T>(path: string, args: string[] = [], signal?: AbortSignal): Promise<T> => {
    const text = await gh(["api", path, ...args], signal);
    return (text.trim() ? JSON.parse(text) : {}) as T;
  };
  const login = async () =>
    (await api<{ login: string; plan?: { name?: string } }>("user")) as {
      login: string;
      plan?: { name?: string };
    };

  const displayName = async (cores: number) => `infinitary-${await options.install()}-${cores}core`;

  const machineCores = async (name: string, signal: AbortSignal) =>
    (await api<{ machine?: { cpus: number } }>(`user/codespaces/${name}`, [], signal)).machine
      ?.cpus;

  const available = async (name: string, signal: AbortSignal) => {
    const until = Date.now() + MACHINE_START_MS;
    let started = false;
    for (;;) {
      const { state } = await api<{ state: string }>(`user/codespaces/${name}`, [], signal);
      if (state === "Available") return;
      if (state === "Shutdown" && !started) {
        await api(`user/codespaces/${name}/start`, ["-X", "POST"], signal);
        started = true;
      }
      if (/Failed|Deleted|Archived|Unavailable/.test(state))
        throw new Error(`GitHub's machine reads ${state}`);
      if (Date.now() > until) throw new Error("GitHub's machine did not start in time");
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      signal.throwIfAborted();
    }
  };

  const reach = async (name: string, cores: number, signal: AbortSignal): Promise<RunMachine> => {
    await available(name, signal);
    const config = await gh(["codespace", "ssh", "--config", "-c", name], signal);
    const host = /^Host (\S+)/m.exec(config)?.[1];
    if (!host) throw new Error("GitHub CLI gave no ssh settings for the machine");
    await mkdir(options.folder, { recursive: true, mode: 0o700 });
    const file = join(options.folder, `${name}.ssh`);
    await writeFile(file, config, { mode: 0o600 });
    const sockets = await socketsFolder(await options.install());
    const machine = sshMachine({ name, cores, options: ["-F", file], host, sockets });
    // The machine answers ssh some seconds after GitHub reads it available.
    for (let attempt = 0; ; attempt++) {
      const { code } = await machine.run("true", signal);
      if (code === 0) return machine;
      if (attempt >= 10) throw new Error("GitHub's machine does not answer over ssh");
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
  };

  return {
    account: async () => {
      let user: { login: string; plan?: { name?: string } };
      try {
        user = await login();
        const repo = await api<{ private?: boolean }>(`repos/${user.login}/${RUNS_REPOSITORY}`);
        if (repo.private !== true)
          // i18n-exempt: served to the crewmate by the load command
          return { why: `${user.login}/${RUNS_REPOSITORY} is not a private repository` };
        // Refused without the codespace permission.
        await api(`repos/${user.login}/${RUNS_REPOSITORY}/codespaces`);
      } catch (error) {
        // i18n-exempt: served to the crewmate by the load command
        return { why: `GitHub could not be reached (${(error as Error).message})` };
      }
      const used = await api<unknown>(
        `users/${user.login}/settings/billing/usage/summary?product=Codespaces`,
      ).then(usedCoreHours, () => undefined);
      return {
        login: user.login,
        freeCoreHours: user.plan?.name === "pro" ? 180 : 120,
        ...(used === undefined ? {} : { usedCoreHours: used }),
      };
    },
    open: async (cores, named, signal) => {
      const { login: owner } = await login();
      const repo = `repos/${owner}/${RUNS_REPOSITORY}`;
      const wanted = await displayName(cores);
      const { codespaces } = await api<{ codespaces: Listed[] }>(`${repo}/codespaces`, [], signal);
      const kept = codespaces.find((one) => one.display_name === wanted);
      if (kept) {
        const size = (await machineCores(kept.name, signal)) ?? cores;
        await named(kept.name, size);
        return reach(kept.name, size, signal);
      }
      const { machines } = await api<{ machines: { name: string; cpus: number }[] }>(
        `${repo}/codespaces/machines`,
        [],
        signal,
      );
      const [machine] = machines.filter((one) => one.cpus >= cores).sort((a, b) => a.cpus - b.cpus);
      if (!machine) throw new Error(`GitHub offers this account no ${cores}-core machine`);
      const made = await api<Listed>(
        `${repo}/codespaces`,
        [
          "-X",
          "POST",
          "-f",
          `machine=${machine.name}`,
          "-f",
          `display_name=${wanted}`,
          "-F",
          `idle_timeout_minutes=${MACHINE_IDLE_MINUTES}`,
          "-F",
          `retention_period_minutes=${MACHINE_KEPT_MINUTES}`,
        ],
        // Never cut short: GitHub makes the machine either way, and its name must be heard.
      );
      await named(made.name, machine.cpus);
      signal.throwIfAborted();
      return reach(made.name, machine.cpus, signal);
    },
    reopen: async (name, signal) => reach(name, (await machineCores(name, signal)) ?? 0, signal),
    running: async (name, signal) => {
      const { state } = await api<{ state: string }>(`user/codespaces/${name}`, [], signal);
      if (state !== "Available") return undefined;
      return reach(name, (await machineCores(name, signal)) ?? 0, signal);
    },
    stop: async (name) => {
      await api(`user/codespaces/${name}/stop`, ["-X", "POST"]);
    },
  };
}

/**
 * A folder only this user reads, under `/tmp` and not the temporary folder: a
 * socket's path holds about a hundred bytes, and macOS's temporary folder
 * alone is half of them.
 */
export async function socketsFolder(install: string): Promise<string> {
  const folder = `/tmp/infinitary-cs-${install}`;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  // Refused when another user made the folder first.
  await chmod(folder, 0o700);
  return folder;
}

/** One machine over `ssh`, reached by `options`, files by `rsync` and `tar`. */
export function sshMachine({
  host,
  sockets,
  ...machine
}: Pick<RunMachine, "name" | "cores" | "label" | "root"> & {
  options: string[];
  host: string;
  sockets: string;
}): RunMachine {
  const { options: reach, ...named } = machine;
  const options = [
    ...reach,
    "-o",
    "ControlMaster=auto",
    "-o",
    `ControlPath=${join(sockets, "%C")}`,
    "-o",
    "ControlPersist=60",
    // No environment value or agent of this computer goes along.
    "-o",
    "SendEnv=-*",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ConnectTimeout=30",
    "-o",
    "ServerAliveInterval=15",
  ];
  // i18n-exempt: the shell that reads a script on the other machine
  const run: RunMachine["run"] = (script, signal) =>
    piped("ssh", [...options, host, "bash -s"], script, signal);
  return {
    ...named,
    run,
    send: async (folder, to, files, signal) => {
      // rsync splits this itself and knows both quotes but no escape. A remembered
      // host key's option quotes its path, so such a word takes the other quote.
      const shell = ["ssh", ...options]
        .map((word) => (word.includes('"') ? `'${word}'` : `"${word}"`))
        .join(" ");
      const { code } = await piped(
        "rsync",
        [
          "-a",
          "--checksum",
          "--from0",
          "--files-from=-",
          "-e",
          shell,
          `${folder}/`,
          `${host}:${to}/`,
        ],
        files.join("\0"),
        signal,
      );
      if (code !== 0) throw new Error(`The files could not be sent to ${machineName(named)}`);
    },
    // i18n-exempt: a shell command for the other machine
    fetch: (from, paths, into, signal) =>
      untar(
        "ssh",
        [
          ...options,
          host,
          `tar -C ${shellQuote(from)} -czf - -- ${paths.map(shellQuote).join(" ")}`,
        ],
        into,
        signal,
      ),
  };
}

/** Runs a script there, refusing with `what` and the last it printed when it fails. */
export async function scriptOn(
  machine: RunMachine,
  script: string,
  signal: AbortSignal | undefined,
  what: string,
): Promise<string> {
  const { code, stdout } = await machine.run(script, signal);
  if (code !== 0) {
    const last = stdout.trim().split("\n").slice(-3).join(" ").slice(-300);
    throw new Error(`${what}${last ? ` (${last})` : ""}`);
  }
  return stdout;
}

/** A program fed `input`, answering its exit code and output. */
export function piped(
  program: string,
  args: string[],
  input: string,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      { env: hostEnv(), timeout: REMOTE_MS, maxBuffer: OUTPUT_MAX_BYTES, signal },
      (error, stdout) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (!error) resolve({ code: 0, stdout });
        else if (typeof code === "number") resolve({ code, stdout });
        else reject(error);
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** Unpacks the archive a program writes. */
export async function untar(
  program: string,
  args: string[],
  into: string,
  signal?: AbortSignal,
): Promise<void> {
  const env = hostEnv();
  const source = spawn(program, args, { env, signal, stdio: ["ignore", "pipe", "ignore"] });
  const tar = spawn("tar", ["-xzf", "-", "--no-same-owner"], {
    cwd: into,
    env,
    signal,
    stdio: ["pipe", "ignore", "ignore"],
  });
  tar.stdin.on("error", () => {});
  source.stdout.pipe(tar.stdin);
  const codes = await Promise.all([source, tar].map((child) => once(child, "close")));
  if (codes.some(([code]) => code !== 0))
    throw new Error("The result files could not be brought back");
}
