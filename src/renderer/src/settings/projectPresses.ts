import { type RepoPolicyPatch, type RepoView, reviewGateOn } from "@shared/repos";
import type { ProjectView } from "@shared/tasks";
import { namesOf } from "./projectGroups";
import { allSaid, type SettingDraw } from "./settingSave";

/** Every repository with the projects they belong to, read and saved as one: a page opens against both. */
export type ListedProjects = { repos: RepoView[]; projects: ProjectView[] };

type Draw = SettingDraw<ListedProjects>;

/** The control a press was made on, whose words stand there: one repository's or project's `key`. */
export function pressPlace(id: string, key: string): string {
  return `${id}:${key}`;
}

/** Why each press on the controls of `ids` was not made: the list says it once the page it was made on is closed. */
export function refusalOf(
  errors: Readonly<Record<string, string>> | undefined,
  ids: readonly string[],
): string | undefined {
  return allSaid(
    ...Object.entries(errors ?? {}).flatMap(([at, said]) =>
      ids.some((id) => at.startsWith(`${id}:`)) ? [said] : [],
    ),
  );
}

/** What the page asks of the presses made on it. */
export type PressWords = {
  /** Why the last press on a control was not made. */
  error: (id: string, key: string) => string | undefined;
  /** Whether a press there waits for the first mate's computer to judge it. */
  working: (id: string, key: string) => boolean;
};

const onRepo =
  (id: string, change: (repo: RepoView) => RepoView): Draw =>
  (listed) => ({
    ...listed,
    repos: listed.repos.map((repo) => (repo.id === id ? change(repo) : repo)),
  });

/** The changes the window can draw: a new folder or address is the first mate's computer's to read. */
export function drawable(patch: RepoPolicyPatch): boolean {
  return patch.path === undefined && patch.origin === undefined;
}

/** `patch` over a repository as its computer saves it, `at` being when it was pressed. */
function patched(repo: RepoView, patch: RepoPolicyPatch, at: number): RepoView {
  const next: RepoView = {
    ...repo,
    name: patch.name ?? repo.name,
    delivery: patch.delivery ?? repo.delivery,
    autonomy: patch.autonomy ?? repo.autonomy,
    decisionCards: patch.decisionCards ?? repo.decisionCards,
    mergeNotes: patch.mergeNotes ?? repo.mergeNotes,
  };
  if (patch.scope !== undefined) next.scope = patch.scope;
  if (patch.costLimit !== undefined) next.costLimit = patch.costLimit;
  if (patch.rigor !== undefined) next.rigor = patch.rigor;
  if (patch.runsIn !== undefined) next.runsIn = patch.runsIn;
  if (patch.batchGap !== undefined) next.batchGap = patch.batchGap ?? undefined;
  if (patch.workingBranch !== undefined) next.workingBranch = patch.workingBranch ?? undefined;
  if (patch.forgeAccount !== undefined) next.forgeAccount = patch.forgeAccount ?? undefined;
  if (patch.contributorDisclosure !== undefined)
    next.contributorDisclosure = patch.contributorDisclosure ?? undefined;
  if (patch.contributionDestination && repo.contribution)
    next.contribution = { ...repo.contribution, destination: patch.contributionDestination };
  // Off keeps a record already there, with the task and evidence that started it.
  if (patch.requireChecks !== undefined)
    next.noChecks = patch.requireChecks ? undefined : (repo.noChecks ?? { at });
  if (
    patch.reviewGate !== undefined &&
    (repo.reviewGate === undefined || patch.reviewGate !== reviewGateOn(repo))
  )
    next.reviewGate = { state: patch.reviewGate ? "on" : "off", at, from: "person" };
  return next;
}

/** A renamed repository in its project, which is found by its name; a project of one takes the name too. */
function renamedIn(project: ProjectView, was: string, name: string): ProjectView {
  if (was === name || project.archived || !namesOf(project).includes(was)) return project;
  return {
    ...project,
    ...(namesOf(project).length === 1 ? { name } : {}),
    repo: project.repo?.name === was ? { ...project.repo, name } : project.repo,
    ...(project.repos
      ? { repos: project.repos.map((one) => (one.name === was ? { ...one, name } : one)) }
      : {}),
  };
}

export const PROJECT_DRAWS = {
  patch: (id: string, patch: RepoPolicyPatch): Draw => {
    const at = Date.now();
    const draw = onRepo(id, (repo) => patched(repo, patch, at));
    return (listed) => {
      const was = listed.repos.find((repo) => repo.id === id)?.name;
      const { name } = patch;
      const next = draw(listed);
      return was === undefined || name === undefined
        ? next
        : { ...next, projects: next.projects.map((project) => renamedIn(project, was, name)) };
    };
  },
  runsOn: (id: string, deviceId: string | null): Draw =>
    onRepo(id, (repo) => ({ ...repo, runsOn: deviceId })),
  remove:
    (id: string): Draw =>
    (listed) => ({ ...listed, repos: listed.repos.filter((repo) => repo.id !== id) }),
  renameProject:
    (id: string, name: string): Draw =>
    (listed) => ({
      ...listed,
      projects: listed.projects.map((one) => (one.id === id ? { ...one, name } : one)),
    }),
};
