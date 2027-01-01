import type { ProjectTagView } from "@shared/tags";
import type { ProjectView } from "@shared/tasks";
import { useEffect, useState } from "react";
import { appReadExecutor } from "../plugins/reads/appExecutor";
import { useSettingSave } from "../settings/useSettingSave";

const NO_TAGS: ProjectTagView[] = [];

function tagsOf(projects: readonly ProjectView[], projectId: string): ProjectTagView[] {
  return projects.find((project) => project.id === projectId)?.tags ?? NO_TAGS;
}

/** One project's tags for the page that changes them: the shared project list feeds its writer. */
export function useProjectTagsSave(projectId: string) {
  const tags = useSettingSave(async () =>
    tagsOf(await window.infinitary.projects.list(), projectId),
  );
  const { apply } = tags;
  useEffect(
    () =>
      appReadExecutor().subscribe(
        "projects.list",
        {},
        {
          onValue: (value) => apply(tagsOf(value as ProjectView[], projectId)),
          onError: () => {},
        },
      ),
    [apply, projectId],
  );
  return tags;
}

/**
 * A project's tags as the project list carries them (docs/task-tags.md),
 * read again whenever they change, here or by the first mate. Empty while
 * unread, for no project, and for a core too old to carry tags.
 */
export function useProjectTags(projectId: string | null | undefined): readonly ProjectTagView[] {
  const [projects, setProjects] = useState<readonly ProjectView[]>([]);
  useEffect(
    () =>
      appReadExecutor().subscribe(
        "projects.list",
        {},
        {
          onValue: (value) => setProjects(value as ProjectView[]),
          onError: () => {},
        },
      ),
    [],
  );
  return projectId ? tagsOf(projects, projectId) : NO_TAGS;
}
