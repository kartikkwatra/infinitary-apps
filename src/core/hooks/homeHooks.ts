import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  type ApprovedHook,
  type FoundHook,
  HOOK_SET_ROOT,
  type HookField,
  type HookFileText,
  type HookRow,
  type HookRun,
  type HooksChange,
  type HooksView,
  type SavedHooks,
} from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import {
  type EffectivePolicy,
  type ManagedPolicy,
  NO_POLICY,
  PolicyLocked,
  setBy,
  UNMANAGED,
} from "@shared/managedPolicy";
import type { ResolveClaudeSettings } from "../claude/claudeAccess";
import { hostPlatform } from "../platform";
import { nativeHead, windowsProgram } from "../programFile";
import { argParts, keptCopyPath, shellWord, unkeptScript } from "./hookCommand";
import { otherProgram } from "./hookRunner";
import { type FoundHookFiles, findHooks, type HookProject, missedField } from "./hookSources";
import { organizationRows, organizationRuns } from "./organizationHooks";

/**
 * The one writer of the person's hooks on the home (docs/hooks.md): the
 * Hooks switch, the copy of each hook the person turned on, and the hooks
 * written in Settings. Turning a hook on keeps a copy of its command and of
 * each file it names, under `files/<sha256>/<name>`; only those copies run,
 * and a native program where it is installed while it is unchanged,
 * so a source changed since shows as Changed and the approved copy keeps
 * running until the person turns the new one on, or stops its calls once a
 * program it runs changed or is gone. The administrator's
 * hooks come from the managed policy, never from here, and
 * `allowManagedHooksOnly` leaves the person's off and unchangeable.
 */

/** A refusal the Settings row shows as it stands; its words are the reason. */
export class HooksRefused extends Error {}

export type HomeHooksOptions = {
  saved: { get: () => SavedHooks; set: (hooks: SavedHooks) => void };
  /** The folder that keeps approved copies, `userData/hooks/files`. */
  copies: string;
  home: string;
  projects: () => readonly HookProject[];
  now: () => number;
  resolve?: ResolveClaudeSettings;
  /** The home's own administrator policy, which Settings on the home lists. */
  policy?: () => ManagedPolicy;
};

/** A hook's command as one line, with each argument that is not plain text quoted, to name it by: never run. */
function commandLine(hook: Pick<FoundHook, "command" | "args">): string {
  const args = (hook.args ?? []).map(({ text }) =>
    /^[\w@%+=:,./-]+$/.test(text) ? text : shellWord(text, "linux"),
  );
  return [hook.command, ...args].join(" ");
}

/** How the crewmate's words and the record name a hook: where it came from, and its command. */
function hookName(hook: Pick<FoundHook, "source" | "project" | "command" | "args">): string {
  // i18n-exempt: served to the crewmate model and the first mate with the gate's line.
  const from =
    hook.source === "user"
      ? "Claude Code user settings"
      : hook.source === "settings"
        ? "Settings"
        : `${hook.project?.name ?? "project"} ${hook.source === "project-local" ? ".claude/settings.local.json" : ".claude/settings.json"}`;
  const line = commandLine(hook);
  return `${from}: ${line.length > 400 ? `${line.slice(0, 399)}…` : line}`;
}

/** Why a hook turned on before Infinitary read this field of it stops its calls, in the words the crewmate reads. */
function missedWords(field: HookField): string {
  // i18n-exempt: served to the crewmate's model, never shown
  return `the captain turned it on while Infinitary showed it without its ${field}, so it never ran as written; in Settings, General, under Hooks, the captain can turn it off, or turn it on again once the hook in its settings file is one Infinitary can run`;
}

/** Why a hook turned on with no copy of the script it names stops its calls, in the words the crewmate reads. */
function unkeptWords(script: string, source: FoundHook["source"]): string {
  const name = script.length > 200 ? `${script.slice(0, 199)}…` : script;
  // Only a project's hook can keep a copy of a project file, so another cannot be turned on again as written.
  const again = source === "project" || source === "project-local";
  // i18n-exempt: served to the crewmate's model, never shown
  return `the captain turned it on while Infinitary kept no copy of ${name}, which it runs; in Settings, General, under Hooks, the captain can turn it off, or ${again ? "press Turn on again where its row offers that" : "write the script's full path in its command and then turn it on again"}`;
}

export function hookRunOf(hook: ApprovedHook): HookRun {
  const unkept = unkeptScript(hook);
  const refuse = hook.fieldMissed
    ? missedWords(hook.fieldMissed)
    : unkept !== undefined
      ? unkeptWords(unkept, hook.source)
      : undefined;
  return {
    id: hook.id,
    name: hookName(hook),
    ...(refuse !== undefined ? { refuse } : {}),
    event: hook.event,
    matcher: hook.matcher,
    timeout: hook.timeout,
    parts: hook.parts,
    ...(hook.args ? { args: argParts(hook.args) } : {}),
    files: hook.files.map((file) => ({
      sha256: file.sha256,
      name: basename(file.path),
      exec: file.exec,
      ...(file.program ? { program: file.path } : {}),
    })),
  };
}

/** Whether an approved file's kept copy is a native program, which an earlier version copied and ran from the copy. */
function copiedProgram(path: string, copy: string): boolean {
  const platform = hostPlatform();
  if (platform === "win32") return windowsProgram(path);
  if (platform !== "darwin" && platform !== "linux") return false;
  try {
    // Read before any call can run its hook; a kept copy is at most 1 MiB.
    return nativeHead(readFileSync(copy), platform);
  } catch {
    return false;
  }
}

export class HomeHooks {
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: HomeHooksOptions) {
    this.placePrograms();
    this.readMissedFields();
  }

  /**
   * A hook an earlier version turned on runs its program from a copy, which
   * may not start and then guards nothing. Its record says so once here, so
   * it runs in place without the person turning it on again: what they
   * approved, and so its fingerprint, is the same.
   */
  private placePrograms(): void {
    const saved = this.options.saved.get();
    let found = false;
    const approved = saved.approved.map((hook) => ({
      ...hook,
      files: hook.files.map((file) => {
        const copy = { sha256: file.sha256, name: basename(file.path) };
        if (file.program || !copiedProgram(file.path, keptCopyPath(this.options.copies, copy)))
          return file;
        found = true;
        return { ...file, program: true as const };
      }),
    }));
    if (found) this.options.saved.set({ ...saved, approved });
  }

  /**
   * Once for each approval saved by a build that read no `args` or `shell`:
   * one whose settings file holds either was shown and kept as its command
   * alone, a guard that never ran, so it is marked to stop its calls. A
   * settings file that cannot be read now is tried again at the next start.
   */
  private readMissedFields(): void {
    const saved = this.options.saved.get();
    const unchecked = saved.fieldsRead
      ? (saved.fieldsUnread ?? [])
      : saved.approved.map((hook) => hook.id);
    if (unchecked.length === 0) return;
    const fieldsUnread: string[] = [];
    const approved = saved.approved.map((hook) => {
      const field = unchecked.includes(hook.id) ? missedField(hook) : undefined;
      if (field === "unread") fieldsUnread.push(hook.id);
      return field && field !== "unread" ? { ...hook, fieldMissed: field } : hook;
    });
    if (saved.fieldsRead && fieldsUnread.length === unchecked.length) return;
    this.save({ ...saved, approved, fieldsUnread });
  }

  enabled(): boolean {
    return this.options.saved.get().enabled;
  }

  /** The folder of approved copies on the home. */
  copies(): string {
    return this.options.copies;
  }

  /**
   * The hooks a task of this project runs now under its effective policy:
   * the organization's first, whether or not Hooks is on, then the
   * approved hooks while Hooks is on and the policy leaves them.
   */
  runsFor(projectId: string | null, policy: EffectivePolicy = NO_POLICY): HookRun[] {
    const organization = organizationRuns(policy.hooks);
    const saved = this.options.saved.get();
    if (!saved.enabled || policy.allowManagedHooksOnly) return organization;
    return [
      ...organization,
      ...saved.approved
        .filter((hook) => !hook.project || hook.project.id === projectId)
        .map(hookRunOf),
    ];
  }

  private policy(): ManagedPolicy {
    return this.options.policy?.() ?? UNMANAGED;
  }

  /**
   * Every approved copy, as the set a computer that runs work keeps holds
   * it: none while Hooks is off, and never a program, which runs where it
   * is installed there. A copy missing here is left out, and a call its
   * hook covers stops there.
   */
  setFiles(): { path: string; data: Buffer; exec: boolean }[] {
    const saved = this.options.saved.get();
    if (!saved.enabled || this.policy().effective.allowManagedHooksOnly) return [];
    const seen = new Set<string>();
    const files: { path: string; data: Buffer; exec: boolean }[] = [];
    for (const run of saved.approved.map(hookRunOf))
      for (const file of run.files) {
        if (file.program) continue;
        const path = `${HOOK_SET_ROOT}/${file.sha256}/${file.name}`;
        if (seen.has(path)) continue;
        seen.add(path);
        try {
          files.push({
            path,
            data: readFileSync(keptCopyPath(this.options.copies, file)),
            exec: file.exec,
          });
        } catch {}
      }
    return files;
  }

  /** The switch or the approved list changed: computers are sent the copies. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async found(): Promise<FoundHookFiles[]> {
    return findHooks({
      home: this.options.home,
      projects: this.options.projects(),
      written: this.options.saved.get().written,
      ...(this.options.resolve ? { resolve: this.options.resolve } : {}),
    });
  }

  async view(): Promise<HooksView> {
    return this.viewOf(await this.found());
  }

  private async viewOf(found: readonly FoundHookFiles[]): Promise<HooksView> {
    const saved = this.options.saved.get();
    const approved = new Map(saved.approved.map((hook) => [hook.id, hook]));
    const stops = (kept: ApprovedHook) =>
      unkeptScript(kept) !== undefined ? { stops: true as const } : {};
    const rows: HookRow[] = found.map(({ data: _data, ...hook }) => {
      const kept = approved.get(hook.id);
      if (!kept) return { hook, state: "off" };
      return kept.fingerprint === hook.fingerprint && !hook.notRun && !kept.fieldMissed
        ? { hook, state: "on" }
        : { hook, state: "changed", approved: kept, ...stops(kept) };
    });
    const ids = new Set(found.map((hook) => hook.id));
    for (const kept of saved.approved)
      if (!ids.has(kept.id)) {
        const { approvedAt: _at, ...hook } = kept;
        rows.push({ hook, state: "removed", approved: kept, ...stops(kept) });
      }
    const policy = this.policy();
    return {
      enabled: saved.enabled,
      rows: await Promise.all(
        rows.map(async (row) =>
          row.approved && (await otherProgram(hookRunOf(row.approved).files)) !== undefined
            ? { ...row, stopsCalls: true as const }
            : row,
        ),
      ),
      written: saved.written,
      organization: organizationRows(policy),
      ...(policy.effective.allowManagedHooksOnly
        ? {
            managedOnly: setBy(policy, "allowManagedHooksOnly").map(({ kind, location }) => ({
              kind,
              location,
            })),
          }
        : {}),
    };
  }

  /**
   * A file a listed hook names, for the person to read: the source's bytes
   * while they still have that fingerprint, else the kept copy's. A
   * program is not text, and no copy of it is kept.
   */
  async file(id: string, sha256: string): Promise<HookFileText> {
    const found = (await this.found()).find((hook) => hook.id === id);
    const index = found?.files.findIndex((file) => file.sha256 === sha256) ?? -1;
    const kept = this.options.saved
      .get()
      .approved.find((hook) => hook.id === id)
      ?.files.find((file) => file.sha256 === sha256);
    if ((found?.files[index] ?? kept)?.program) return { text: "", binary: true };
    let data = index >= 0 ? found?.data[index] : undefined;
    if (!data) {
      try {
        data = kept
          ? readFileSync(keptCopyPath(this.options.copies, { sha256, name: basename(kept.path) }))
          : undefined;
      } catch {}
    }
    if (!data) return null;
    // A NUL byte marks a file that is not text, as git and most editors read it.
    return data.includes(0)
      ? { text: "", binary: true }
      : { text: data.toString("utf8"), binary: false };
  }

  /** Changes run one at a time, so each reads the list the one before it saved. */
  private changing: Promise<unknown> = Promise.resolve();

  /** The person's change, answered with the list as it stands after. */
  change(change: HooksChange): Promise<HooksView> {
    const run = this.changing.then(() => this.apply(change));
    this.changing = run.catch(() => {});
    return run;
  }

  private async apply(change: HooksChange): Promise<HooksView> {
    if (this.policy().effective.allowManagedHooksOnly)
      throw new PolicyLocked("allowManagedHooksOnly");
    const saved = this.options.saved.get();
    switch (change.kind) {
      case "enabled":
        this.save({ ...saved, enabled: change.enabled });
        break;
      case "off":
        this.save({ ...saved, approved: saved.approved.filter((hook) => hook.id !== change.id) });
        this.prune();
        break;
      case "on": {
        if (!saved.enabled) throw new HooksRefused(m.settingsHooksRefusedOff());
        const hook = (await this.found()).find((each) => each.id === change.id);
        if (!hook) throw new HooksRefused(m.settingsHooksRefusedGone());
        if (hook.notRun) throw new HooksRefused(m.settingsHooksRefusedCannotRun());
        // The person turns on what they saw: a source changed since asks them to look again.
        if (hook.fingerprint !== change.fingerprint)
          throw new HooksRefused(m.settingsHooksRefusedChanged());
        this.keep(hook);
        const { data: _data, notRun: _notRun, notRunField: _field, ...shown } = hook;
        const approved: ApprovedHook = {
          ...shown,
          event: hook.event as ApprovedHook["event"],
          approvedAt: this.options.now(),
        };
        this.save({
          ...this.options.saved.get(),
          approved: [...saved.approved.filter((each) => each.id !== hook.id), approved],
          fieldsUnread: saved.fieldsUnread?.filter((id) => id !== hook.id),
        });
        this.prune();
        break;
      }
      case "write":
        this.save({ ...saved, written: [...saved.written, { ...change.hook, id: randomUUID() }] });
        break;
      case "unwrite":
        this.save({
          ...saved,
          written: saved.written.filter((hook) => hook.id !== change.id),
          approved: saved.approved.filter((hook) => hook.id !== `settings-${change.id}`),
        });
        this.prune();
        break;
    }
    return this.view();
  }

  private save(hooks: SavedHooks): void {
    const { fieldsUnread, ...kept } = hooks;
    const unread = fieldsUnread?.filter((id) => hooks.approved.some((hook) => hook.id === id));
    this.options.saved.set({
      ...kept,
      fieldsRead: true,
      ...(unread?.length ? { fieldsUnread: unread } : {}),
    });
    for (const listener of [...this.listeners]) listener();
  }

  /** Keeps a copy of each file the hook names but a program, as read when the person saw it. */
  private keep(hook: FoundHookFiles): void {
    hook.files.forEach((file, index) => {
      if (file.program) return;
      const data = hook.data[index];
      if (!data) throw new HooksRefused(m.settingsHooksRefusedUnreadable());
      const path = keptCopyPath(this.options.copies, {
        sha256: file.sha256,
        name: basename(file.path),
      });
      if (existsSync(path)) return;
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const incoming = `${path}.${randomUUID()}`;
      writeFileSync(incoming, data, { mode: file.exec ? 0o700 : 0o600, flag: "wx" });
      chmodSync(incoming, file.exec ? 0o700 : 0o600);
      renameSync(incoming, path);
    });
  }

  /** Copies no approved hook names any more. */
  private prune(): void {
    const names = new Set(
      this.options.saved
        .get()
        .approved.flatMap((hook) =>
          hook.files.filter((file) => !file.program).map((file) => file.sha256),
        ),
    );
    let folders: string[];
    try {
      folders = readdirSync(this.options.copies);
    } catch {
      return;
    }
    for (const folder of folders)
      if (!names.has(folder))
        rmSync(join(this.options.copies, folder), { recursive: true, force: true });
  }
}
