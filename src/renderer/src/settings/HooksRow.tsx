import {
  type ApprovedHook,
  type FoundHook,
  HOOK_TIMEOUT_DEFAULT_SECONDS,
  HOOK_TIMEOUT_MAX_SECONDS,
  type HookEvent,
  type HookFileText,
  type HookRow,
  type HooksChange,
  type HooksView,
  hookRowState,
  type OrganizationHookRow,
} from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import { useEffect, useId, useState } from "react";
import { followPolicyChanges } from "../app/followPolicy";
import { Badge, type BadgeTone, Button, Input, Switch, WorkingMark } from "../design";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import {
  hookCallsWords,
  hookFieldWords,
  hookNotRunWords,
  hookSourceWords,
  hookStateWords,
  hookWhenWords,
  organizationProblemWords,
} from "./hooksWords";
import { InfoMark } from "./InfoMark";
import { PolicyLockedValue, PolicySourcesLine } from "./policyLock";
import { SETTINGS_QUIET_TEXT, SettingError, SettingRow } from "./settingRows";
import { rowAt, type SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

type Change = (asked: HooksChange, draw?: SettingDraw<HooksView>, at?: string) => Promise<boolean>;

/** The hook being written here, which only the home can add. */
const WRITING = "write";

const drawRow =
  (id: string, change: (row: HookRow) => HookRow | null): SettingDraw<HooksView> =>
  (view) => ({
    ...view,
    rows: view.rows.flatMap((row) => {
      const next = row.hook.id === id ? change(row) : row;
      return next ? [next] : [];
    }),
  });

/** A hook whose source went is listed only until it is turned off. */
const drawOff = (id: string) =>
  drawRow(id, ({ approved: _dropped, ...row }) =>
    row.state === "removed" ? null : { ...row, state: "off" },
  );

/**
 * Settings → General's Hooks (docs/hooks.md): the person's own Claude Code
 * hooks, run before and after each crewmate call on every model. Off by
 * default; turned on, it lists every hook found with exactly what would run
 * - when, which calls, the command, each file it names with its
 * fingerprint, its time limit and where it was found - and none runs until
 * the person presses its Turn on. A hook whose source changed since shows
 * Changed beside what was turned on, which keeps running unless its own
 * program changed. An organization's hooks
 * from its policy list first, read-only with their sources, whatever the
 * switch says; while the policy keeps only those, the switch is locked off.
 */
export function HooksRow() {
  const {
    value: view,
    saved,
    error,
    errors,
    working,
    refresh,
    save,
  } = useSettingSave(() => window.infinitary.settings.getHooks());

  useEffect(() => {
    void refresh();
    // The organization's hooks and its lock come from the policy, so a changed policy redraws the list.
    return followPolicyChanges(() => void refresh());
  }, [refresh]);

  const change: Change = (asked, draw, at) =>
    save(() => window.infinitary.settings.changeHooks(asked), draw, at);

  if (!view) return null;
  const managedOnly = view.managedOnly;
  const organization = view.organization ?? [];
  return (
    <SettingRow
      id="hooks"
      error={error}
      title={m.settingsHooks()}
      titleTag={managedOnly ? undefined : <InfoMark words={m.settingsHooksNote()} />}
      description={managedOnly ? m.settingsHooksManagedOnly() : m.settingsHooksDescription()}
      detail={
        managedOnly ? (
          <PolicySourcesLine policyKey="allowManagedHooksOnly" sources={managedOnly} />
        ) : undefined
      }
      control={
        managedOnly ? (
          <PolicyLockedValue>{m.settingsPolicyOff()}</PolicyLockedValue>
        ) : (
          <Switch
            aria-label={m.settingsHooks()}
            checked={view.enabled}
            onChange={(enabled) =>
              void change({ kind: "enabled", enabled }, (now) => ({ ...now, enabled }))
            }
          />
        )
      }
      below={
        organization.length > 0 || (view.enabled && !managedOnly) ? (
          <div
            data-hooks-list=""
            style={{
              flexBasis: "100%",
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-3)",
              marginTop: "var(--space-3)",
            }}
          >
            {organization.length > 0 ? <OrganizationHooks rows={organization} /> : null}
            {!view.enabled || managedOnly ? null : saved?.enabled ? (
              <PersonalHooks view={view} errors={errors} working={working} change={change} />
            ) : (
              // Which hooks there are is found once Hooks is on.
              <WorkingMark />
            )}
          </div>
        ) : null
      }
    />
  );
}

/** The person's own hooks while Hooks is on: where they run, each one found, and a way to write one. */
function PersonalHooks({
  view,
  errors,
  working,
  change,
}: {
  view: HooksView;
  errors: Readonly<Record<string, string>> | undefined;
  working: readonly string[] | undefined;
  change: Change;
}) {
  return (
    <>
      <div style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}>
        {m.settingsHooksWhere()}
      </div>
      {view.rows.length === 0 ? (
        <div style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}>
          {m.settingsHooksNone()}
        </div>
      ) : (
        view.rows.map((row) => (
          <HookEntry
            key={row.hook.id}
            row={row}
            error={errors?.[row.hook.id]}
            change={change}
            written={view.written.some((each) => row.hook.id === `settings-${each.id}`)}
          />
        ))
      )}
      <WriteHook
        saving={working?.includes(WRITING) ?? false}
        error={errors?.[WRITING]}
        change={change}
      />
    </>
  );
}

/** The organization's hooks, read-only: what each runs and when, and the policy sources that name it. */
function OrganizationHooks({ rows }: { rows: readonly OrganizationHookRow[] }) {
  return (
    <div
      data-hooks-organization=""
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
    >
      <div style={{ fontSize: "var(--text-base)", color: "var(--fg-1)" }}>
        {m.settingsHooksOrganization()}
      </div>
      <div style={QUIET}>{m.settingsHooksOrganizationNote()}</div>
      <div style={QUIET}>{m.settingsHooksOrganizationClaudeNote()}</div>
      {rows.map((row) => (
        <div
          key={row.id}
          data-organization-hook={row.id}
          data-hook-state={row.notRun ? "not-run" : row.problem ? "stops" : "runs"}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-2)",
            padding: "var(--space-3)",
            border: "1px solid var(--line-1)",
            borderRadius: "var(--radius-m)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
            <div
              style={{ flex: 1, minWidth: 0, fontSize: "var(--text-base)", color: "var(--fg-1)" }}
            >
              {row.notRun === "event"
                ? hookWhenWords(row.event)
                : m.settingsHooksWhenCalls({
                    when: hookWhenWords(row.event),
                    calls: hookCallsWords(row.problem === "matcher" ? "" : row.matcher),
                  })}
            </div>
            {row.notRun ? (
              <Badge tone="neutral">{m.settingsHooksStateNotRun()}</Badge>
            ) : row.problem ? (
              <Badge tone="warn">{m.settingsHooksOrganizationStops()}</Badge>
            ) : (
              <Badge tone="ok" dot>
                {m.settingsHooksOrganizationRuns()}
              </Badge>
            )}
          </div>
          {row.notRun ? <div style={QUIET}>{hookNotRunWords(row.notRun)}</div> : null}
          {row.problem ? (
            <div style={QUIET}>{organizationProblemWords(row.problemField ?? row.problem)}</div>
          ) : null}
          {row.if !== undefined && !row.notRun ? <IfIgnored rule={row.if} /> : null}
          {row.command ? (
            <div style={MONO_BLOCK} data-hook-command="">
              {row.command}
            </div>
          ) : null}
          <div style={QUIET}>{m.settingsHooksTimeLimit({ seconds: String(row.timeout) })}</div>
          <PolicySourcesLine policyKey="hooks" sources={row.sources} />
        </div>
      ))}
    </div>
  );
}

const STATE_TONE: Record<HookRow["state"], BadgeTone> = {
  on: "ok",
  off: "outline",
  changed: "warn",
  removed: "warn",
};

const MONO_BLOCK = {
  fontFamily: "var(--font-mono)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-1)",
  background: "var(--bg-2)",
  border: "1px solid var(--line-1)",
  borderRadius: "var(--radius-m)",
  padding: "var(--space-2) var(--space-3)",
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
} as const;

const QUIET = { fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT } as const;

/** A hook's `if` rule, which narrows it in Claude Code and does nothing here. */
function IfIgnored({ rule }: { rule: string }) {
  return (
    <div style={QUIET} data-hook-if="">
      {m.settingsHooksIfIgnored({ rule })}
    </div>
  );
}

/** What a hook runs: its command and arguments, each file it names with its fingerprint and a way to read it, and its time limit. */
function HookRuns({
  hook,
}: {
  hook: Pick<FoundHook, "id" | "command" | "args" | "files" | "timeout">;
}) {
  return (
    <>
      <div style={MONO_BLOCK} data-hook-command="">
        {hook.command}
      </div>
      {hook.args?.length ? <HookArgs args={hook.args} /> : null}
      {hook.files.map((file) => (
        <HookFileLine key={file.path} id={hook.id} file={file} />
      ))}
      <div style={QUIET}>{m.settingsHooksTimeLimit({ seconds: String(hook.timeout) })}</div>
    </>
  );
}

/** Each argument in a box of its own, since a line of them would hide where one with spaces ends. */
function HookArgs({ args }: { args: NonNullable<FoundHook["args"]> }) {
  const label = useId();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
      <div style={QUIET} id={label}>
        {m.settingsHooksArgs()}
      </div>
      <ol
        data-hook-args=""
        aria-labelledby={label}
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "var(--space-2)",
          listStyle: "none",
          margin: 0,
          padding: 0,
        }}
      >
        {args.map((arg, place) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an argument is its place, and two may hold the same text.
          <li key={place} style={{ ...MONO_BLOCK, minWidth: 0, minHeight: "1lh" }}>
            {arg.text}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One file a hook names, which the person can read before they turn the hook on. */
function HookFileLine({ id, file }: { id: string; file: FoundHook["files"][number] }) {
  const [read, setRead] = useState<HookFileText | "reading" | undefined>(undefined);
  const shown = read !== undefined;
  const toggle = () => {
    if (shown) {
      setRead(undefined);
      return;
    }
    setRead("reading");
    void window.infinitary.settings
      .readHookFile(id, file.sha256)
      .then(setRead)
      .catch(() => setRead(null));
  };
  return (
    <div
      data-hook-file={file.sha256}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
        <div
          style={{
            ...QUIET,
            flex: 1,
            minWidth: 0,
            fontFamily: "var(--font-mono)",
            overflowWrap: "anywhere",
          }}
        >
          {m.settingsHooksFile({ path: file.path, fingerprint: file.sha256.slice(0, 16) })}
        </div>
        <Button size="sm" variant="ghost" aria-expanded={shown} onClick={toggle}>
          {shown ? m.settingsHooksHideFile() : m.settingsHooksReadFile()}
        </Button>
      </div>
      {read === null ? <div style={QUIET}>{m.settingsHooksFileUnreadable()}</div> : null}
      {read && read !== "reading" && read.binary ? (
        <div style={QUIET}>{m.settingsHooksFileNotText()}</div>
      ) : null}
      {read && read !== "reading" && !read.binary ? (
        <pre
          data-hook-file-text=""
          style={{ ...MONO_BLOCK, margin: 0, maxHeight: 320, overflow: "auto" }}
        >
          {read.text}
        </pre>
      ) : null}
    </div>
  );
}

export function HookEntry({
  row,
  error,
  change,
  written,
}: {
  row: HookRow;
  /** Why the last change to it was not made. */
  error: string | undefined;
  change: Change;
  written: boolean;
}) {
  const { hook, state, approved } = row;
  const shown = hookRowState(row);
  const id = hook.id;
  const fingerprint = hook.fingerprint;
  const turnOn = () =>
    void change(
      { kind: "on", id, fingerprint },
      drawRow(id, (now) => ({ ...now, state: "on" })),
      rowAt(id, "state"),
    );
  return (
    <div
      data-hook={id}
      data-hook-state={shown}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
        padding: "var(--space-3)",
        border: "1px solid var(--line-1)",
        borderRadius: "var(--radius-m)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: "var(--text-base)", color: "var(--fg-1)" }}>
            {hook.notRun === "event"
              ? hookWhenWords(hook.event)
              : m.settingsHooksWhenCalls({
                  when: hookWhenWords(hook.event),
                  calls: hookCallsWords(hook.matcher),
                })}
          </div>
          <div style={QUIET}>
            {hook.origin
              ? m.settingsHooksFoundIn({ source: hookSourceWords(hook), file: hook.origin })
              : hookSourceWords(hook)}
          </div>
        </div>
        {shown === "not-run" ? (
          <Badge tone="neutral">{m.settingsHooksStateNotRun()}</Badge>
        ) : (
          <Badge tone={STATE_TONE[shown]} dot={shown === "on"}>
            {hookStateWords(shown)}
          </Badge>
        )}
        {!hook.notRun && state === "off" && fingerprint ? (
          <Button size="sm" variant="secondary" onClick={turnOn}>
            {m.settingsHooksTurnOn()}
          </Button>
        ) : null}
        {!hook.notRun && state === "changed" && fingerprint ? (
          <Button size="sm" variant="secondary" onClick={turnOn}>
            {m.settingsHooksTurnOnAgain()}
          </Button>
        ) : null}
        {state !== "off" ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void change({ kind: "off", id }, drawOff(id), rowAt(id, "state"))}
          >
            {m.settingsHooksTurnOff()}
          </Button>
        ) : null}
        {written ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void change(
                { kind: "unwrite", id: id.slice("settings-".length) },
                drawRow(id, () => null),
                rowAt(id, "remove"),
              )
            }
          >
            {m.settingsHooksRemove()}
          </Button>
        ) : null}
      </div>
      {hook.notRun ? (
        <div style={QUIET}>
          {hook.notRunField ? hookFieldWords(hook.notRunField) : hookNotRunWords(hook.notRun)}
        </div>
      ) : null}
      {hook.if !== undefined && !hook.notRun ? <IfIgnored rule={hook.if} /> : null}
      <HookRuns hook={hook} />
      {approved && state !== "on" ? <ApprovedCopy row={row} approved={approved} /> : null}
      <SettingError error={error ?? null} />
    </div>
  );
}

/**
 * What the approved hook does and what ends it, naming Turn on again only
 * where the row has that button: it keeps running from its copy, or stops
 * its calls since it was turned on without a field (`fieldMissed`), for
 * want of a copy (`stops`) or once a program it runs changed (`stopsCalls`).
 */
function approvedWords({ hook, state, approved, stops, stopsCalls }: HookRow): string {
  if (approved?.fieldMissed) return m.settingsHooksFieldMissedNote({ field: approved.fieldMissed });
  if (state === "removed") {
    if (stops) return m.settingsHooksStopsOffNote();
    return stopsCalls ? m.settingsHooksRemovedProgramNote() : m.settingsHooksRemovedNote();
  }
  if (!hook.notRun) {
    if (stops) return m.settingsHooksStopsNote();
    return stopsCalls ? m.settingsHooksProgramChangedNote() : m.settingsHooksChangedNote();
  }
  if (!stops) return stopsCalls ? m.settingsHooksKeptProgramNote() : m.settingsHooksKeptNote();
  return hook.notRun === "working-copy-file"
    ? m.settingsHooksStopsPathNote()
    : m.settingsHooksStopsOffNote();
}

/** What the person turned on, while its source changed or went, with what it does now. */
function ApprovedCopy({ row, approved }: { row: HookRow; approved: ApprovedHook }) {
  // Those words name Turn on again, which the row lacks while its source holds nothing to turn on.
  const correctFirst =
    approved.fieldMissed !== undefined && (row.hook.notRun || row.state === "removed");
  return (
    <div
      data-hook-approved=""
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
        paddingInlineStart: "var(--space-3)",
        borderInlineStart: "2px solid var(--warn)",
      }}
    >
      <div style={QUIET}>{approvedWords(row)}</div>
      {correctFirst ? <div style={QUIET}>{m.settingsHooksCorrectFirst()}</div> : null}
      <HookRuns hook={approved} />
    </div>
  );
}

/** A hook written here, in Claude Code's terms: when, which calls, the command and its time limit. */
function WriteHook({
  saving,
  error,
  change,
}: {
  saving: boolean;
  error: string | undefined;
  change: Change;
}) {
  const [event, setEvent] = useState<HookEvent>("PreToolUse");
  const [matcher, setMatcher] = useState("");
  const [command, setCommand] = useState("");
  const [timeout, setTimeout] = useState("");
  const ids = useId();
  const seconds = timeout.trim() === "" ? undefined : Number(timeout);
  const valid =
    command.trim() !== "" &&
    (seconds === undefined ||
      (Number.isInteger(seconds) && seconds > 0 && seconds <= HOOK_TIMEOUT_MAX_SECONDS));
  const add = () => {
    if (!valid || saving) return;
    const written: HooksChange = {
      kind: "write",
      hook: {
        event,
        matcher: matcher.trim(),
        command: command.trim(),
        ...(seconds !== undefined ? { timeout: seconds } : {}),
      },
    };
    void change(written, undefined, WRITING).then((made) => {
      // One not added keeps its words, to try again.
      if (!made) return;
      setMatcher("");
      setCommand("");
      setTimeout("");
    });
  };
  return (
    <fieldset
      data-hooks-write=""
      style={{
        border: "1px solid var(--line-1)",
        borderRadius: "var(--radius-m)",
        padding: "var(--space-3)",
        margin: 0,
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
      }}
    >
      <legend style={{ ...QUIET, padding: "0 var(--space-1)" }}>{m.settingsHooksWrite()}</legend>
      <label style={QUIET}>
        {m.settingsHooksWriteWhen()}
        <select
          value={event}
          onChange={(each) => setEvent(each.target.value as HookEvent)}
          style={{ ...FIRSTMATE_SELECT_STYLE, display: "block", marginTop: "var(--space-1)" }}
        >
          <option value="PreToolUse">{m.settingsHooksBefore()}</option>
          <option value="PostToolUse">{m.settingsHooksAfter()}</option>
        </select>
      </label>
      <label style={QUIET} htmlFor={`${ids}-matcher`}>
        {m.settingsHooksWriteMatcher()}
        <Input
          id={`${ids}-matcher`}
          mono
          value={matcher}
          onChange={(each) => setMatcher(each.target.value)}
          onSend={add}
        />
      </label>
      <label style={QUIET} htmlFor={`${ids}-command`}>
        {m.settingsHooksWriteCommand()}
        <Input
          id={`${ids}-command`}
          mono
          value={command}
          onChange={(each) => setCommand(each.target.value)}
          onSend={add}
        />
      </label>
      <label style={QUIET} htmlFor={`${ids}-timeout`}>
        {m.settingsHooksWriteTimeout({ seconds: String(HOOK_TIMEOUT_DEFAULT_SECONDS) })}
        <Input
          id={`${ids}-timeout`}
          mono
          inputMode="numeric"
          value={timeout}
          onChange={(each) => setTimeout(each.target.value)}
          onSend={add}
        />
      </label>
      <div>
        <Button size="sm" variant="secondary" disabled={!valid} pending={saving} onClick={add}>
          {m.settingsHooksWriteAdd()}
        </Button>
        <SettingError error={error ?? null} />
      </div>
    </fieldset>
  );
}
