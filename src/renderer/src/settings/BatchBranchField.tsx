import {
  BATCH_BRANCH_NAME_MAX,
  BATCH_BRANCH_PREFIX,
  BATCH_CODE_EXAMPLE,
  batchBranchName,
} from "@shared/batchBranchName";
import {
  type BatchBranchRules,
  type BatchNameFile,
  type BatchNameFiles,
  type BatchNameWait,
  chosenBatchBranchName,
  waitFiles,
} from "@shared/batchNames";
import * as m from "@shared/i18n/messages.generated";
import type { RepoView } from "@shared/repos";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button, Fold, Input } from "../design";
import { openTask } from "../plugins/point/openTask";
import { PolicyRow } from "./PolicyRow";
import { SettingError } from "./settingRows";

/**
 * What a project's batch branches are named (docs/forge.md, "A project's batch branch name" and
 * "A new name waits for the checks"). The home reads the project's branches and files before it
 * takes a name, so the field saves for itself and keeps the typed name with the reason beside it
 * when the home refuses. Where check files name the one in use, nothing is saved until the person
 * says whether the rules or the next batch go first.
 */
export function BatchBranchField({ repo }: { repo: RepoView }) {
  const inUse = batchBranchName(repo);
  const saved = chosenBatchBranchName(repo);
  const wait = repo.batchNames?.wait;
  const both = wait ? waitFiles(wait).length : 0;
  const removing = repo.batchNames?.leaving?.filter((entry) => entry.task) ?? [];
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The files found for the typed name, while the person chooses what goes first. */
  const [asked, setAsked] = useState<BatchNameFiles | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setDraft(saved);
    setAsked(null);
  }, [saved]);
  const name = draft.trim() || BATCH_BRANCH_PREFIX;
  const changed = name !== saved;
  const save = async (as: string, rules?: BatchBranchRules) => {
    setSaving(true);
    setError(null);
    try {
      if (!rules && as !== inUse) {
        const files = await window.infinitary.repos.batchNameFiles(repo.id, as);
        if (files.checksCount + files.othersCount > 0 && !files.known) return setAsked(files);
      }
      await window.infinitary.repos.configure(repo.id, {
        batchBranch: as === BATCH_BRANCH_PREFIX ? null : as,
        ...(rules ? { batchBranchRules: rules } : {}),
      });
      setAsked(null);
      // The pressed button may be gone now, and with it the keyboard's place.
      input.current?.focus();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };
  const takeNow = (as: string) => (
    <Button
      size="sm"
      variant="secondary"
      disabled={saving}
      onClick={() => void save(as, "use-now")}
    >
      {m.settingsProjectsBatchBranchUseNow()}
    </Button>
  );
  return (
    <form
      data-batch-branch={repo.id}
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !saving) void save(name, asked ? "add-first" : undefined);
      }}
    >
      <PolicyRow
        title={m.settingsProjectsBatchBranch()}
        note={m.settingsProjectsBatchBranchNote()}
        line={
          // No batch gets a refused name's branch, so only the reason shows until it changes.
          !error &&
          !asked && (
            <>
              {(changed || !wait || wait.state === "ready") && (
                <div style={{ overflowWrap: "anywhere" }}>
                  {m.settingsProjectsBatchBranchPreview({ branch: `${name}${BATCH_CODE_EXAMPLE}` })}
                </div>
              )}
              {!changed && wait?.state === "ready" && both > 0 && (
                <div>{m.settingsProjectsBatchBranchBoth({ count: both })}</div>
              )}
              {changed && name !== inUse && (
                <div style={{ overflowWrap: "anywhere" }}>
                  {m.settingsProjectsBatchBranchChecks({ before: inUse, name })}
                </div>
              )}
              {removing.map(
                ({ name: old, task }) =>
                  task && (
                    <div key={old} style={{ overflowWrap: "anywhere" }}>
                      {task.checks
                        ? m.settingsProjectsBatchBranchRemoving({
                            key: task.key,
                            name: old,
                            count: task.checks,
                          })
                        : m.settingsProjectsBatchBranchRemovingElsewhere({
                            key: task.key,
                            name: old,
                          })}
                    </div>
                  ),
              )}
            </>
          )
        }
        wrapsBesideControl
        control={
          <span style={{ display: "flex", gap: "var(--space-2)" }}>
            <Input
              ref={input}
              aria-label={m.settingsProjectsBatchBranch()}
              value={draft}
              placeholder={BATCH_BRANCH_PREFIX}
              maxLength={BATCH_BRANCH_NAME_MAX}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
                setAsked(null);
              }}
              style={{ width: 220 }}
            />
            {!asked && (
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={!changed || saving}
                pending={saving}
              >
                {m.settingsProjectsFolderSave()}
              </Button>
            )}
          </span>
        }
      />
      {asked && (
        <NameFiles asked={asked}>
          <Choice note={m.settingsProjectsBatchBranchAddFirstNote({ before: asked.before })}>
            <Button type="submit" size="sm" variant="primary" disabled={saving} pending={saving}>
              {m.settingsProjectsBatchBranchAddFirst({ name })}
            </Button>
          </Choice>
          <Choice note={m.settingsProjectsBatchBranchUseNowNote()}>{takeNow(name)}</Choice>
        </NameFiles>
      )}
      {!asked && !changed && wait && wait.state !== "ready" && (
        <NameWaits wait={wait} inUse={inUse}>
          {wait.state === "adding" && wait.task ? (
            <OpenTask task={wait.task} />
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() => void save(wait.name, "add-first")}
            >
              {m.settingsProjectsBatchBranchAskAgain()}
            </Button>
          )}
          {takeNow(wait.name)}
          <Button size="sm" variant="secondary" disabled={saving} onClick={() => void save(inUse)}>
            {m.settingsProjectsBatchBranchKeep({ name: inUse })}
          </Button>
        </NameWaits>
      )}
      <SettingError error={error} surface="batch-branch" />
    </form>
  );
}

const BLOCK = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
  paddingBottom: "var(--space-3)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-2)",
  overflowWrap: "anywhere",
} as const;

const HINT = { fontSize: "var(--text-xs)", color: "var(--fg-3)" } as const;

/** A way on, with what it does under its button. */
function Choice({ note, children }: { note: string; children: ReactNode }) {
  return (
    <div>
      {children}
      <div style={{ ...HINT, marginTop: "var(--space-1)" }}>{note}</div>
    </div>
  );
}

/** The files that name the one in use, and the two ways on. */
function NameFiles({ asked, children }: { asked: BatchNameFiles; children: ReactNode }) {
  const { before, checks, checksCount, others, othersCount } = asked;
  const [open, setOpen] = useState(false);
  return (
    <div data-batch-branch-files style={BLOCK}>
      <div role="status">
        {checksCount
          ? m.settingsProjectsBatchBranchNamed({ count: checksCount, name: before })
          : m.settingsProjectsBatchBranchNamedElsewhere({ name: before })}{" "}
        {m.settingsProjectsBatchBranchNotSaved()}
      </div>
      <Paths paths={checks} count={checksCount} />
      {othersCount > 0 && (
        <Fold
          open={open}
          onToggle={setOpen}
          label={
            open
              ? m.settingsProjectsBatchBranchOthersHide({ count: othersCount })
              : m.settingsProjectsBatchBranchOthersShow({ count: othersCount })
          }
        >
          <Paths paths={others} count={othersCount} />
        </Fold>
      )}
      {children}
    </div>
  );
}

/** A name that waits for the project's check files, and what the person may do meanwhile. */
function NameWaits({
  wait,
  inUse,
  children,
}: {
  wait: BatchNameWait;
  inUse: string;
  children: ReactNode;
}) {
  const { state, task, name, lacking = [] } = wait;
  return (
    <div data-batch-branch-wait={state} style={BLOCK}>
      <div role="status">
        {state === "adding" && task
          ? m.settingsProjectsBatchBranchAdding({ before: inUse, key: task.key, name })
          : state === "closed" && task
            ? m.settingsProjectsBatchBranchClosed({ before: inUse, key: task.key })
            : m.settingsProjectsBatchBranchShort({ before: inUse, count: lacking.length, name })}
      </div>
      {state === "short" && <Paths paths={lacking} count={lacking.length} />}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>{children}</div>
    </div>
  );
}

function Paths({ paths, count }: { paths: readonly BatchNameFile[]; count: number }) {
  if (!paths.length) return null;
  return (
    <ul
      style={{
        margin: 0,
        paddingInlineStart: "var(--space-4)",
        fontFamily: "var(--font-mono)",
        fontSize: "var(--text-xs)",
      }}
    >
      {paths.map(({ path, branch }) => (
        <li key={`${branch ?? ""}:${path}`}>
          {branch ? m.settingsProjectsBatchBranchFileOn({ path, branch }) : path}
        </li>
      ))}
      {count > paths.length && (
        <li style={{ fontFamily: "var(--font-ui)" }}>
          {m.settingsProjectsBatchBranchMoreFiles({ count: count - paths.length })}
        </li>
      )}
    </ul>
  );
}

function OpenTask({ task }: { task: NonNullable<BatchNameWait["task"]> }) {
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={() => {
        const shell = useShellStore.getState();
        if (shell.view !== "home") shell.setView("home");
        void openTask({ taskId: task.id }).catch(() => {});
      }}
    >
      {m.settingsProjectsBatchBranchOpenTask({ key: task.key })}
    </Button>
  );
}
