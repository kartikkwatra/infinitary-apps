import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { said, saidLine } from "@shared/i18n/said";
import { hostEnv } from "../hostEnv";
import type { readReceiptProcess } from "../placed/processResources";
import { hostPlatform } from "../platform";

/**
 * The privacy watch (docs/macos-privacy.md, INF-1217 direction A): macOS
 * asks "Infinitary would like to access data from other apps" when a
 * crewmate's search walks into another app's folder, and the crewmate's
 * command waits until a person answers or stops it. The crewmate never sees the
 * dialog, so the app reads macOS's own privacy log while it runs, finds
 * the task whose process asked, and writes on that task's timeline that it
 * waits on macOS, then the answer or the person’s decision to stop.
 *
 * Every line it reads is macOS's (tccd's `AUTHREQ_*` lines): a request's
 * context names its service, its attribution names the app macOS holds
 * responsible and the process that reached the data, and its result names
 * the answer. A request is this app's when its responsible process is
 * this one.
 */

export const SYSTEM_LOG = "/usr/bin/log";

/** The service behind "access data from other apps" (`NSAppDataUsageDescription`). */
export const APP_DATA_SERVICE = "kTCCServiceSystemPolicyAppData";

/** What the watch asks the log for: every request line tccd writes, as JSON. */
export const PRIVACY_LOG_ARGS = [
  "stream",
  "--style",
  "ndjson",
  "--predicate",
  'subsystem == "com.apple.TCC" AND category == "access" AND eventMessage BEGINSWITH "AUTHREQ_"',
] as const;

export type PrivacyLogLine =
  /** `preflight` marks a request that only asks whether the permission is held. */
  | { kind: "context"; request: string; service: string; preflight: boolean }
  /** `program` is the file of the process that reached the data. */
  | {
      kind: "attribution";
      request: string;
      responsible: number;
      /** The file of the app that started the program, still named once that app has ended. */
      startedBy?: string;
      accessing: number;
      program?: string;
    }
  | { kind: "result"; request: string; answer: PrivacyAnswer };

/** macOS's answer to a request: its `authValue`, 0 refused and 2 allowed. */
export type PrivacyAnswer = "allowed" | "refused" | "other";

function messageOf(line: string): string | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(line) as { eventMessage?: unknown };
    return typeof parsed.eventMessage === "string" ? parsed.eventMessage : undefined;
  } catch {
    return undefined;
  }
}

export function readPrivacyLogLine(line: string): PrivacyLogLine | undefined {
  const message = messageOf(line.trim());
  if (!message) return undefined;
  const request = /^AUTHREQ_[A-Z]+: msgID=([^,\s]+),/.exec(message)?.[1];
  if (!request) return undefined;
  if (message.startsWith("AUTHREQ_CTX:")) {
    const service = /\bservice=([A-Za-z]+)/.exec(message)?.[1];
    if (!service) return undefined;
    return { kind: "context", request, service, preflight: /\bpreflight=yes\b/.test(message) };
  }
  if (message.startsWith("AUTHREQ_ATTRIBUTION:")) {
    const held = /responsible=\{TCCDProcess: ([^}]*)\}/.exec(message)?.[1];
    const responsible = held && /\bpid=(\d+)/.exec(held)?.[1];
    const startedBy = held && /\bresponsible_path=(.+?)(?:, binary_path=|$)/.exec(held)?.[1];
    // A process that asks for itself is named as `requesting` alone.
    const reached =
      /accessing=\{TCCDProcess: ([^}]*)\}/.exec(message)?.[1] ??
      /requesting=\{TCCDProcess: ([^}]*)\}/.exec(message)?.[1];
    const accessing = reached && /\bpid=(\d+)/.exec(reached)?.[1];
    if (!responsible || !accessing) return undefined;
    const program = /\bbinary_path=(.+)$/.exec(reached)?.[1];
    return {
      kind: "attribution",
      request,
      responsible: Number(responsible),
      ...(startedBy ? { startedBy } : {}),
      accessing: Number(accessing),
      ...(program ? { program } : {}),
    };
  }
  if (message.startsWith("AUTHREQ_RESULT:")) {
    const value = /\bauthValue=(\d+)/.exec(message)?.[1];
    if (value === undefined) return undefined;
    const answer = value === "2" ? "allowed" : value === "0" ? "refused" : "other";
    return { kind: "result", request, answer };
  }
  return undefined;
}

/** The words a task's timeline carries, owned here (docs/macos-privacy.md). */
export const PRIVACY_WORDS = {
  waiting:
    "Waiting on macOS: this task's search reached another app's data, and macOS asks you whether to allow it. The search waits for your answer.",
  answered: {
    allowed: "macOS has your answer, Allow, and this task's search goes on.",
    refused:
      "macOS has your answer, Don't Allow, and this task's search goes on without that app's data.",
    other: "macOS has an answer, and this task's search goes on.",
  },
  /** The log reader ended while the question was open, so its answer is never heard. */
  unheard:
    "The app stopped reading macOS's privacy log, so it cannot tell when macOS has your answer. The search goes on once you answer.",
} as const;

export type ProcessReader = {
  parent(pid: number): Promise<number | undefined>;
  cwd(pid: number): Promise<string | undefined>;
};

function run(file: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((done) => {
    execFile(file, [...args], { env: hostEnv(), timeout: 5_000 }, (error, stdout) =>
      done(error ? undefined : stdout),
    );
  });
}

/** macOS's own `ps` and `lsof`, which read a process of this user without a password. */
export const systemProcessReader: ProcessReader & {
  command(pid: number): Promise<string | undefined>;
} = {
  parent: async (pid) => {
    const out = await run("/bin/ps", ["-o", "ppid=", "-p", String(pid)]);
    const parent = Number(out?.trim());
    return Number.isInteger(parent) && parent > 0 ? parent : undefined;
  },
  // `-ww` keeps ps from cutting a long command line short.
  command: (pid) => run("/bin/ps", ["-ww", "-o", "args=", "-p", String(pid)]),
  cwd: async (pid) => {
    const out = await run("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
    return out
      ?.split("\n")
      .find((line) => line.startsWith("n"))
      ?.slice(1);
  },
};

/** A live task and the folder its crewmate works in. */
export type TaskPlace = { taskId: string; dir: string };

/**
 * The task whose process reached the data: the process, or the nearest of
 * its parents, works inside that task's working copy. A crewmate's own
 * program starts there and so does every command it runs, so a command
 * that moved elsewhere is still found through its parent. The walk stops
 * at this app, which is every crewmate's parent. macOS names a folder by
 * its real path (`/private/var/...` for `/var/...`), so a task's folder is
 * compared by its real path too.
 */
export async function taskOfProcess(
  pid: number,
  options: { reader: ProcessReader; places: readonly TaskPlace[]; self: number },
): Promise<string | undefined> {
  if (options.places.length === 0) return undefined;
  const places = await Promise.all(
    options.places.map(async (place) => ({
      ...place,
      dir: await realpath(place.dir).catch(() => resolve(place.dir)),
    })),
  );
  const seen = new Set<number>();
  let at: number | undefined = pid;
  while (at !== undefined && at > 1 && at !== options.self && !seen.has(at)) {
    seen.add(at);
    const cwd = await options.reader.cwd(at);
    if (cwd) {
      const folder = resolve(cwd);
      const found = places.find(
        (place) => folder === place.dir || folder.startsWith(place.dir + sep),
      );
      if (found) return found.taskId;
    }
    at = await options.reader.parent(at);
  }
  return undefined;
}

/** One run of the log reader: each line it prints, then its end. */
export type PrivacyLogRun = (heard: { line: (text: string) => void; ended: () => void }) => {
  stop: () => void;
};

/** Runs the log reader (`SYSTEM_LOG`, or a development run's stand-in) with the watch's arguments. */
export function runPrivacyLog(program: string): PrivacyLogRun {
  return (heard) => {
    let ended = false;
    const child = spawn(program, [...PRIVACY_LOG_ARGS], {
      env: hostEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    });
    let rest = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (ended) return;
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) heard.line(line);
    });
    const end = () => {
      if (ended) return;
      ended = true;
      heard.ended();
    };
    child.on("error", end);
    child.on("close", end);
    return {
      stop: () => {
        ended = true;
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      },
    };
  };
}

/** How soon an ended log reader is begun again: 5 seconds, doubling to 5 minutes. */
const RESTART_FIRST_MS = 5_000;
const RESTART_MOST_MS = 5 * 60_000;

/**
 * One reader of macOS's log for every watch on a computer. A reader that ends
 * is begun again, since a program could open the microphone unseen while none
 * runs. An account that may not read the log ends it at once every time, so
 * the wait doubles until a reader has lasted as long as the longest wait.
 */
export function sharedPrivacyLog(run: PrivacyLogRun): PrivacyLogRun {
  const listeners = new Set<Parameters<PrivacyLogRun>[0]>();
  let running: { stop: () => void } | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let wait = RESTART_FIRST_MS;
  const begin = (): void => {
    again = undefined;
    const began = Date.now();
    running = run({
      line: (text) => {
        for (const heard of listeners) heard.line(text);
      },
      ended: () => {
        running = undefined;
        if (Date.now() - began >= RESTART_MOST_MS) wait = RESTART_FIRST_MS;
        again = setTimeout(begin, wait);
        again.unref();
        wait = Math.min(wait * 2, RESTART_MOST_MS);
        for (const heard of listeners) heard.ended();
      },
    });
  };
  return (heard) => {
    listeners.add(heard);
    if (!running && !again) begin();
    return {
      stop: () => {
        listeners.delete(heard);
        if (listeners.size > 0) return;
        clearTimeout(again);
        again = undefined;
        running?.stop();
        running = undefined;
      },
    };
  };
}

/**
 * This computer's privacy log, or undefined where the system keeps none: a
 * test's or a development run's stand-in for the reader where it names one, so
 * no test reads the Mac it runs on (docs/macos-privacy.md, "Stand-ins").
 */
export function privacyLogHere(standIn: string | undefined): PrivacyLogRun | undefined {
  const program = standIn || (hostPlatform() === "darwin" ? SYSTEM_LOG : undefined);
  return program ? sharedPrivacyLog(runPrivacyLog(program)) : undefined;
}

type Request = {
  token: string;
  pid: number;
  started?: string;
  taskId?: string;
  looked: boolean;
  answer?: PrivacyAnswer;
  waiting: boolean;
};

/**
 * The watch itself: it reads each request line, keeps the app-data
 * requests this app is responsible for, and writes a task's waiting line
 * when its first request still has no answer once the task is found, and
 * its answered line when its last waiting request has one. A request
 * macOS answers at once, from an earlier choice, showed no dialog and
 * writes nothing.
 */
export class AppDataWatch {
  private readonly services = new Map<string, string>();
  private readonly requests = new Map<string, Request>();
  private readonly waiting = new Map<string, Set<string>>();
  private running: { stop: () => void } | undefined;

  constructor(
    private readonly options: {
      run: PrivacyLogRun;
      /** This app's process: macOS names it as responsible for a crewmate's request. */
      self: number;
      processOf?: typeof readReceiptProcess;
      stopProcess?: (pid: number) => void;
      findTask: (pid: number) => Promise<string | undefined>;
      note: (taskId: string, text: string, facts: Record<string, unknown>) => void;
    },
  ) {}

  waitingOn(taskId: string): string | undefined {
    const id = this.waiting.get(taskId)?.values().next().value;
    return id ? this.requests.get(id)?.token : undefined;
  }

  async stopCommand(taskId: string, token: string): Promise<boolean> {
    const id = this.waiting.get(taskId)?.values().next().value;
    const request = id && this.requests.get(id);
    if (
      !id ||
      !request ||
      request.token !== token ||
      !request.started ||
      request.pid <= 1 ||
      request.pid === this.options.self
    )
      return false;
    const { pid } = request;
    if ((await this.options.findTask(pid)) !== taskId) return false;
    const current = await this.options.processOf?.(pid);
    if (
      !current ||
      current.exited ||
      current.started !== request.started ||
      this.requests.get(id) !== request
    )
      return false;
    try {
      if (this.options.stopProcess) this.options.stopProcess(pid);
      else process.kill(pid, "SIGKILL");
    } catch {
      return false;
    }
    const open = this.waiting.get(taskId);
    for (const key of open ?? []) {
      if (this.requests.get(key)?.pid !== pid) continue;
      this.requests.delete(key);
      open?.delete(key);
    }
    if (!open?.size) this.waiting.delete(taskId);
    const stopped = open?.size ? undefined : saidLine(said("accountsPrivacyStopped"));
    this.options.note(taskId, stopped?.text ?? PRIVACY_WORDS.waiting, {
      macosPrivacy: stopped ? "stopped" : "waiting",
      service: APP_DATA_SERVICE,
      ...(stopped ? { said: stopped.said } : {}),
    });
    return true;
  }

  start(): void {
    if (this.running) return;
    this.running = this.options.run({
      line: (text) => this.heard(text),
      ended: () => this.unheard(),
    });
  }

  dispose(): void {
    this.services.clear();
    this.requests.clear();
    this.waiting.clear();
    this.running?.stop();
    this.running = undefined;
  }

  /** One line of the log, as it arrives. */
  heard(text: string): void {
    const line = readPrivacyLogLine(text);
    if (!line) return;
    if (line.kind === "context") {
      if (line.service === APP_DATA_SERVICE) this.services.set(line.request, line.service);
      return;
    }
    if (line.kind === "attribution") {
      if (!this.services.delete(line.request)) return;
      if (line.responsible !== this.options.self) return;
      const request: Request = {
        token: randomUUID(),
        pid: line.accessing,
        looked: false,
        waiting: false,
      };
      this.requests.set(line.request, request);
      const found = this.options.findTask(line.accessing);
      const stamped = this.options.processOf
        ? Promise.all([found, this.options.processOf(line.accessing)]).then(([taskId, process]) => {
            if (process && !process.exited) request.started = process.started;
            return taskId;
          })
        : found;
      void stamped.then(
        (taskId) => this.found(line.request, request, taskId),
        () => this.found(line.request, request, undefined),
      );
      return;
    }
    this.services.delete(line.request);
    const request = this.requests.get(line.request);
    if (!request) return;
    request.answer = line.answer;
    if (request.looked) this.settle(line.request, request);
  }

  /**
   * The log reader ended on its own: no open question's answer will be
   * heard, so each task still waiting gets a line saying so instead of
   * keeping its waiting line for good, and a lookup still running writes
   * nothing.
   */
  private unheard(): void {
    this.services.clear();
    this.requests.clear();
    const open = [...this.waiting.keys()];
    this.waiting.clear();
    for (const taskId of open) {
      this.options.note(taskId, PRIVACY_WORDS.unheard, {
        macosPrivacy: "unheard",
        service: APP_DATA_SERVICE,
      });
    }
  }

  private found(id: string, request: Request, taskId: string | undefined): void {
    if (this.requests.get(id) !== request) return;
    request.looked = true;
    if (taskId) request.taskId = taskId;
    if (request.answer !== undefined || !taskId) {
      this.settle(id, request);
      return;
    }
    request.waiting = true;
    const open = this.waiting.get(taskId) ?? new Set<string>();
    const first = open.size === 0;
    open.add(id);
    this.waiting.set(taskId, open);
    if (first) {
      this.options.note(taskId, PRIVACY_WORDS.waiting, {
        macosPrivacy: "waiting",
        service: APP_DATA_SERVICE,
      });
    }
  }

  private settle(id: string, request: Request): void {
    this.requests.delete(id);
    if (!request.waiting || !request.taskId || request.answer === undefined) return;
    const open = this.waiting.get(request.taskId);
    if (!open?.delete(id)) return;
    if (open.size > 0) return;
    this.waiting.delete(request.taskId);
    this.options.note(request.taskId, PRIVACY_WORDS.answered[request.answer], {
      macosPrivacy: "answered",
      service: APP_DATA_SERVICE,
      answer: request.answer,
    });
  }
}
