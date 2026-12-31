import { LOAD_COMMAND, type LoadRun, type LoadSnapshot, loadDemandSchema } from "@shared/load";
import { RESOURCE_REFRESH_MS } from "@shared/resources";
import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import type { JobStop } from "../jobs/jobManager";
import type { LoadCancel, LoadClaim, LoadGroup, LoadPeak, LoadReceipt } from "../placed/loadLine";
import { hostPlatform } from "../platform";
import type { TaskAxiCli } from "./cli";
import type { ChannelReply, IntegrationChannelAnswer } from "./protocol";

export type LoadOp =
  | "load.claim"
  | "load.read"
  | "load.receipt"
  | "load.groups"
  | "load.cancel"
  | "load.peak"
  | "load.own"
  | "load.program"
  | "load.leave";
export type LoadConnection = {
  call: (
    command: string,
    op: LoadOp,
    input:
      | (LoadClaim & { command?: string; leave?: string })
      | LoadReceipt
      | { hold: string; argv?: string[]; bring?: string }
      | { caller: number; code?: number }
      | Record<string, never>,
  ) => Promise<ChannelReply<IntegrationChannelAnswer>>;
};

function answered(reply: ChannelReply<IntegrationChannelAnswer>): unknown {
  if (reply.kind !== "answer")
    throw new AxiError("The load request has not answered. No wrapped command started.", "BUSY");
  if (reply.answer.refused)
    throw new AxiError(reply.answer.text ?? "The load request was refused.", "REFUSED");
  return reply.answer.data ?? {};
}

function output(reply: ChannelReply<IntegrationChannelAnswer>): string {
  return `${encode(answered(reply))}\n`;
}

/** The words a cancel answers with: which run stopped, as what, and how. */
function cancelled(data: LoadCancel): string {
  // i18n-exempt: a command answer served to a model in English
  const how =
    data.signal === "none"
      ? "Its group had already ended"
      : data.signal === "KILL"
        ? "Its group ignored the termination signal for 5 seconds and was killed"
        : "Its group ended on a termination signal";
  // i18n-exempt: a command answer served to a model in English
  const was = data.state === "running" ? "its program had started" : "it was waiting in line";
  // i18n-exempt: a command answer served to a model in English
  return `${encode({ cancelled: data.id, was: data.state, signal: data.signal })}\n${encode({ result: `${how}; ${was}. It left this computer's line and keeps no place in it.` })}\n`;
}

/**
 * The words a background job's stop answers with, once it is done: what took
 * the signal, which of the processes it found still run, and how its end arrives.
 */
function jobStopped(stop: JobStop): string {
  if (stop.already)
    // i18n-exempt: a command answer served to a model in English
    return `${encode({ stopped: stop.jobId, already: true })}\n${encode({ result: "You already stopped this job; its end reaches you once, when it exits." })}\n`;
  const groups = stop.windows
    ? // i18n-exempt: a command answer served to a model in English
      "Windows has no termination signal, so its processes were ended at once by force"
    : stop.groups === 1
      ? // i18n-exempt: a command answer served to a model in English
        "Its process group took a termination signal"
      : // i18n-exempt: a command answer served to a model in English
        `Its process group and ${stop.groups - 1} more that programs it started lead, such as a heavy run in its own place, took a termination signal`;
  // i18n-exempt: a command answer served to a model in English
  const killed =
    !stop.windows && stop.signal === "KILL" ? "; what was left 5 seconds later was killed" : "";
  const left = stop.left;
  const processes = (count: number) =>
    // i18n-exempt: a command answer served to a model in English
    count === 1 ? "1 process" : `${count} processes`;
  // i18n-exempt: a command answer served to a model in English
  const unknown = "whether any of its processes still runs is unknown";
  const after = stop.unread
    ? // i18n-exempt: a command answer served to a model in English
      ` This computer's process list could not be read, so a group a program it started leads may not have taken the signal, and ${unknown}.`
    : !left
      ? // i18n-exempt: a command answer served to a model in English
        ` This computer's process list could not be read${stop.found === undefined ? "" : " after the stop"}, so ${unknown}.`
      : left.length === 0
        ? // i18n-exempt: a command answer served to a model in English
          ` None of the ${processes(stop.found ?? 0)} it found still runs.`
        : // i18n-exempt: a command answer served to a model in English
          ` ${left.length} of the ${processes(stop.found ?? left.length)} it found still ${left.length === 1 ? "runs, process" : "run, processes"} ${left.join(", ")}.`;
  // i18n-exempt: a command answer served to a model in English
  const end = left?.length
    ? " Its end reaches you once, as a job you stopped, which may wait until they end."
    : " Its end reaches you once, as a job you stopped.";
  const table = {
    stopped: stop.jobId,
    signal: stop.signal,
    groups: stop.groups,
    ...(left?.length ? { left } : {}),
  };
  return `${encode(table)}\n${encode({ result: `${groups}${killed}.${after}${end}` })}\n`;
}

/**
 * What the listing says of a running run whose program has ended while processes it
 * left keep it in the line (`processesLeft`), so its task sees it is not still working.
 */
function programEnded(run: LoadRun): string[] {
  const left = run.processesLeft;
  if (!left) return [];
  // i18n-exempt: command help served to a model in English
  const processes =
    left === 1 ? "1 process it left still runs" : `${left} processes it left still run`;
  // i18n-exempt: command help served to a model in English
  return [
    `Run ${run.id}'s program has ended; ${processes} in its group and keep the run in this computer's line, reserving only what they use. Use ${LOAD_COMMAND} cancel ${run.id} to stop them, or leave them if they still do the task's work.`,
  ];
}

/** What `--memory-mib` declares on a Windows computer, whose memory ceiling refuses by committed memory (docs/windows.md). */
// i18n-exempt: command help served to a model in English
const WINDOWS_MEMORY_HELP =
  "On this Windows computer --memory-mib declares committed memory, all the run's programs allocate whether or not they touch it, not resident memory: Windows refuses a program memory once every task's programs together have committed the memory ceiling, so a run that declares too little can start and be refused halfway.";

/** The help lines only a Windows computer adds; the command runs on the computer whose line it asks. */
const windowsHelp = (): string[] => (hostPlatform() === "win32" ? [WINDOWS_MEMORY_HELP] : []);

const MIB = 1024 ** 2;

/**
 * The one line a run's wrapper prints on standard error when its program ends:
 * what the line measured beside what the caller declared, in the MiB the
 * declaration names. It reports only; the app never resizes a declaration.
 */
export function peakLine(peak: LoadPeak): string {
  // i18n-exempt: part of the wrapper's answer served to a model in English
  const declared = `${Math.ceil(peak.demand.memoryBytes / MIB)} MiB declared`;
  // i18n-exempt: part of the wrapper's answer served to a model in English
  const every = `one every ${RESOURCE_REFRESH_MS / 1000} seconds`;
  if (peak.peakCommitted && peak.peakBytes !== undefined)
    // i18n-exempt: a line the crewmate's shell reads, served to a model in English
    return withLeft(
      peak,
      `peak memory ${Math.ceil(peak.peakBytes / MIB)} MiB committed of ${declared} (the most the run's processes had committed together, touched or not and any refused request included, which Windows counts against the memory ceiling; declare more than this for the same work, and more still if Windows refused it memory; work that needs more than the whole memory ceiling must use less)`,
    );
  const counted = peak.peakFootprint
    ? // i18n-exempt: part of the wrapper's answer served to a model in English
      "summed memory, graphics and compressed memory included,"
    : // i18n-exempt: part of the wrapper's answer served to a model in English
      "summed resident memory";
  // i18n-exempt: a line the crewmate's shell reads, served to a model in English
  const measured =
    peak.peakBytes === undefined || peak.readings === 0
      ? `peak memory not measured: the run ended before the line's first reading of it (${every}); ${declared}`
      : `peak memory ${Math.ceil(peak.peakBytes / MIB)} MiB measured of ${declared} (${counted} of the run's processes, highest of ${peak.readings} ${peak.readings === 1 ? "reading" : "readings"}, ${every})`;
  return withLeft(peak, measured);
}

/** The peak line of a run whose program left processes running says so. */
function withLeft(peak: LoadPeak, measured: string): string {
  // i18n-exempt: a line the crewmate's shell reads, served to a model in English
  return peak.ended
    ? measured
    : `${measured}; processes its program left still run in its group, so its peak may still rise and the run stays in this computer's line until they end; ${LOAD_COMMAND} cancel ${peak.id} stops them`;
}

/**
 * The help line a task reads while its computer's line is off (docs/heavy-runs.md,
 * "When the scheduler is off"), since the command stays in every shell for cancel.
 */
// i18n-exempt: command help served to a model in English
export const SCHEDULER_OFF_HELP =
  "This computer's System resource scheduler is off, so a run started here begins at once without waiting its turn, and keeps its id, cancel and peak line.";

export function loadAxi(
  version: string,
  connect: () => Promise<LoadConnection>,
): TaskAxiCli<LoadConnection> {
  return {
    name: LOAD_COMMAND,
    // i18n-exempt: command help served to a model in English
    description:
      "This task's declared heavy runs, in this computer's line. The line never kills, pauses or slows running work; cancel stops only a run of this task's own. On a Mac about to run out of memory, Infinitary stops the largest crew program outside the line or at twice its declared memory.",
    version,
    connect,
    // i18n-exempt: served to the crew in English
    bare: "this task's declared runs with each run's id, command and folder",
    // i18n-exempt: command help served to a model in English
    home: async (connection) => {
      const read = answered(
        await connection.call("load", "load.read", {}),
      ) as Partial<LoadSnapshot>;
      // i18n-exempt: command help served to a model in English
      return `${encode(read)}\n${encode({ help: [...(read.runs ?? []).flatMap(programEnded), ...(read.scheduler === "off" ? [SCHEDULER_OFF_HELP] : []), `Use ${LOAD_COMMAND} run --processors <number> --memory-mib <number> -- <program> [arguments]`, "The caller declares the whole run's needs, including processes it starts outside its tree.", ...windowsHelp(), `Use ${LOAD_COMMAND} cancel <id> to stop one of this task's runs, waiting or running, or one of its background jobs whose start named this command, by that id; never stop a run by its command text or a process number.`] })}\n`;
    },
    commands: {
      // i18n-exempt: command help served to a model in English
      cancel: {
        usage: "cancel <id>",
        description:
          "Stop one of this task's own runs, waiting or running, by the id the bare command lists, or one of this task's own background jobs whose start named this command, by the id it gave: its whole process group takes a termination signal, and a kill if it is still there 5 seconds later. A job's stop reaches the groups of the programs it started too, answers once they have ended, naming any process it found still running, and its end reaches you once, as a job you stopped. A run or job of another task reads as none at all.",
        flags: {},
        run: async (args, connection) => {
          const [hold, ...rest] = args.positional;
          if (!hold || rest.length)
            throw new AxiError(
              `Name one run by its id; ${LOAD_COMMAND} lists this task's runs.`,
              "VALIDATION_ERROR",
            );
          const data = answered(await connection.call(`cancel:${hold}`, "load.cancel", { hold })) as
            | LoadCancel
            | { job: JobStop };
          return "job" in data ? jobStopped(data.job) : cancelled(data);
        },
      },
      // i18n-exempt: command help served to a model in English
      peak: {
        usage: "peak --caller <pid> [--code <exit code>]",
        description:
          "The run wrapper's request, once its program ends, for the run's measured peak memory beside its declaration, which it prints as its last line. A first line `cancelled: true` tells the wrapper its task's cancel ended the run while its program ran; the wrapper does not print it.",
        flags: { "--caller": "value", "--code": "value" },
        run: async (args, connection) => {
          const caller = Number(args.flags["--caller"]);
          if (args.positional.length || !Number.isSafeInteger(caller) || caller <= 0)
            throw new AxiError(
              "Name the run's caller by its positive process number.",
              "VALIDATION_ERROR",
            );
          const code =
            args.flags["--code"] === undefined ? undefined : Number(args.flags["--code"]);
          const peak = answered(
            await connection.call(`peak:${caller}`, "load.peak", {
              caller,
              ...(code !== undefined && Number.isSafeInteger(code) ? { code } : {}),
            }),
          ) as LoadPeak;
          // i18n-exempt: a marker line the run wrapper reads and never prints
          return `${peak.cancelled ? "cancelled: true\n" : ""}${peakLine(peak)}\n`;
        },
      },
      // i18n-exempt: command help served to a model in English
      own: {
        usage: "own",
        description:
          "The run wrapper's request, before it asks the line, for the commands the working copy's .infinitary/settings.json lists as taking their own place (ownPlaceCommands), one per line, its words joined by single spaces. The wrapper starts a program whose leading words match one at once, with no hold.",
        flags: {},
        run: async (args, connection) => {
          if (args.positional.length)
            throw new AxiError("own takes no arguments.", "VALIDATION_ERROR");
          const { commands } = answered(await connection.call("own", "load.own", {})) as {
            commands: string[];
          };
          return commands.map((command) => `${command}\n`).join("");
        },
      },
      // i18n-exempt: command help served to a model in English
      program: {
        usage: "program --hold <hold> -- <program> [arguments]",
        description:
          "The run wrapper's request for a run declared able to leave this computer: the words GitHub would run.",
        flags: { "--hold": "value" },
        run: async (args, connection) => {
          const hold = args.flags["--hold"];
          if (typeof hold !== "string" || !hold || args.positional.length === 0)
            throw new AxiError("Name the hold and the program after --.", "VALIDATION_ERROR");
          return output(
            await connection.call(`program:${hold}`, "load.program", {
              hold,
              argv: args.positional,
            }),
          );
        },
      },
      // i18n-exempt: command help served to a model in English
      leave: {
        usage: "leave <id> --bring <path|none>",
        description:
          "Declare one of this task's runs, waiting in line, able to run on GitHub: it needs nothing but the project's files and public downloads. --bring names a file or folder to bring back, relative to the run's folder, and repeats; none brings back only the log and exit code.",
        flags: { "--bring": "values" },
        run: async (args, connection) => {
          const [hold, ...rest] = args.positional;
          const named = args.flags["--bring"];
          const bring = Array.isArray(named) ? named.join(":") : named;
          if (!hold || rest.length || typeof bring !== "string" || !bring)
            throw new AxiError(
              `Name one waiting run by its id and what to bring back: ${LOAD_COMMAND} leave <id> --bring <path|none>.`,
              "VALIDATION_ERROR",
            );
          return output(await connection.call(`leave:${hold}`, "load.leave", { hold, bring }));
        },
      },
      // i18n-exempt: command help served to a model in English
      groups: {
        usage: "groups",
        description:
          "The bare command's request for this task's runs and their group leaders, one per line: id, state, process number.",
        flags: {},
        run: async (args, connection) => {
          if (args.positional.length)
            throw new AxiError("groups takes no arguments.", "VALIDATION_ERROR");
          const { groups } = answered(await connection.call("groups", "load.groups", {})) as {
            groups: LoadGroup[];
          };
          return groups.map((group) => `${group.id} ${group.state} ${group.pid}\n`).join("");
        },
      },
      receipt: {
        usage: "receipt --hold <hold> --pid <supervisor> --payload <child> --started <birth>",
        description: "Verify this hold's one payload launch. Repeating it never launches work.",
        flags: { "--hold": "value", "--pid": "value", "--payload": "value", "--started": "value" },
        run: async (args, connection) => {
          const pid = Number(args.flags["--pid"]);
          const payload = Number(args.flags["--payload"]);
          const hold = args.flags["--hold"];
          const started = args.flags["--started"];
          if (
            args.positional.length ||
            !Number.isSafeInteger(pid) ||
            pid <= 0 ||
            !Number.isSafeInteger(payload) ||
            payload <= 0 ||
            typeof hold !== "string" ||
            !hold ||
            typeof started !== "string" ||
            !started
          )
            throw new AxiError(
              "Name the hold and both live process identities.",
              "VALIDATION_ERROR",
            );
          return output(
            await connection.call(`receipt:${hold}:${pid}:${payload}:${started}`, "load.receipt", {
              hold,
              pid,
              payload,
              started,
            }),
          );
        },
      },
      run: {
        usage:
          "run --processors <number> --memory-mib <number> [--can-leave --bring <path|none>] [--here] -- <program> [arguments]",
        description: [
          "Wait in this computer's line, which this task shows, then run the program with its original input, output, environment and exit status. Processors stay reserved until a complete reading covers verified launch, then measured load counts instead; memory growth stays reserved until the group exits. When the program ends, the wrapper's last line on standard error names the run's peak memory as the line measured it beside the declaration; a later declaration of the same work may use it. --can-leave with --bring says the run may run on another computer or GitHub if it waits long; --here keeps it on this computer whatever INFINITARY_LOAD_LEAVE says.",
          ...windowsHelp(),
        ].join(" "),
        flags: {
          "--processors": "value",
          "--memory-mib": "value",
          "--can-leave": "switch",
          "--bring": "values",
          "--here": "switch",
        },
        run: async () => {
          throw new AxiError(
            "Run this through the supplied infinitary-load-axi launcher.",
            "REFUSED",
          );
        },
      },
      claim: {
        usage:
          "claim --pid <group> --processors <number> --memory-mib <number> [--parent <hold>] [--caller <pid>] [--command <digest>] [--leave <paths|none>]",
        description:
          "The run wrapper's admission request. It registers only its live process group; it cannot release a running hold.",
        flags: {
          "--pid": "value",
          "--processors": "value",
          "--memory-mib": "value",
          "--parent": "value",
          "--caller": "value",
          "--command": "value",
          "--leave": "value",
        },
        run: async (args, connection) => {
          const pid = Number(args.flags["--pid"]);
          const parsed = loadDemandSchema.safeParse({
            cpu: Number(args.flags["--processors"]),
            memoryBytes: Number(args.flags["--memory-mib"]) * 1024 ** 2,
          });
          if (args.positional.length || !Number.isSafeInteger(pid) || pid <= 0 || !parsed.success)
            throw new AxiError(
              "Name a positive processor count and memory amount in MiB for this run.",
              "VALIDATION_ERROR",
            );
          const parent = args.flags["--parent"];
          const caller =
            args.flags["--caller"] === undefined ? undefined : Number(args.flags["--caller"]);
          if (caller !== undefined && (!Number.isSafeInteger(caller) || caller <= 0))
            throw new AxiError(
              "Name the caller by its positive process number.",
              "VALIDATION_ERROR",
            );
          const { "--command": command, "--leave": leave } = args.flags;
          const reply = await connection.call(`claim:${pid}:${parent ?? ""}`, "load.claim", {
            pid,
            demand: parsed.data,
            ...(typeof parent === "string" ? { parent } : {}),
            ...(caller !== undefined ? { caller } : {}),
            ...(typeof command === "string" ? { command } : {}),
            ...(typeof leave === "string" ? { leave } : {}),
          });
          return `${output(reply)}retrySeconds: ${RESOURCE_REFRESH_MS / 1000}\n`;
        },
      },
    },
  };
}
