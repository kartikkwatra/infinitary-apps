import * as m from "@shared/i18n/messages.generated";
import type {
  UsageConnectionFormat,
  UsageConnectionProblem,
  UsageConnectionProtocol,
  UsageConnectionView,
} from "@shared/usageConnection";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Input, SecretField, Switch } from "../design";
import { focusWithRing } from "../design/focus";
import { PolicyLockedLine, PolicyLockedValue, useManagedPolicy } from "./policyLock";
import { SettingError, SettingRow } from "./settingRows";
import "./usageConnection.css";
import { useHereAs } from "../devices/useFirstMatePlace";
import { useSettingSave } from "./useSettingSave";

const PROBLEM_WORDS: Record<UsageConnectionProblem, () => string> = {
  address: m.settingsUsageConnectionProblemAddress,
  "plain-http": m.settingsUsageConnectionProblemPlainHttp,
  "not-found": m.settingsUsageConnectionProblemNotFound,
  destination: m.settingsUsageConnectionProblemDestination,
  header: m.settingsUsageConnectionProblemHeader,
  "header-value": m.settingsUsageConnectionProblemHeaderValue,
  "no-secrets": m.settingsUsageConnectionProblemNoSecrets,
  "secrets-locked": m.settingsUsageConnectionProblemSecretsLocked,
};

/** The place whose words a refused removal says, on the row. */
const REMOVE = "remove";

type HeaderDraft = { key: number; name: string; value: string; kept: boolean };

const ROW = '[data-setting="usage-connection"]';
/** Where the keyboard goes when the form or the remove question closes: the row's own button. */
const ROW_BUTTON =
  "[data-usage-connection-edit], [data-usage-connection-add], [data-usage-connection-remove]";

/**
 * Moves focus, with its ring, to what `selector` names under `within` once
 * the next render has drawn it, since the control a key pressed has just
 * unmounted (docs/keyboard.md).
 */
export function useFocusAfter(
  within: () => ParentNode | null | undefined,
  deps: readonly unknown[],
) {
  const [selector, setSelector] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs after each render the callers name
  useEffect(() => {
    if (!selector) return;
    const target = within()?.querySelector<HTMLElement>(selector);
    if (target) {
      focusWithRing(target);
      setSelector(null);
    }
  }, [selector, ...deps]);
  return setSelector;
}

/**
 * The reporting connection a person adds (docs/usage-report.md, "The
 * person's reporting connection"): one row in Settings → Intelligence
 * beside the cost limit, saying where the crew's usage goes, with a form
 * to add, edit or remove it. Save is the consent to send there, and to
 * send prompts and replies too only when its switch is on; a kept header's
 * value never comes back to the window. While the administrator's policy
 * turns it off, the row says so with the policy's source, offers no Add or
 * Edit, and keeps Remove for a saved one (docs/managed-policy.md).
 */
export function UsageConnectionRow() {
  // A home without the connection's channels answers nothing, and no connection is a saved view
  // too, so the view is boxed: the row stays hidden until one was read.
  const { value, errors, refresh, apply, save } = useSettingSave(async () => ({
    connection: await window.infinitary.settings.getUsageConnection(),
  }));
  const view = value?.connection;
  const policy = useManagedPolicy();
  // The connection is the first mate's computer's, so another computer's window names it.
  const here = useHereAs();
  const locked = policy?.effective.disableUsageConnection === true;
  const [editingAsked, setEditing] = useState(false);
  // A lock that lands while the form is open closes it: nothing it holds could be saved.
  const editing = editingAsked && !locked;
  const [armed, setArmed] = useState(false);
  useEffect(() => void refresh(), [refresh]);
  const focusAfter = useFocusAfter(() => document.querySelector(ROW), [view, editing, armed]);
  if (view === undefined) return null;
  const host = view ? new URL(view.endpoint).host : null;
  const removeButton = (
    <Button
      variant="ghost"
      size="sm"
      data-usage-connection-remove=""
      onClick={() => {
        setArmed(true);
        focusAfter("[data-usage-connection-confirm]");
      }}
    >
      {m.settingsUsageConnectionRemove()}
    </Button>
  );
  return (
    <SettingRow
      id="usage-connection"
      title={m.settingsUsageConnectionTitle()}
      error={errors?.[REMOVE] ?? null}
      description={
        locked
          ? here(
              host
                ? m.settingsUsageConnectionLockedSaved({ host })
                : m.settingsUsageConnectionLockedNone(),
            )
          : view && host
            ? view.format === "claude-code"
              ? view.words
                ? m.settingsUsageConnectionClaudeCodeWords({ host })
                : m.settingsUsageConnectionClaudeCode({ host })
              : view.words
                ? m.settingsUsageConnectionStandardWords({ host })
                : m.settingsUsageConnectionStandard({ host })
            : m.settingsUsageConnectionNone()
      }
      detail={
        editing ? (
          <UsageConnectionForm
            original={view}
            onClose={() => {
              setEditing(false);
              focusAfter(ROW_BUTTON);
            }}
            onSaved={(next) => {
              apply({ connection: next });
              setEditing(false);
              focusAfter(ROW_BUTTON);
            }}
          />
        ) : armed ? (
          <div className="fm-usage-conn-remove">
            <p>{m.settingsUsageConnectionRemoveWarning()}</p>
            <div className="fm-usage-conn-acts">
              <Button
                variant="secondary"
                size="sm"
                data-usage-connection-confirm=""
                onClick={() => {
                  setArmed(false);
                  focusAfter(ROW_BUTTON);
                  void save(
                    async () => ({
                      connection: await window.infinitary.settings.removeUsageConnection(),
                    }),
                    () => ({ connection: null }),
                    REMOVE,
                  );
                }}
              >
                {m.settingsUsageConnectionRemoveConfirm()}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setArmed(false);
                  focusAfter(ROW_BUTTON);
                }}
              >
                {m.settingsUsageConnectionKeep()}
              </Button>
            </div>
          </div>
        ) : locked ? (
          <PolicyLockedLine policy={policy} policyKey="disableUsageConnection" />
        ) : null
      }
      control={
        editing || armed ? null : locked ? (
          <div className="fm-usage-conn-acts">
            <PolicyLockedValue>{m.settingsPolicyOff()}</PolicyLockedValue>
            {view ? removeButton : null}
          </div>
        ) : view ? (
          <div className="fm-usage-conn-acts">
            <Button
              variant="ghost"
              size="sm"
              data-usage-connection-edit=""
              onClick={() => setEditing(true)}
            >
              {m.settingsUsageConnectionEdit()}
            </Button>
            {removeButton}
          </div>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            data-usage-connection-add=""
            onClick={() => setEditing(true)}
          >
            {m.settingsUsageConnectionAdd()}
          </Button>
        )
      }
    />
  );
}

function UsageConnectionForm({
  original,
  onClose,
  onSaved,
}: {
  original: UsageConnectionView;
  onClose: () => void;
  onSaved: (view: UsageConnectionView) => void;
}) {
  const id = useId();
  const [endpoint, setEndpoint] = useState(original?.endpoint ?? "");
  const [format, setFormat] = useState<UsageConnectionFormat>(original?.format ?? "standard");
  const [protocol, setProtocol] = useState<UsageConnectionProtocol>(original?.protocol ?? "http");
  const [words, setWords] = useState(original?.words === true);
  const [headers, setHeaders] = useState<HeaderDraft[]>(
    (original?.headers ?? []).map((header, key) => ({
      key,
      name: header.name,
      value: "",
      kept: true,
    })),
  );
  const [nextKey, setNextKey] = useState(headers.length);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const here = useHereAs();
  const formRef = useRef<HTMLFormElement>(null);
  const focusAfter = useFocusAfter(() => formRef.current, [headers]);
  const change = (key: number, edit: Partial<HeaderDraft>) =>
    setHeaders((rows) => rows.map((row) => (row.key === key ? { ...row, ...edit } : row)));
  const save = () => {
    setSaving(true);
    setProblem(null);
    void window.infinitary.settings
      .saveUsageConnection({
        endpoint: endpoint.trim(),
        format,
        protocol,
        words,
        headers: headers.map((header) => ({
          name: header.name.trim(),
          ...(header.value ? { value: header.value } : {}),
        })),
      })
      .then((saved) => {
        if (saved.saved) onSaved(saved.view);
        else setProblem(here(PROBLEM_WORDS[saved.problem]()));
      })
      .catch(() => setProblem(m.settingsUsageConnectionFailed()))
      .finally(() => setSaving(false));
  };
  return (
    <form
      ref={formRef}
      className="fm-usage-conn-form"
      data-usage-connection-form=""
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="fm-usage-conn-field">
        <label htmlFor={`${id}-endpoint`}>{m.settingsUsageConnectionAddress()}</label>
        <Input
          id={`${id}-endpoint`}
          value={endpoint}
          spellCheck={false}
          autoFocus
          // i18n-exempt: an address's scheme
          placeholder="https://"
          onChange={(event) => setEndpoint(event.target.value)}
        />
        <span className="fm-usage-conn-hint">
          {protocol === "grpc"
            ? m.settingsUsageConnectionAddressHintGrpc()
            : m.settingsUsageConnectionAddressHint()}
        </span>
      </div>
      <div className="fm-usage-conn-field" data-usage-connection-protocol="">
        <label htmlFor={`${id}-protocol`}>{m.settingsUsageConnectionProtocol()}</label>
        <select
          id={`${id}-protocol`}
          value={protocol}
          onChange={(event) => setProtocol(event.target.value as UsageConnectionProtocol)}
        >
          {/* i18n-exempt: the protocols' own names */}
          <option value="http">OTLP/HTTP</option>
          {/* i18n-exempt: the protocols' own names */}
          <option value="grpc">OTLP/gRPC</option>
        </select>
      </div>
      <div className="fm-usage-conn-field">
        <label htmlFor={`${id}-format`}>{m.settingsUsageConnectionReads()}</label>
        <select
          id={`${id}-format`}
          value={format}
          onChange={(event) => setFormat(event.target.value as UsageConnectionFormat)}
        >
          <option value="standard">{m.settingsUsageConnectionReadsStandard()}</option>
          <option value="claude-code">{m.settingsUsageConnectionReadsClaudeCode()}</option>
        </select>
      </div>
      <div className="fm-usage-conn-field fm-usage-conn-words" data-usage-connection-words="">
        <Switch checked={words} onChange={setWords} label={m.settingsUsageConnectionWords()} />
        <span className="fm-usage-conn-hint">{m.settingsUsageConnectionWordsHint()}</span>
      </div>
      <fieldset className="fm-usage-conn-headers">
        <legend>{m.settingsUsageConnectionHeaders()}</legend>
        <span className="fm-usage-conn-hint">{m.settingsUsageConnectionHeadersHint()}</span>
        {headers.map((header) => (
          <div
            className="fm-usage-conn-header"
            key={header.key}
            data-usage-connection-header={header.key}
          >
            <Input
              aria-label={m.settingsUsageConnectionHeaderName()}
              placeholder={m.settingsUsageConnectionHeaderName()}
              value={header.name}
              spellCheck={false}
              onChange={(event) => change(header.key, { name: event.target.value, kept: false })}
            />
            <SecretField
              aria-label={m.settingsUsageConnectionHeaderValue()}
              placeholder={
                header.kept
                  ? m.settingsUsageConnectionHeaderKept()
                  : m.settingsUsageConnectionHeaderValue()
              }
              value={header.value}
              onValue={(value) => change(header.key, { value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                const at = headers.findIndex((row) => row.key === header.key);
                const neighbor = headers[at + 1] ?? headers[at - 1];
                setHeaders((rows) => rows.filter((row) => row.key !== header.key));
                focusAfter(
                  neighbor
                    ? `[data-usage-connection-header="${neighbor.key}"] input`
                    : "[data-usage-connection-add-header]",
                );
              }}
            >
              {m.settingsUsageConnectionRemoveHeader()}
            </Button>
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-usage-connection-add-header=""
            onClick={() => {
              setHeaders((rows) => [...rows, { key: nextKey, name: "", value: "", kept: false }]);
              setNextKey(nextKey + 1);
              focusAfter(`[data-usage-connection-header="${nextKey}"] input`);
            }}
          >
            {m.settingsUsageConnectionAddHeader()}
          </Button>
        </div>
      </fieldset>
      <span className="fm-usage-conn-hint">{m.settingsUsageConnectionSaveLine()}</span>
      <span className="fm-usage-conn-hint">{here(m.settingsUsageConnectionEmailLine())}</span>
      <SettingError error={problem} surface="usage-connection" />
      <div className="fm-usage-conn-acts">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          pending={saving}
          disabled={!endpoint.trim()}
        >
          {m.settingsUsageConnectionSave()}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {m.settingsUsageConnectionCancel()}
        </Button>
      </div>
    </form>
  );
}
