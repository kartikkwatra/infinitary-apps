import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ApprovedHook,
  type FoundHook,
  HOOK_COMMAND_MAX,
  HOOK_EVENTS,
  HOOK_TIMEOUT_DEFAULT_SECONDS,
  HOOK_TIMEOUT_MAX_SECONDS,
  HOOKS_MAX,
  type HookArg,
  type HookField,
  type HookFile,
  type HookNotRun,
  type HookSource,
  type WrittenHook,
} from "@shared/hooks";
import { type ResolveClaudeSettings, resolveSettings } from "../claude/claudeAccess";
import { hookArgsFiles, hookCommandFiles } from "./hookCommand";
import { matcherReads } from "./hookWire";

/**
 * Where the person's hooks are found (docs/hooks.md, "Where hooks come
 * from"): the `hooks` key of their Claude Code user settings, read through
 * the client library's own reader and its user tier alone; each project's
 * `.claude/settings.json` and `.claude/settings.local.json` in the
 * project's own folder, never a task's working copy; and the hooks written
 * in Settings. Every hook found is listed, and one that does not run says
 * why.
 */

/** A hook found, with the bytes of each file it names as they are now; a program, which is never copied, has none. */
export type FoundHookFiles = FoundHook & { data: (Buffer | undefined)[] };

export type HookProject = { id: string; name: string; path: string };

type Json = Record<string, unknown>;
const record = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** The same hook keeps its id while its source, project, moment, matcher and place among its matcher's hooks stay. */
export function hookId(
  source: HookSource,
  project: string | undefined,
  event: string,
  matcher: string,
  place: number,
): string {
  return `${source}-${digest(JSON.stringify([source, project ?? "", event, matcher, place])).slice(0, 24)}`;
}

/**
 * What a turned-on hook was approved as: a later change to any of these
 * shows as Changed. Its `if` rule is not among them, since it changes
 * nothing that runs, and a hook with no `args` keeps the fingerprint it had
 * before they were read.
 */
export function hookFingerprint(
  hook: Pick<
    FoundHook,
    "source" | "project" | "event" | "matcher" | "command" | "args" | "timeout" | "files"
  >,
): string {
  return digest(
    JSON.stringify([
      hook.source,
      hook.project?.id ?? "",
      hook.event,
      hook.matcher,
      hook.command,
      hook.timeout,
      hook.files.map((file: HookFile) => [file.path, file.sha256, file.exec]),
      ...(hook.args ? [hook.args.map((arg) => arg.text)] : []),
    ]),
  );
}

/** A hook's time limit: its own in seconds, the default when it names none. */
function timeoutOf(raw: unknown): { timeout: number; notRun?: HookNotRun } {
  if (raw === undefined || raw === null) return { timeout: HOOK_TIMEOUT_DEFAULT_SECONDS };
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0)
    return { timeout: HOOK_TIMEOUT_DEFAULT_SECONDS, notRun: "timeout" };
  const timeout = Math.ceil(raw);
  return timeout > HOOK_TIMEOUT_MAX_SECONDS
    ? { timeout: HOOK_TIMEOUT_MAX_SECONDS, notRun: "timeout" }
    : { timeout };
}

/**
 * How a command hook starts, as Claude Code reads it (docs/hooks.md, "A
 * hook with args"): any `args` makes it the exec form, its command one
 * program started with them and no shell, where `shell` means nothing;
 * without them its command is a line for the shell `shell` names, `bash`
 * unless it says so. `unread` is the field Infinitary cannot run as written.
 */
function formOf(hook: Json): { args?: string[]; unread?: HookField } {
  const { args, shell } = hook;
  if (args !== undefined)
    return Array.isArray(args) && args.every((arg) => typeof arg === "string")
      ? { args }
      : { unread: "args" };
  return shell === undefined || shell === "bash" ? {} : { unread: "shell" };
}

/** As many of the arguments as fit beside the command, the last one cut: shown, never run. */
function cutArgs(args: readonly string[], room: number): HookArg[] {
  const shown: HookArg[] = [];
  let left = room;
  for (const arg of args) {
    if (left <= 0) break;
    shown.push({ text: arg.slice(0, left) });
    left -= arg.length + 1;
  }
  return shown;
}

/** One hook as a settings file holds it, before any file it names is read. */
type HookEntry = {
  event: string;
  matcher: string;
  /** Its place among its event's hooks with the same matcher. */
  place: number;
  hook: Json;
  type: string;
  command: string;
  form: ReturnType<typeof formOf>;
  /** Shown cut and never run: a cut command would run something other than what was written. */
  long: boolean;
};

/**
 * The hooks one settings file's `hooks` key holds, in Claude Code's shape:
 * `{ [event]: [{ matcher, hooks: [{ type, command, args, shell, if, timeout }] }] }`.
 */
function* hookEntries(hooks: unknown): Generator<HookEntry> {
  for (const [event, groups] of Object.entries(record(hooks) ?? {})) {
    if (!Array.isArray(groups)) continue;
    const places = new Map<string, number>();
    for (const group of groups) {
      const entry = record(group);
      if (!entry) continue;
      const matcher = typeof entry.matcher === "string" ? entry.matcher : "";
      const list = Array.isArray(entry.hooks) ? entry.hooks : [];
      for (const raw of list) {
        const hook = record(raw) ?? {};
        const place = places.get(matcher) ?? 0;
        places.set(matcher, place + 1);
        const type = typeof hook.type === "string" ? hook.type : "";
        const whole = typeof hook.command === "string" ? hook.command : "";
        const form = formOf(hook);
        const size = (form.args ?? []).reduce((sum, arg) => sum + arg.length + 1, whole.length);
        const long = size > HOOK_COMMAND_MAX;
        const command = long ? whole.slice(0, HOOK_COMMAND_MAX) : whole;
        yield { event, matcher, place, hook, type, command, form, long };
      }
    }
  }
}

/** The hooks one settings file's `hooks` key holds, each with the files it names as they are now. */
export async function readHooksKey(
  hooks: unknown,
  from: { source: HookSource; project?: HookProject; origin?: string; home: string },
): Promise<FoundHookFiles[]> {
  const found: FoundHookFiles[] = [];
  const folders = { home: from.home, ...(from.project ? { project: from.project.path } : {}) };
  for (const { event, matcher, place, hook, type, command, form, long } of hookEntries(hooks)) {
    const limit = timeoutOf(hook.timeout);
    const runs = type === "command" && command !== "" && !long && !form.unread;
    const read = !runs
      ? {
          files: [],
          parts: command ? [command] : [],
          ...(form.args ? { args: cutArgs(form.args, HOOK_COMMAND_MAX - command.length) } : {}),
          large: false,
          unkept: false,
        }
      : form.args
        ? await hookArgsFiles(command, form.args, folders)
        : { ...(await hookCommandFiles(command, folders)), args: undefined };
    const notRun: HookNotRun | undefined = !(HOOK_EVENTS as readonly string[]).includes(event)
      ? "event"
      : type !== "command"
        ? "type"
        : command === ""
          ? "no-command"
          : form.unread
            ? "type"
            : long
              ? "long-command"
              : read.large
                ? "large-file"
                : read.unkept
                  ? "working-copy-file"
                  : !matcherReads(matcher)
                    ? "matcher"
                    : limit.notRun;
    const notRunField = notRun === "type" && type === "command" ? form.unread : undefined;
    const rule = hook.if;
    const shown = {
      source: from.source,
      ...(from.project ? { project: { id: from.project.id, name: from.project.name } } : {}),
      event: event.slice(0, 64),
      matcher: matcher.slice(0, 1024),
      command,
      ...(read.args ? { args: read.args } : {}),
      timeout: limit.timeout,
      files: read.files.map(({ data: _data, ...file }) => file),
    };
    found.push({
      ...shown,
      id: hookId(from.source, from.project?.id, event, matcher, place),
      fingerprint: hookFingerprint(shown),
      ...(from.origin ? { origin: from.origin } : {}),
      type: type.slice(0, 64),
      ...(rule !== undefined
        ? {
            if: (typeof rule === "string" ? rule : JSON.stringify(rule)).slice(0, HOOK_COMMAND_MAX),
          }
        : {}),
      parts: read.parts,
      data: read.files.map((file) => file.data),
      ...(notRun ? { notRun } : {}),
      ...(notRunField ? { notRunField } : {}),
    });
  }
  return found;
}

function json(path: string): Json | undefined {
  try {
    return record(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

/**
 * The field a hook approved by a build that read no `args` or `shell` was
 * shown without, from its settings file as it is now: undefined when it has
 * neither, and when the file no longer holds that hook, which leaves
 * nothing to tell by. `unread` when the file is not there or is not JSON,
 * as on a drive not mounted yet or while someone edits it.
 */
export function missedField(
  hook: Pick<ApprovedHook, "id" | "source" | "project" | "origin" | "command">,
): HookField | "unread" | undefined {
  if (!hook.origin) return undefined;
  const settings = json(hook.origin);
  if (!settings) return "unread";
  for (const { event, matcher, place, type, command, form } of hookEntries(settings.hooks)) {
    if (hookId(hook.source, hook.project?.id, event, matcher, place) !== hook.id) continue;
    if (command !== hook.command) return undefined;
    if (type === "command" && form.unread) return form.unread;
    return form.args?.length ? "args" : undefined;
  }
  return undefined;
}

/**
 * Every hook the person has now. The user settings are read through the
 * client library's reader, its user tier alone and its `hooks` key alone; a
 * reader that fails lists none from there.
 */
export async function findHooks(input: {
  home: string;
  projects: readonly HookProject[];
  written: readonly WrittenHook[];
  resolve?: ResolveClaudeSettings;
}): Promise<FoundHookFiles[]> {
  const found: FoundHookFiles[] = [];
  try {
    const resolved = await (input.resolve ?? resolveSettings)({ settingSources: ["user"] });
    for (const tier of resolved.sources.filter((each) => each.source === "user"))
      found.push(
        ...(await readHooksKey((tier.settings as Json | undefined)?.hooks, {
          source: "user",
          home: input.home,
          ...(tier.path ? { origin: tier.path } : {}),
        })),
      );
  } catch {
    // Unread settings list no hook: a hook nobody saw never runs.
  }
  for (const project of input.projects)
    for (const [source, file] of [
      ["project", "settings.json"],
      ["project-local", "settings.local.json"],
    ] as const) {
      const origin = join(project.path, ".claude", file);
      found.push(
        ...(await readHooksKey(json(origin)?.hooks, { source, project, origin, home: input.home })),
      );
    }
  for (const written of input.written) {
    const [hook] = await readHooksKey(
      {
        [written.event]: [
          {
            matcher: written.matcher,
            hooks: [{ type: "command", command: written.command, timeout: written.timeout }],
          },
        ],
      },
      { source: "settings", home: input.home },
    );
    if (hook) found.push({ ...hook, id: `settings-${written.id}` });
  }
  return found.map((hook, index) =>
    index >= HOOKS_MAX && !hook.notRun ? { ...hook, notRun: "too-many" } : hook,
  );
}
