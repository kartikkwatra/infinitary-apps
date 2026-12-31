import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { type ProjectRunbookView, projectRunbookCardId, type RunbookView } from "@shared/runbooks";
import type React from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { Switch } from "../design/core/Switch";
import { shortCommit } from "./AutomationFileRule";
import { PolicyLockedLine, PolicyLockedValue, useManagedPolicy } from "./policyLock";
import { ROW_GAP, SECTION_GAP, SETTINGS_QUIET_TEXT, SectionLabel, SettingRow } from "./settingRows";
import { rowAt } from "./settingSave";
import type { useSettingSave } from "./useSettingSave";

type ProjectBook = RunbookView & { project: ProjectRunbookView };
type SavedBooks = Pick<
  ReturnType<typeof useSettingSave<RunbookView[]>>,
  "save" | "errors" | "working"
>;

/** Settings covers the stage, so the add card a press put up comes forward. */
function bringForward(books: RunbookView[], id: string): RunbookView[] {
  if (books.find((book) => book.id === id)?.project?.asking) {
    const shell = useShellStore.getState();
    shell.setView("home");
    shell.focusCard(projectRunbookCardId(id));
  }
  return books;
}

/**
 * Settings, Runbooks' From your projects (docs/runbooks.md, "From a
 * project"): each runbook a repository's own folder brings, grouped by the
 * project it serves, naming its repository and commit. Its switch puts up
 * the add card the first time, and a change the captain did not merge
 * shows each changed file Before and After with Apply, which takes the
 * commit shown.
 */
export function ProjectRunbookGroup({
  books,
  saved,
}: {
  books: readonly RunbookView[];
  saved: SavedBooks;
}) {
  const policy = useManagedPolicy();
  const own = books.filter((book): book is ProjectBook => book.project !== undefined);
  if (own.length === 0) return null;
  const projects = [...new Map(own.map((book) => [book.project.id, book.project.name])).entries()];
  return (
    <section
      data-runbooks-group="projects"
      aria-label={m.settingsRunbooksFromProjects()}
      style={{ marginTop: SECTION_GAP }}
    >
      <SectionLabel>{m.settingsRunbooksFromProjects()}</SectionLabel>
      <div style={{ display: "flex", flexDirection: "column", gap: SECTION_GAP }}>
        {projects.map(([id, name]) => (
          <section
            key={id}
            data-runbooks-project={id}
            aria-label={name}
            style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}
          >
            <span style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--fg-1)" }}>
              {name}
            </span>
            {own
              .filter((book) => book.project.id === id)
              .map((book) => (
                <SettingRow
                  key={book.id}
                  id={`runbook-${book.id}`}
                  title={book.name}
                  description={book.description}
                  error={saved.errors?.[book.id] ?? book.error}
                  detail={
                    <>
                      <span data-runbook-from="">
                        {book.project.commit
                          ? m.settingsRunbooksProjectFrom({
                              repository: book.project.repository.name,
                              commit: shortCommit(book.project.commit),
                            })
                          : book.project.repository.name}
                      </span>
                      {book.project.asking ? (
                        <div style={QUIET}>{m.settingsRunbooksProjectAsking()}</div>
                      ) : null}
                      {book.project.replaces ? (
                        <div style={QUIET}>
                          {m.settingsRunbooksProjectReplaces({ name: book.project.replaces })}
                        </div>
                      ) : null}
                      {book.project.panels?.length ? (
                        <div style={QUIET} data-runbook-panels="">
                          {m.settingsRunbooksProjectPanels({
                            panels: formatList(book.project.panels),
                          })}
                        </div>
                      ) : null}
                      {book.project.policyOff ? (
                        <div data-policy-line="" style={QUIET}>
                          {m.settingsRunbooksProjectPolicy()}
                          <PolicyLockedLine policy={policy} policyKey="disableRepositorySkills" />
                        </div>
                      ) : null}
                      {book.project.waiting ? <Waiting book={book} saved={saved} /> : null}
                    </>
                  }
                  control={
                    book.error ? null : book.project.policyOff ? (
                      <PolicyLockedValue>{m.settingsPolicyOff()}</PolicyLockedValue>
                    ) : (
                      <Switch
                        aria-label={book.name}
                        checked={book.enabled}
                        pending={saved.working?.includes(book.id) === true}
                        onChange={(enabled) =>
                          void saved.save(
                            async () =>
                              bringForward(
                                await window.infinitary.settings.setRunbook(book.id, enabled),
                                book.id,
                              ),
                            // On may put up its add card first, which only the home can say.
                            enabled
                              ? undefined
                              : (now) =>
                                  now.map((one) =>
                                    one.id === book.id ? { ...one, enabled } : one,
                                  ),
                            rowAt(book.id, "on"),
                          )
                        }
                      />
                    )
                  }
                />
              ))}
          </section>
        ))}
      </div>
    </section>
  );
}

/** A change to an added runbook's folder the captain did not merge, with Apply at its commit. */
function Waiting({ book, saved }: { book: ProjectBook; saved: SavedBooks }) {
  const waiting = book.project.waiting;
  if (!waiting) return null;
  const commit = shortCommit(waiting.commit);
  return (
    <section
      data-runbook-waiting=""
      aria-label={m.projectFilesApply()}
      style={{ ...BOX, background: "var(--warn-dim)", gap: "var(--space-2)" }}
    >
      <span style={{ color: "var(--fg-1)" }}>
        {waiting.removed
          ? m.settingsRunbooksProjectRemoved({ commit })
          : waiting.more
            ? m.settingsRunbooksProjectAsksMore({ commit })
            : m.settingsRunbooksProjectWaiting({ commit })}
      </span>
      {waiting.files.map((file) => (
        <div key={file.path} data-runbook-file={file.path} style={{ display: "grid", gap: 4 }}>
          <span style={{ color: "var(--fg-1)", fontFamily: "var(--font-mono)" }}>
            {file.change === "add"
              ? m.settingsRunbooksProjectFileAdded({ path: file.path })
              : file.change === "remove"
                ? m.settingsRunbooksProjectFileRemoved({ path: file.path })
                : m.settingsRunbooksProjectFileChanged({ path: file.path })}
          </span>
          {file.before !== undefined || file.after !== undefined ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                gap: "var(--space-3)",
              }}
            >
              <Side title={m.projectFilesBefore()} text={file.before} data="before" />
              <Side title={m.projectFilesAfter()} text={file.after} data="after" />
            </div>
          ) : null}
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="primary"
          pending={saved.working?.includes(book.id) === true}
          onClick={() =>
            void saved.save(
              async () =>
                bringForward(
                  await window.infinitary.settings.applyRunbook(book.id, waiting.commit),
                  book.id,
                ),
              undefined,
              rowAt(book.id, "file"),
            )
          }
        >
          {waiting.more ? m.panelAllow() : m.projectFilesApply()}
        </Button>
      </div>
    </section>
  );
}

export function Side({
  title,
  text,
  data,
}: {
  title: string;
  text: string | undefined;
  data: string;
}) {
  return (
    <div data-runbook-side={data} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontWeight: 500, color: "var(--fg-1)" }}>{title}</span>
      <span
        style={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          fontFamily: "var(--font-mono)",
          fontSize: "var(--text-xs)",
          color: "var(--fg-1)",
          maxHeight: 240,
          overflowY: "auto",
        }}
      >
        {text ?? ""}
      </span>
    </div>
  );
}

export const QUIET: React.CSSProperties = {
  fontSize: "var(--text-sm)",
  color: SETTINGS_QUIET_TEXT,
};

export const BOX: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: "var(--space-2) var(--space-3)",
  borderRadius: "var(--radius-s)",
  background: "var(--bg-2)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-2)",
};
