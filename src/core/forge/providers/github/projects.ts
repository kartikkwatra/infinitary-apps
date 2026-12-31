import { ForgeError, type ForgeProject } from "../../forge";

/** The most repos one listing reads (100 a page). */
const MAX_LISTED_PROJECTS = 1000;

/**
 * Every repo the sign-in lists, newest change first, 100 a page up to
 * `MAX_LISTED_PROJECTS`; `complete` is false when GitHub had more.
 */
export async function listGitHubProjects(
  read: (path: string) => Promise<unknown>,
): Promise<{ projects: ForgeProject[]; complete: boolean }> {
  const projects: ForgeProject[] = [];
  for (let page = 1; page <= MAX_LISTED_PROJECTS / 100; page++) {
    const repos = (await read(
      `/user/repos?sort=updated&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`,
    )) as {
      full_name: string;
      clone_url: string;
      html_url?: string;
      updated_at?: string;
      private?: boolean;
    }[];
    projects.push(
      ...repos.map((repo) => ({
        fullName: repo.full_name,
        cloneUrl: repo.clone_url,
        url: repo.html_url ?? null,
        updatedAt: repo.updated_at ?? null,
        private: repo.private === true,
      })),
    );
    if (repos.length < 100) return { projects, complete: true };
  }
  return { projects, complete: false };
}

/** One repo by its exact owner/name, or null when the sign-in cannot see it. */
export async function findGitHubProject(
  fullName: string,
  read: (path: string) => Promise<unknown>,
): Promise<ForgeProject | null> {
  const [owner, name, ...extra] = fullName.split("/");
  if (!owner || !name || extra.length > 0) return null;
  try {
    const repo = (await read(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    )) as {
      full_name: string;
      clone_url: string;
      html_url?: string;
      updated_at?: string;
      private?: boolean;
      permissions?: { push?: boolean };
    };
    return {
      fullName: repo.full_name,
      cloneUrl: repo.clone_url,
      url: repo.html_url ?? null,
      updatedAt: repo.updated_at ?? null,
      private: repo.private === true,
      ...(typeof repo.permissions?.push === "boolean" ? { canPush: repo.permissions.push } : {}),
    };
  } catch (caught) {
    if (caught instanceof ForgeError && caught.failure === "not-found") return null;
    throw caught;
  }
}
