import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import type { RepoView } from "@shared/repos";
import type { ProjectView } from "@shared/tasks";
import type { KeyboardEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button, Input } from "../design";
import { useCutWords } from "../design/core/overflowTitle";
import { focusWithRing } from "../design/focus";
import { isView } from "../devices/viewWords";
import { AddProject } from "./AddProject";
import { FOLDER_THERE_WORDS } from "./addProjectWords";
import { InfoMark } from "./InfoMark";
import { ProjectPage, type ProjectPageActions } from "./ProjectPage";
import {
  type GroupProject,
  type ProjectEntry,
  projectEntries,
  WHOLE_PROJECT_ITEM,
} from "./projectGroups";
import {
  drawable,
  type ListedProjects,
  PROJECT_DRAWS,
  type PressWords,
  pressPlace,
  refusalOf,
} from "./projectPresses";
import { PROJECT_ROW_WORDS, projectRowWords } from "./projectsWords";
import { runsOnWhere, useWorkComputers } from "./RunsOn";
import { LABEL_GAP, SettingError } from "./settingRows";
import type { SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

/**
 * The Projects settings tab: the managed fleet (decision D-8, fleet-root
 * revision). Setup, settings and removal share the `app_change` catalog with
 * Firstmate. One list box holds every project, one line each, Add project
 * and, on one line under it, where new projects go (INF-1495, direction A).
 * A line says only how the project differs from a new one
 * (`projectRowWords`); pressing it replaces the list with that project's own
 * page (`ProjectPage`, INF-4408), whose rows write the same policy
 * `app_change project-settings` already writes. Every sign-in where projects
 * live, this computer's and each other computer's own, is in Settings ->
 * Integrations, so this tab holds none.
 */

const chevron = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
);

/**
 * The open page: its project, when the list knows it, and the repository
 * whose tab is chosen. A project of one that takes a second repository keeps
 * its page, since the page follows the project rather than its first entry.
 */
type OpenPage = { project: string | null; repo: string };

function membersOf(entry: ProjectEntry): RepoView[] {
  return entry.kind === "several" ? entry.repos : [entry.repo];
}

/** The entry an open page shows, or null once it is gone (its last repository removed). */
export function pageEntry(
  entries: readonly ProjectEntry[],
  page: OpenPage,
): { entry: ProjectEntry; chosen: RepoView } | null {
  const entry =
    (page.project ? entries.find((one) => one.project?.id === page.project) : undefined) ??
    entries.find((one) => membersOf(one).some((repo) => repo.id === page.repo));
  if (!entry) return null;
  const members = membersOf(entry);
  const chosen = members.find((repo) => repo.id === page.repo) ?? members[0];
  return chosen ? { entry, chosen } : null;
}

/**
 * The projects a repository on the page of project `from` can move into:
 * every other live project holding a repository, never the personal
 * workspace's, whose one repository is the personal kind.
 */
function moveTargets(
  projects: readonly ProjectView[],
  repos: readonly RepoView[],
  from: string | null,
): GroupProject[] {
  const personal = new Set(repos.filter((repo) => repo.kind === "personal").map((r) => r.name));
  return projects
    .filter((project) => !project.archived && project.id !== from)
    .filter((project) => {
      const names =
        project.repos?.map((repo) => repo.name) ?? (project.repo ? [project.repo.name] : []);
      return names.length > 0 && !names.some((name) => personal.has(name));
    })
    .map(({ id, key, name }) => ({ id, key, name }));
}

/** The Settings item that opens a repository's page at its held batch (`HELD_BATCH_ITEM` + its id). */
export const HELD_BATCH_ITEM = "batch:";

/** The list line an entry is drawn as, which focus goes back to from its page. */
function lineId(entry: ProjectEntry): string {
  return entry.kind === "several" ? entry.project.key : entry.repo.id;
}

const NOTHING_LISTED: ListedProjects = { repos: [], projects: [] };

/** Where the list read again after an addition or a move says it could not be. */
const LISTING = "listing";

export function ProjectsTab() {
  const projectsRead = useRef<ProjectView[]>([]);
  // Arrivals open against both lists together. A repository-only result can
  // open a provisional page whose key changes when its project arrives.
  const readListed = async (): Promise<ListedProjects> => {
    const [repos, projects] = await Promise.all([
      window.infinitary.repos.list(),
      window.infinitary.projects.list().catch(() => projectsRead.current),
    ]);
    projectsRead.current = projects;
    return { repos, projects };
  };
  const listing = useSettingSave(readListed);
  const { refresh } = listing;
  // The projects the repositories belong to (INF-4220), so a project of several is one line.
  const { repos, projects } = listing.value ?? NOTHING_LISTED;
  const [page, setPage] = useState<OpenPage | null>(null);
  const [adding, setAdding] = useState(false);
  // Whether the open page shows its Whole project tab, and whether an arrival asked for its focus.
  const [onWhole, setOnWhole] = useState(false);
  const focusWhole = useRef(false);
  // The confirmation for a repository just added from the page.
  const [notice, setNotice] = useState<string | null>(null);
  const focusLine = useRef<string | null>(null);
  const focusHold = useRef<string | null>(null);
  const pagePanel = useRef<HTMLDivElement>(null);
  const previousBack = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Eligible projects expose Automatic even before another computer is added.
  const computers = useWorkComputers();
  const folder = useProjectsFolder();
  const folderPath = folder.value?.path ?? null;

  useEffect(() => {
    void refresh();
    return window.infinitary.events.on((event) => {
      if (
        event.type === "repo_setup" ||
        event.type === "repo_unregistered" ||
        event.type === "repo_configured" ||
        event.type === "repo_runs_on" ||
        event.type === "repo_batch"
      )
        void refresh();
    });
  }, [refresh]);

  /** Without a `draw` the press waits, marked, until the lists as it left them are in. */
  const press = (
    write: () => Promise<unknown>,
    draw: SettingDraw<ListedProjects> | undefined,
    at: string,
  ): Promise<boolean> =>
    draw
      ? listing.send(write, draw, at)
      : listing.save(
          async () => {
            await write();
            return readListed();
          },
          undefined,
          at,
        );
  const words: PressWords = {
    error: (id, key) => listing.errors?.[pressPlace(id, key)],
    working: (id, key) => listing.working?.includes(pressPlace(id, key)) ?? false,
  };

  /** The lists read behind every press under way, or null when they could not be. */
  const listAgain = async (): Promise<ListedProjects | null> => {
    const read: { listed: ListedProjects | null } = { listed: null };
    await listing.save(
      async () => {
        read.listed = await readListed();
        return read.listed;
      },
      undefined,
      LISTING,
    );
    return read.listed;
  };

  const open = useCallback((next: OpenPage | null, heldBatch: string | null = null) => {
    focusHold.current = heldBatch;
    focusWhole.current = false;
    setPage(next);
    setOnWhole(false);
    setAdding(false);
    setNotice(null);
  }, []);

  // A project or repository just added. Its project is read first, so the
  // page it opens is its project's. Added from Add project, the new
  // project's page opens, as its row opened before, with Add project's
  // confirmation in its panel, since the form is no longer in view. Added from a page's Add
  // a repository and joined to that project, the page shows its tab chosen,
  // with the confirmation in the panel; otherwise (already added elsewhere,
  // or the projects unread) the form stays, its own confirmation with it.
  const added = (repo: RepoView, said: string, intoProject: boolean) => {
    void listAgain().then((next) => {
      if (!next)
        listing.apply({
          repos: repos.some((entry) => entry.id === repo.id) ? repos : [...repos, repo],
          projects,
        });
      const joined = next?.projects.find(
        (one) => !one.archived && one.repos?.some((r) => r.name === repo.name),
      );
      if (!intoProject) {
        open({ project: joined?.id ?? null, repo: repo.id });
        setNotice(said);
      } else if (joined && (joined.repos?.length ?? 0) > 1) {
        setPage({ project: joined.id, repo: repo.id });
        setOnWhole(false);
        setAdding(false);
        setNotice(said);
      }
    });
  };

  const entries = useMemo(() => projectEntries(repos, projects), [repos, projects]);
  const shown = page ? pageEntry(entries, page) : null;
  // A project a card or a panel named (`settingsItem`): its page opens, by
  // the project's id or key or a repository's id, once the list is read.
  const arrival = useShellStore((s) =>
    s.settingsItem?.section === "projects" ? s.settingsItem.item : null,
  );
  useEffect(() => {
    if (arrival === null || repos.length === 0) return;
    // `batch:<repository>` opens that repository's page at its held batch (the Batches panel).
    const heldBatch = arrival.startsWith(HELD_BATCH_ITEM)
      ? arrival.slice(HELD_BATCH_ITEM.length)
      : null;
    const whole = arrival.startsWith(WHOLE_PROJECT_ITEM);
    const named = heldBatch ?? (whole ? arrival.slice(WHOLE_PROJECT_ITEM.length) : arrival);
    const project = projects.find((one) => one.id === named || one.key === named);
    const target = pageEntry(entries, { project: project?.id ?? null, repo: named });
    // The projects may still be unread: a project's id waits for them.
    if (!target && projects.length === 0) return;
    useShellStore.getState().clearSettingsItem();
    if (!target) return;
    open({ project: target.entry.project?.id ?? null, repo: target.chosen.id }, heldBatch);
    if (whole && target.entry.kind === "several") {
      setOnWhole(true);
      focusWhole.current = true;
    }
  }, [arrival, repos, projects, entries, open]);
  // A held-batch or Whole project arrival takes precedence over the page's default Back target.
  // A render of the same page must not move focus after that handoff.
  useEffect(() => {
    const panel = pagePanel.current;
    const back = panel?.querySelector<HTMLButtonElement>("[data-project-back]") ?? null;
    const entered = back !== previousBack.current;
    previousBack.current = back;
    const id = focusHold.current;
    const answer =
      id && id === shown?.chosen.id
        ? panel?.querySelector<HTMLButtonElement>(`[data-batch-hold="${CSS.escape(id)}"] button`)
        : null;
    const whole = focusWhole.current
      ? panel?.querySelector<HTMLElement>('[data-whole-project-tab][aria-selected="true"]')
      : null;
    if (answer) {
      focusHold.current = null;
      answer.focus();
    } else if (whole) {
      focusWhole.current = false;
      focusWithRing(whole);
    } else if (entered) {
      back?.focus();
    }
  });
  // A page whose project is gone (its last repository removed) gives way to the list.
  useEffect(() => {
    if (page && !shown && repos.length > 0) setPage(null);
  }, [page, shown, repos.length]);
  useEffect(() => {
    const id = focusLine.current;
    if (!id || shown) return;
    const button = list.current?.querySelector<HTMLButtonElement>(
      `[data-project-line="${CSS.escape(id)}"]`,
    );
    if (!button) return;
    focusLine.current = null;
    button.focus();
  });

  const back = () => {
    if (shown) focusLine.current = lineId(shown.entry);
    open(null);
  };
  // Escape on a page goes back to the list, not out of Settings around it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !shown || event.defaultPrevented) return;
    event.stopPropagation();
    back();
  };

  const computersFor = (repo: RepoView) =>
    computers?.length || repo.kind === "project" ? (computers ?? []) : null;

  if (shown) {
    const actions: ProjectPageActions = {
      onBack: back,
      onChoose: (repoId) => {
        focusHold.current = null;
        setPage((current) => (current ? { ...current, repo: repoId } : current));
        setNotice(null);
      },
      onAdding: (next) => {
        setAdding(next);
        setNotice(null);
      },
      onPatch: (repoId, changes) =>
        press(
          () => window.infinitary.repos.configure(repoId, changes),
          PROJECT_DRAWS.patch(repoId, changes),
          pressPlace(repoId, Object.keys(changes)[0] ?? ""),
        ),
      onRunsOn: (repoId, deviceId) =>
        void press(
          () => window.infinitary.devices.runsOn(repoId, deviceId),
          PROJECT_DRAWS.runsOn(repoId, deviceId),
          pressPlace(repoId, "runsOn"),
        ),
      onDetails: (repoId, changes) => {
        const at = pressPlace(repoId, "details");
        return listing.orSay(
          press(
            () => window.infinitary.repos.configure(repoId, changes),
            drawable(changes) ? PROJECT_DRAWS.patch(repoId, changes) : undefined,
            at,
          ),
          at,
        );
      },
      onApplyFile: (repoId, commit) =>
        void press(
          () => window.infinitary.repos.applyFileSettings(repoId, commit),
          undefined,
          pressPlace(repoId, "file"),
        ),
      onAdded: added,
      onRemove: (repoId) => {
        setNotice(null);
        void press(
          () => window.infinitary.repos.remove(repoId),
          PROJECT_DRAWS.remove(repoId),
          pressPlace(repoId, "remove"),
        );
      },
      // The repository's page is now its new project's, with its tab chosen
      // and the move said in the panel.
      onMoved: (repoId, moved) => {
        void listAgain().then(() => {
          open({ project: moved.project.id, repo: repoId });
          setNotice(
            m.settingsProjectsMoved({
              name: moved.repos[0]?.name ?? shown.chosen.name,
              project: moved.project.name,
            }),
          );
        });
      },
      onRename: (projectId, name) => {
        const at = pressPlace(projectId, "name");
        return listing.orSay(
          press(
            () => window.infinitary.projects.rename(projectId, name),
            PROJECT_DRAWS.renameProject(projectId, name),
            at,
          ),
          at,
        );
      },
    };
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: Escape from anywhere on the page goes back to the list.
      <div ref={pagePanel} onKeyDown={onKeyDown}>
        <ProjectPage
          key={shown.entry.project?.id ?? shown.chosen.id}
          entry={shown.entry}
          chosen={shown.chosen}
          adding={adding}
          notice={notice}
          repos={repos}
          moveTargets={moveTargets(projects, repos, shown.entry.project?.id ?? null)}
          computersFor={computersFor}
          words={words}
          onWhole={onWhole}
          setOnWhole={setOnWhole}
          actions={actions}
        />
      </div>
    );
  }

  return (
    <div>
      <div
        style={{
          fontSize: "var(--text-sm)",
          fontWeight: 500,
          color: "var(--fg-3)",
          marginBottom: LABEL_GAP,
          display: "flex",
          alignItems: "center",
          gap: "var(--space-2)",
        }}
      >
        {m.settingsProjectsLabel()}
        <InfoMark words={m.settingsProjectsIntro()} />
      </div>
      <div
        ref={list}
        style={{
          background: "var(--bg-1)",
          border: "1px solid var(--line-1)",
          borderRadius: "var(--radius-m)",
          overflow: "hidden",
        }}
      >
        {listing.error && (
          <div style={{ padding: "0 18px 12px", borderBottom: "1px solid var(--line-1)" }}>
            <SettingError error={listing.error} surface="projects" />
          </div>
        )}
        {repos.length === 0 && !listing.error && (
          <div
            style={{
              padding: "12px 18px",
              borderBottom: "1px solid var(--line-1)",
              fontSize: "var(--text-sm)",
              color: "var(--fg-3)",
            }}
          >
            {m.settingsProjectsEmpty()}
          </div>
        )}
        {entries.map((entry) => (
          <ProjectLine
            key={entry.kind === "several" ? entry.project.id : entry.repo.id}
            entry={entry}
            folder={folderPath}
            computers={entry.kind === "one" ? computersFor(entry.repo) : null}
            refusal={refusalOf(listing.errors, [
              ...membersOf(entry).map((repo) => repo.id),
              ...(entry.project ? [entry.project.id] : []),
            ])}
            onOpen={() => {
              const first = membersOf(entry)[0];
              if (first) open({ project: entry.project?.id ?? null, repo: first.id });
            }}
          />
        ))}
        <AddProject
          repos={repos}
          first={listing.value !== null && repos.every((repo) => repo.kind === "personal")}
          onAdded={added}
          foot={<ProjectsFolderLine folder={folder} />}
        />
      </div>
    </div>
  );
}

/**
 * One project's line in the list: its name, the quiet words that say how it
 * differs from a new project, and a chevron pointing to its page. A project
 * of several names its task key and how many repositories it holds.
 */
function ProjectLine({
  entry,
  folder,
  computers,
  refusal,
  onOpen,
}: {
  entry: ProjectEntry;
  /** The projects folder, or null while it is unread. */
  folder: string | null;
  /** Computers that run work, or null when Runs on is not drawn. */
  computers: ReturnType<typeof useWorkComputers> | null;
  /** Why it is back here after Remove. */
  refusal: string | undefined;
  onOpen: () => void;
}) {
  const several = entry.kind === "several";
  const repo = several ? null : entry.repo;
  const words = repo
    ? projectRowWords(repo, folder, computers ? runsOnWhere(repo, computers) : null)
    : [];
  const showPath =
    repo !== null &&
    repo.kind !== "personal" &&
    folder !== null &&
    words.includes(PROJECT_ROW_WORDS.linked);
  const line = (
    <button
      type="button"
      data-project-line={lineId(entry)}
      onClick={onOpen}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        width: "100%",
        padding: "12px 18px",
        background: "transparent",
        border: "none",
        cursor: "pointer",
        textAlign: "start",
        color: "inherit",
        font: "inherit",
      }}
    >
      <span style={{ display: "flex", alignItems: "baseline", gap: 12, minWidth: 0 }}>
        <span
          style={{
            fontSize: "var(--text-sm)",
            color: "var(--fg-1)",
            whiteSpace: "nowrap",
          }}
        >
          {several ? entry.project.name : repo?.name}
        </span>
        {several ? (
          <span
            data-project-words
            style={{
              fontFamily: "var(--font-ui)",
              fontSize: "var(--text-sm)",
              color: "var(--fg-3)",
              whiteSpace: "nowrap",
            }}
          >
            <span className="inf-mono">{entry.project.key}</span>
            {FACT_GAP}
            {m.settingsProjectsRepositoryCount({ count: entry.repos.length })}
          </span>
        ) : (
          words.length > 0 && (
            <span
              data-project-words
              style={{
                fontFamily: "var(--font-ui)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-3)",
                whiteSpace: "nowrap",
              }}
            >
              {words.map((word, index) => (
                <span key={word}>
                  {index > 0 && FACT_GAP}
                  <span data-project-word>{word}</span>
                </span>
              ))}
            </span>
          )
        )}
        {showPath && (
          <span
            data-project-path
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "var(--text-xs)",
              color: "var(--fg-3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {repo?.path}
          </span>
        )}
      </span>
      <span style={{ display: "inline-flex", color: "var(--fg-3)", flexShrink: 0 }}>{chevron}</span>
    </button>
  );
  const refused = refusal && (
    <div style={{ padding: "0 18px 12px" }}>
      <SettingError error={refusal} surface="project-remove" />
    </div>
  );
  return several ? (
    <div data-project-group={entry.project.key} style={{ borderBottom: "1px solid var(--line-1)" }}>
      {line}
      {refused}
    </div>
  ) : (
    <div data-project-line-of={entry.repo.id} style={{ borderBottom: "1px solid var(--line-1)" }}>
      {line}
      {refused}
    </div>
  );
}

/**
 * Where new projects go (design skill `components/projects/ProjectsFolder`):
 * one line under Add project naming the folder Firstmate clones into and
 * starts new projects in, picked with the system's folder picker. Choosing
 * writes nothing until the core accepts the folder; a refusal is shown under
 * the line and the line reads the saved folder again. Projects already set
 * up never move.
 */
function ProjectsFolderLine({ folder }: { folder: ReturnType<typeof useProjectsFolder> }) {
  const { save } = folder;
  // The button whose folder the first mate's computer is judging, while it does.
  const [pressed, setPressed] = useState<"choose" | "default">("choose");
  const [choosing, setChoosing] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const pathCut = useCutWords(folder.value?.path);
  // A view takes the folder's path on the first mate's computer, since a
  // folder picker here shows only this computer's folders (docs/run.md).
  const there = useShellStore((s) => (isView(s.thisMac) ? s.thisMac.name : null));
  const [typed, setTyped] = useState<string | null>(null);

  const saveTyped = () => {
    const path = typed?.trim();
    if (!path || folder.saving) return;
    void save(() => window.infinitary.repos.setFolder(path)).then((saved) => {
      if (saved) setTyped(null);
    });
  };

  const choose = () => {
    if (there) {
      setTyped(folder.value?.path ?? "");
      return;
    }
    setChoosing(true);
    setPressed("choose");
    setPickError(null);
    void window.infinitary.app
      .chooseFolder(folder.value?.path)
      .then(
        (picked) => {
          if (picked) void save(() => window.infinitary.repos.setFolder(picked));
        },
        () => setPickError(m.settingsProjectsFolderPickerFailed()),
      )
      .finally(() => setChoosing(false));
  };

  const useDefault = () => {
    setPressed("default");
    setPickError(null);
    void save(() => window.infinitary.repos.setFolder(null));
  };

  return (
    <div
      data-setting="projects-folder"
      style={{ marginTop: "var(--space-3)", fontSize: "var(--text-sm)" }}
    >
      {there && typed !== null ? (
        <form
          style={{ display: "flex", gap: "var(--space-2)" }}
          onSubmit={(event) => {
            event.preventDefault();
            saveTyped();
          }}
        >
          <Input
            aria-label={FOLDER_THERE_WORDS.label(there)}
            mono
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoFocus
          />
          <Button type="submit" size="sm" disabled={!typed.trim()} pending={folder.saving}>
            {m.settingsProjectsFolderSave()}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setTyped(null)}>
            {m.settingsProjectsFolderCancel()}
          </Button>
        </form>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", minWidth: 0 }}>
          <span style={{ color: "var(--fg-3)", whiteSpace: "nowrap" }}>
            {m.settingsProjectsFolderLine()}
          </span>
          {folder.value && (
            <>
              <span
                data-projects-folder-path
                {...pathCut}
                style={{
                  minWidth: 0,
                  fontFamily: "var(--font-mono)",
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-2)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {folder.value.path}
              </span>
              {!folder.value.custom && (
                <span
                  style={{ color: "var(--fg-3)", fontSize: "var(--text-xs)", whiteSpace: "nowrap" }}
                >
                  {m.settingsProjectsFolderDefault()}
                </span>
              )}
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={!folder.value || folder.saving}
            pending={choosing || (folder.saving && pressed === "choose")}
            pendingLabel={choosing ? m.settingsProjectsFolderChoosing() : m.uiButtonPending()}
            onClick={choose}
          >
            {m.settingsProjectsFolderChoose()}
          </Button>
          {folder.value?.custom && (
            <Button
              variant="ghost"
              size="sm"
              disabled={choosing}
              pending={folder.saving && pressed === "default"}
              onClick={useDefault}
            >
              {m.settingsProjectsFolderUseDefault()}
            </Button>
          )}
        </div>
      )}
      <SettingError error={pickError ?? folder.error} />
    </div>
  );
}

/** The projects folder as Settings last read it, shared by the rows and the folder line. */
function useProjectsFolder() {
  const folder = useSettingSave(() => window.infinitary.repos.folder());
  const { refresh } = folder;
  // Read with the tab, not with the folder line, which waits behind Add project: a row says
  // whether its folder sits outside this one.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return folder;
}
