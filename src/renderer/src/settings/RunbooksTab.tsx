import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { lockSetBy } from "@shared/managedPolicy";
import type { RunbookView } from "@shared/runbooks";
import {
  RUNBOOK_VIEW_NOTE,
  runbookDescription,
  runbookExamples,
  runbookName,
  runbookPanelTitles,
} from "@shared/runbookWords";
import { useEffect, useRef, useState } from "react";
import { followPolicyChanges } from "../app/followPolicy";
import { useCommandKeys } from "../app/keyHints";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { Switch } from "../design/core/Switch";
import { isView } from "../devices/viewWords";
import { ProjectRunbookGroup } from "./ProjectRunbookRows";
import {
  PolicyLockedLine,
  PolicyLockedValue,
  PolicySourcesLine,
  useManagedPolicy,
} from "./policyLock";
import { RunbookFiles } from "./RunbookFiles";
import {
  ROW_GAP,
  SECTION_GAP,
  SETTINGS_QUIET_TEXT,
  SectionLabel,
  SettingError,
  SettingRow,
} from "./settingRows";
import { useSettingSave } from "./useSettingSave";

export function RunbooksTab() {
  const saved = useSettingSave(() => window.infinitary.settings.getRunbooks());
  const thisMac = useShellStore((s) => s.thisMac);
  const policy = useManagedPolicy();
  const remote = isView(thisMac);
  const canOpen = !remote || thisMac.homeSettings;
  const [folder, setFolder] = useState<{ id: string | undefined } | null>(null);
  const expanded = (id?: string) => folder !== null && folder.id === id;
  const browser = (id?: string) =>
    remote && expanded(id) ? <RunbookFiles id={id} computer={thisMac.name} /> : null;
  const folderKeys = useCommandKeys("runbooks.open-folder");
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The added runbook whose Remove is asking, and the row whose Remove button
  // takes focus back when the question closes without removing it.
  const [asking, setAsking] = useState<string | null>(null);
  const focusRemove = useRef<string | null>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  // The question takes focus as it opens, on its Remove, and gives it back to
  // the row's Remove when it closes with the runbook kept.
  useEffect(() => {
    if (asking === null) return;
    rowsRef.current?.querySelector<HTMLButtonElement>("[data-runbook-remove-confirm]")?.focus();
  }, [asking]);
  useEffect(() => {
    if (asking !== null || focusRemove.current === null) return;
    const id = focusRemove.current;
    focusRemove.current = null;
    rowsRef.current
      ?.querySelector<HTMLButtonElement>(`[data-runbook-remove="${CSS.escape(id)}"]`)
      ?.focus();
  });
  useEffect(() => {
    void saved.refresh();
  }, [saved.refresh]);
  // A policy that locks a runbook, or lets one go, changes what each row
  // serves, so the list is read again whenever the policy changes.
  useEffect(() => followPolicyChanges(() => void saved.refresh()), [saved.refresh]);
  const open = async (id?: string) => {
    if (remote) {
      setFolder(expanded(id) ? null : { id });
      return;
    }
    setOpening(id ?? "personal");
    setError(null);
    try {
      if (id) await window.infinitary.settings.viewRunbook(id);
      else await window.infinitary.settings.openRunbooksFolder();
    } catch {
      setError(m.settingsRunbooksOpenFailed());
    } finally {
      setOpening(null);
    }
  };
  const row = (book: RunbookView) => {
    const name = runbookName(book);
    // A runbook the organization's policy names shows the state it comes to
    // here, which the first mate's computer works out, in place of its switch;
    // a personal runbook the policy turns off with all the person's own says
    // only that, as off wins over a lock that keeps it on.
    const locked = book.policyLocked === true;
    // A built-in that a runbook the policy keeps on replaces is kept off with it.
    const replacedBy = book.policyReplacedBy;
    // An added runbook from a place the organization no longer allows is not
    // served; its row offers only Remove (docs/managed-policy.md, "Install sources").
    const blocked = book.policyBlocked === true;
    return (
      <SettingRow
        key={book.id}
        id={`runbook-${book.id}`}
        title={name}
        description={runbookDescription(book)}
        below={browser(book.id)}
        detail={
          blocked || book.policyOff || replacedBy || book.panels?.length || (policy && locked) ? (
            <>
              {book.panels?.length ? (
                <span data-runbook-panels="">
                  {m.settingsRunbooksPanels({
                    panels: formatList(runbookPanelTitles(book)),
                  })}
                </span>
              ) : null}
              {blocked ? (
                <div
                  data-policy-line=""
                  style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}
                >
                  {m.settingsRunbooksBlockedPolicy()}
                  <PolicyLockedLine policy={policy} policyKey="allowedInstallSources" />
                </div>
              ) : null}
              {book.policyOff ? (
                <div
                  data-policy-line=""
                  style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}
                >
                  {m.settingsRunbooksPersonalPolicy()}
                  <PolicyLockedLine policy={policy} policyKey="disablePersonalResources" />
                </div>
              ) : null}
              {replacedBy ? (
                <div
                  data-policy-line=""
                  style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}
                >
                  {m.settingsRunbooksReplacedByPolicy({ name: replacedBy })}
                </div>
              ) : null}
              {policy && locked ? (
                <PolicySourcesLine
                  policyKey="runbooks"
                  sources={lockSetBy(policy, "runbooks", book.id)}
                />
              ) : null}
            </>
          ) : undefined
        }
        error={book.error}
        control={
          blocked ? (
            asking === book.id ? (
              <fieldset
                aria-label={m.settingsRunbooksRemoveNamed({ name })}
                data-runbook-remove-ask=""
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: ROW_GAP,
                  flexWrap: "wrap",
                  margin: 0,
                  padding: 0,
                  border: "none",
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.preventDefault();
                  event.stopPropagation();
                  focusRemove.current = book.id;
                  setAsking(null);
                }}
              >
                <span style={{ fontSize: "var(--text-sm)" }}>
                  {m.settingsRunbooksRemoveAsk({ name })}
                </span>
                <Button
                  size="sm"
                  variant="danger"
                  data-runbook-remove-confirm=""
                  pending={saved.saving}
                  disabled={saved.saving}
                  onClick={() =>
                    void saved
                      .save(() => window.infinitary.settings.removeRunbook(book.id))
                      .finally(() => setAsking(null))
                  }
                >
                  {m.settingsRunbooksRemoveConfirm()}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saved.saving}
                  onClick={() => {
                    focusRemove.current = book.id;
                    setAsking(null);
                  }}
                >
                  {m.settingsRunbooksRemoveKeep()}
                </Button>
              </fieldset>
            ) : (
              <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
                <PolicyLockedValue>{m.settingsPolicyBlocked()}</PolicyLockedValue>
                <Button
                  size="sm"
                  variant="secondary"
                  data-runbook-remove={book.id}
                  aria-label={m.settingsRunbooksRemoveNamed({ name })}
                  disabled={saved.saving || asking !== null}
                  onClick={() => setAsking(book.id)}
                >
                  {m.settingsRunbooksRemoveConfirm()}
                </Button>
              </div>
            )
          ) : book.error ? null : book.policyOff ? (
            <PolicyLockedValue>{m.settingsPolicyOff()}</PolicyLockedValue>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
              {book.source === "builtin" && canOpen && (
                <Button
                  size="sm"
                  variant="secondary"
                  note={
                    remote
                      ? expanded(book.id)
                        ? undefined
                        : m.settingsRunbooksFilesOn({ computer: thisMac.name })
                      : RUNBOOK_VIEW_NOTE
                  }
                  aria-expanded={remote ? expanded(book.id) : undefined}
                  aria-label={
                    expanded(book.id)
                      ? m.settingsRunbooksFilesClose()
                      : m.settingsRunbooksViewLabel({ name })
                  }
                  pending={opening === book.id}
                  disabled={opening !== null}
                  onClick={() => void open(book.id)}
                >
                  {expanded(book.id) ? m.settingsRunbooksFilesClose() : m.settingsRunbooksView()}
                </Button>
              )}
              {locked || replacedBy ? (
                <PolicyLockedValue>
                  {book.enabled ? m.settingsPolicyLockedOn() : m.settingsPolicyOff()}
                </PolicyLockedValue>
              ) : (
                <Switch
                  aria-label={name}
                  checked={book.enabled}
                  disabled={saved.saving}
                  onChange={(enabled) =>
                    void saved.save(() => window.infinitary.settings.setRunbook(book.id, enabled))
                  }
                />
              )}
            </div>
          )
        }
      />
    );
  };
  const builtins = (saved.value ?? []).filter((book) => book.source === "builtin");
  // A project's runbook carries no source, so a view from before lists it with yours.
  const yours = (saved.value ?? []).filter(
    (book) => book.source !== "builtin" && book.project === undefined,
  );
  return (
    <div data-runbooks ref={rowsRef}>
      <section aria-label={m.settingsRunbooksBuiltIn()}>
        <SectionLabel>{m.settingsRunbooksBuiltIn()}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          {builtins.map(row)}
        </div>
      </section>
      <section
        data-runbooks-group="yours"
        aria-label={m.settingsRunbooksYours()}
        style={{ marginTop: SECTION_GAP }}
      >
        <SectionLabel>{m.settingsRunbooksYours()}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          {yours.length ? (
            yours.map(row)
          ) : (
            <p style={{ margin: 0, color: "var(--fg-3)", fontSize: "var(--text-sm)" }}>
              {m.settingsRunbooksYoursEmpty()}
            </p>
          )}
        </div>
      </section>
      <ProjectRunbookGroup books={saved.value ?? []} saving={saved.saving} save={saved.save} />
      <section aria-label={m.settingsRunbooksMakeYourOwn()} style={{ marginTop: SECTION_GAP }}>
        <SectionLabel>{m.settingsRunbooksMakeYourOwn()}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          <SettingRow
            id="runbooks-folder"
            below={browser()}
            title={m.settingsRunbooksFolder()}
            description={
              remote
                ? canOpen
                  ? m.settingsRunbooksFilesOn({ computer: thisMac.name })
                  : m.settingsRunbooksFolderRemote({ computer: thisMac.name })
                : m.settingsRunbooksFolderHere()
            }
            control={
              !canOpen ? null : (
                <Button
                  data-runbooks-open-folder
                  variant="secondary"
                  size="sm"
                  {...folderKeys}
                  pending={opening === "personal"}
                  disabled={opening !== null}
                  aria-expanded={remote ? expanded() : undefined}
                  onClick={() => void open()}
                >
                  {expanded() ? m.settingsRunbooksFilesClose() : m.settingsRunbooksOpenFolder()}
                </Button>
              )
            }
          />
          <p style={{ margin: 0, color: "var(--fg-2)", fontSize: "var(--text-sm)" }}>
            {m.settingsRunbooksAsk()}
          </p>
          <ul
            style={{
              margin: 0,
              paddingInlineStart: "var(--space-5)",
              color: "var(--fg-2)",
              fontSize: "var(--text-sm)",
              display: "grid",
              gap: ROW_GAP,
            }}
          >
            {runbookExamples().map((example) => (
              <li key={example}>“{example}”</li>
            ))}
          </ul>
        </div>
      </section>
      <SettingError error={saved.error ?? error} surface="runbooks" />
    </div>
  );
}
