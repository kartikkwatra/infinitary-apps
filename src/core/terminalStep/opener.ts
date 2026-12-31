import { spawn } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { outputTail, type TerminalStepResult, type TerminalStepRun } from "@shared/terminalStep";
import type { Systemctl } from "../helper/serviceLifecycle";
import { readSessionDisplay } from "../helper/sessionDisplay";
import { getWorkDisplay, type WorkDisplay } from "../helper/workDisplay";
import { personEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { withoutModulePath } from "../storage/ownerOnly";
import { posixWrapper, powershellWrapper, readStatus, type WrapperWords } from "./wrapper";

/** The words the wrapper prints, from this computer's catalog. */
export function wrapperWords(
  run: Pick<TerminalStepRun, "title" | "folder" | "version">,
): WrapperWords {
  return {
    from: m.terminalStepFrom({ title: run.title }),
    ...(run.folder ? { folder: m.terminalStepFolder({ folder: run.folder }) } : {}),
    ...(run.version
      ? { version: m.terminalStepVersion({ version: run.version.slice(0, 12) }) }
      : {}),
    folderMissing: m.terminalStepFolderMissing(),
    folderVersion: m.terminalStepFolderVersion(),
    folderEdits: m.terminalStepFolderEdits(),
    command: m.terminalStepCommand(),
    press: m.terminalStepPress(),
    notRun: m.terminalStepNotRun(),
    exited: m.terminalStepExited(),
    close: m.terminalStepClose(),
  };
}

/** A program and its arguments that open `file` in the person's own terminal. */
export type OpenCommand = {
  program: string;
  args: string[];
  detached?: boolean;
  /** The arguments are already quoted for cmd.exe, which reads `&` and `^` in a bare path as syntax. */
  windowsVerbatimArguments?: boolean;
  /** Hide the opener's own console; `start` still opens PowerShell's own window. */
  windowsHide?: boolean;
};

/**
 * How each system opens the wrapper (docs/required-actions.md, "A step that
 * runs in your terminal"), through the system's own file opener or terminal,
 * never Apple Events or typed keys: a Mac hands the `.command` file to
 * LaunchServices, which opens it in the person's terminal for that kind of
 * file; Linux starts `$TERMINAL` or the first terminal it finds while a
 * display is there; a Windows PC opens PowerShell in Windows Terminal, or in
 * a console window of its own when Windows Terminal is missing. Undefined:
 * no terminal here (`terminalEnv` has already left out the work mode's own
 * display, where a terminal would wait unseen).
 */
export function openCommand(
  file: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  found: (program: string) => string | undefined,
): OpenCommand | undefined {
  if (platform === "darwin") return { program: "/usr/bin/open", args: [file] };
  if (platform === "win32") {
    // i18n-exempt: PowerShell arguments, not words
    const powershell = ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file];
    const terminal = found("wt.exe");
    if (terminal)
      return { program: terminal, args: ["-w", "new", "powershell.exe", ...powershell] };
    // Started detached, a console program gets no console and PowerShell exits without running
    // the wrapper; `start` gives PowerShell a console of its own whose input waits for Return.
    // Node quotes only arguments holding whitespace or quotes, so cmd.exe would read & and ^ in
    // a bare temp path as syntax; quote every argument here and pass them to cmd.exe verbatim.
    // The wrapper's arguments are PowerShell's own, not words.
    const shell = found("powershell.exe");
    if (!shell) return undefined;
    return {
      program: env.ComSpec ?? "cmd.exe",
      // `start` takes a quoted first argument as its window title; an empty title puts the shell next.
      args: ["/d", "/s", "/c", "start", cmdQuote(""), cmdQuote(shell), ...powershell.map(cmdQuote)],
      detached: false,
      windowsVerbatimArguments: true,
      windowsHide: true,
    };
  }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return undefined;
  const own = env.TERMINAL?.trim();
  const candidates: [string, (program: string) => string[]][] = [
    ...(own ? [[own, () => ["-e", "/bin/sh", file]] as [string, (p: string) => string[]]] : []),
    ["x-terminal-emulator", () => ["-e", "/bin/sh", file]],
    ["gnome-terminal", () => ["--", "/bin/sh", file]],
    ["konsole", () => ["-e", "/bin/sh", file]],
    ["xfce4-terminal", () => ["-x", "/bin/sh", file]],
    ["kitty", () => ["/bin/sh", file]],
    ["alacritty", () => ["-e", "/bin/sh", file]],
    ["xterm", () => ["-e", "/bin/sh", file]],
  ];
  for (const [name, args] of candidates) {
    const program = found(name);
    if (program) return { program, args: args(program) };
  }
  return undefined;
}

/** One cmd.exe argument quoted whatever it holds: cmd.exe reads `&` and `^` in a bare path as syntax. */
function cmdQuote(arg: string): string {
  return `"${arg}"`;
}

/**
 * The environment a person's terminal opens with: the work mode's own
 * display and its key file are the app's, so a terminal never draws there;
 * it gets back the person's display and key file the work mode replaced,
 * and with none it has no X display.
 */
export function terminalEnv(env: NodeJS.ProcessEnv, work?: WorkDisplay): NodeJS.ProcessEnv {
  if (!work || env.DISPLAY !== work.display) return env;
  const { DISPLAY: _display, XAUTHORITY: _xauthority, ...rest } = env;
  return work.session.DISPLAY ? { ...rest, ...work.session } : rest;
}

/**
 * `env` with the desktop session's display as it is now, for a run that
 * started with none: a run the computer started before the desktop would
 * otherwise find no terminal until it next restarts. Never the work mode's own
 * display, and `env` as it was where the session names none either.
 */
async function withLiveDisplay(
  env: NodeJS.ProcessEnv,
  work: WorkDisplay | undefined,
  systemctl: (() => Systemctl | null) | undefined,
): Promise<NodeJS.ProcessEnv> {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return env;
  const session = await readSessionDisplay(systemctl);
  if (work && session.DISPLAY === work.display) {
    delete session.DISPLAY;
    delete session.XAUTHORITY;
  }
  return session.DISPLAY || session.WAYLAND_DISPLAY ? { ...env, ...session } : env;
}

/** The first `name` on PATH, or `name` itself when it is already a path to a program. */
export function onPath(env: NodeJS.ProcessEnv): (name: string) => string | undefined {
  return (name) => {
    if (name.includes("/") || name.includes("\\")) return present(name) ? name : undefined;
    for (const folder of (env.PATH ?? env.Path ?? "").split(delimiter)) {
      if (!folder) continue;
      const path = join(folder, name);
      if (present(path)) return path;
    }
    return undefined;
  };
}

/**
 * Whether a program is at `path`: on Windows an App Execution Alias in
 * WindowsApps is a reparse point whose target Node's stat cannot read
 * (EACCES), so existsSync misses it while lstatSync sees the alias itself.
 */
function present(path: string): boolean {
  if (existsSync(path)) return true;
  if (hostPlatform() !== "win32") return false;
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export type OpenerOptions = {
  platform: NodeJS.Platform;
  /** A program standing in for the system's opener, called with the wrapper's path (journeys). */
  standIn?: string;
  /** The environment to open in; this computer's own unless a test names one. */
  env?: NodeJS.ProcessEnv;
  /** How often the private folder is read for the result. */
  pollMs?: number;
  /** How long on Windows to wait for the wrapper's pid or status before saying no terminal opened. */
  openWaitMs?: number;
  /** How long a run may wait for the person before its outcome is unknown. */
  waitMs?: number;
  signal?: AbortSignal;
  /** Called once a terminal has started with the step, before its result. */
  onOpened?: () => void;
  /** Stands in for the user's systemd, which names the desktop's display on Linux. */
  systemctl?: () => Systemctl | null;
};

const DAY_MS = 86_400_000;
const OPEN_WAIT_MS = 30_000;

/**
 * Opens one step in the person's own terminal and waits for how it ended:
 * a fresh private folder holds the wrapper and, once the person acts, its
 * result; the folder goes once the result is read. Nothing here runs the
 * command: only the wrapper does, after the person's Return.
 */
export async function runInTerminal(
  run: TerminalStepRun,
  options: OpenerOptions,
): Promise<TerminalStepResult> {
  // A Windows terminal is Windows PowerShell, which builds its own module path when it is handed
  // none: the person's own module folders, then Windows', as when they open it themselves. A path
  // handed down from PowerShell 7 names PowerShell 7's copies of modules both ship first, and
  // Windows PowerShell cannot load the Security one (`windowsPowerShellEnv`).
  const base = options.env ?? personEnv();
  const own = options.platform === "win32" ? withoutModulePath(base) : base;
  const work = getWorkDisplay();
  const atStart = terminalEnv(own, work);
  const env =
    options.platform === "linux"
      ? await withLiveDisplay(atStart, work, options.systemctl)
      : atStart;
  const dir = await mkdtemp(join(tmpdir(), "infinitary-step-"));
  try {
    await chmod(dir, 0o700);
    const windows = options.platform === "win32";
    const file = join(dir, windows ? "step.ps1" : "step.command");
    const input = {
      dir,
      command: run.command,
      ...(run.folder ? { folder: run.folder } : {}),
      ...(run.version ? { version: run.version } : {}),
      words: wrapperWords(run),
    };
    await writeFile(file, windows ? powershellWrapper(input) : posixWrapper(input), {
      mode: 0o700,
    });
    const open = options.standIn
      ? { program: options.standIn, args: [file] }
      : openCommand(file, options.platform, env, onPath(env));
    if (!open) return { status: "no-terminal" };
    if (!(await started(open, env))) return { status: "no-terminal" };
    if (windows) {
      const ready = await waitForWrapper(dir, options);
      if (ready === "timeout") return { status: "no-terminal" };
      if (ready === "aborted") return { status: "unknown" };
    }
    options.onOpened?.();
    return await waitForResult(dir, options);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Whether the opener process started: a Mac's `open` and Windows' `start` end once
 * the terminal has the file, and say so by their exit; a Linux terminal keeps
 * running, so starting is all it can say. On Windows the wrapper's pid or status
 * still confirms that PowerShell ran it.
 */
function started(open: OpenCommand, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(open.program, open.args, {
      env,
      stdio: "ignore",
      detached: open.detached ?? true,
      windowsHide: open.windowsHide ?? false,
      windowsVerbatimArguments: open.windowsVerbatimArguments ?? false,
    });
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    child.once("error", () => settle(false));
    child.once("exit", (code) => settle(code === 0));
    child.once("spawn", () => {
      child.unref();
      // A terminal that keeps running has opened; one that ends at once says how by its exit.
      setTimeout(() => settle(child.exitCode === null || child.exitCode === 0), 2_000);
    });
  });
}

async function hasFile(dir: string, name: string): Promise<boolean> {
  try {
    await stat(join(dir, name));
    return true;
  } catch {
    return false;
  }
}

/**
 * Windows' opener returns success once PowerShell has launched, not once it has run the
 * wrapper, and PowerShell may exit before running it, as under a stricter execution policy.
 * Wait a limited time for the wrapper's pid or status; with neither, no terminal opened.
 */
async function waitForWrapper(
  dir: string,
  options: OpenerOptions,
): Promise<"opened" | "timeout" | "aborted"> {
  const deadline = Date.now() + (options.openWaitMs ?? OPEN_WAIT_MS);
  const poll = options.pollMs ?? 1_000;
  while (!options.signal?.aborted) {
    const [pid, status] = await Promise.all([hasFile(dir, "pid"), hasFile(dir, "status")]);
    if (pid || status) return "opened";
    const left = deadline - Date.now();
    if (left <= 0) return "timeout";
    await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(poll, 1), left)));
  }
  return "aborted";
}

async function waitForResult(dir: string, options: OpenerOptions): Promise<TerminalStepResult> {
  const deadline = Date.now() + (options.waitMs ?? DAY_MS);
  const poll = options.pollMs ?? 1_000;
  while (Date.now() < deadline && !options.signal?.aborted) {
    const result = await readResult(dir);
    if (result) return result;
    if (await ended(dir)) {
      // The wrapper may have written its word just before it ended.
      const late = await readResult(dir);
      if (late) return late;
      return existsSync(join(dir, "running"))
        ? { status: "unknown" }
        : { status: "not-run", reason: "closed" };
    }
    await new Promise((resolve) => setTimeout(resolve, poll));
  }
  return { status: "unknown" };
}

/** What the wrapper wrote to `status`, or undefined before it wrote anything. */
async function readResult(dir: string): Promise<TerminalStepResult | undefined> {
  const text = await readFile(join(dir, "status"), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const status = readStatus(text);
  if (!status || status.status === "unknown") return { status: "unknown" };
  if (status.status === "not-run")
    return {
      status: "not-run",
      reason: status.reason as Extract<TerminalStepResult, { status: "not-run" }>["reason"],
      ...(status.head ? { head: status.head } : {}),
    };
  const output = await readFile(join(dir, "output"), "utf8").catch(() => "");
  return { status: "ran", exit: status.exit, output: outputTail(output) };
}

/**
 * Whether the wrapper's own process, named in `pid`, has ended: a terminal
 * killed, or a window closed with no hang-up signal, writes no word of its
 * own. False while the wrapper has not started yet.
 */
async function ended(dir: string): Promise<boolean> {
  const text = await readFile(join(dir, "pid"), "utf8").catch(() => undefined);
  const pid = text === undefined ? Number.NaN : Number(text.trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM: the process is there but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
