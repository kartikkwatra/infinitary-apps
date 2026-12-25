import { join } from "node:path";
import { startHomeForges } from "@core/forge/homeForges";
import type { HostCapabilities } from "@core/host";
import { startHomeKnowledge } from "@core/knowledge/homeKnowledge";
import type { AppPaths } from "@core/paths";
import type { TaskService } from "@core/tasks/taskService";
import type { RepoRegistry } from "@core/workspace/repoRegistry";
import { seedProject } from "@core/workspace/seedProject";
import type Database from "better-sqlite3";
import { expect, vi } from "vitest";
import type { scaleMeter } from "./scaleWork";

// INF-15070: neither host discovery nor the standing directions need a whole project view.
export async function measureProjects(
  { measure, catalogs }: ReturnType<typeof scaleMeter>,
  db: Database.Database,
  paths: AppPaths,
  repos: RepoRegistry,
  tasks: TaskService,
  count: number,
) {
  const host = "github.corp.example";
  for (const name of [
    "harbor",
    "dock",
    ...Array.from({ length: count - 2 }, (_, n) => `library-${n}`),
  ])
    seedProject(db, {
      id: `repo-${name}`,
      name,
      path: join(paths.fleetDir, name),
      origin: `https://${host}/acme/${name}.git`,
      delivery: "queue-pr",
    });
  repos.stampKnownHosts([{ host, kind: "github" }]);
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: paths.fleetDir, resourcesDir: paths.fleetDir },
    } as unknown as Pick<HostCapabilities, "app">,
    paths,
    repos,
    push: () => {},
  });
  const knowledge = startHomeKnowledge({
    db,
    paths,
    repos,
    tasks,
    closingResolutionOf: () => undefined,
    broadcastEvent: () => {},
    now: () => Date.now(),
  });
  for (const name of ["harbor", "dock"])
    knowledge.directions.change({
      op: "add",
      id: `${name}-green`,
      scope: `repo-${name}`,
      text: `Keep ${name}'s main check green before any release.`,
      reason: "The captain asked.",
    });
  const get = vi.spyOn(repos, "get");
  const list = vi.spyOn(repos, "list");
  try {
    await measure("git start hosts", () => {
      expect(forges.signIns.knownHosts()).toContainEqual({ host, kind: "github" });
      expect(forges.signIns.gitHosts()).toContain("github.com");
      catalogs(list.mock.calls.length);
      return 1;
    });
    await measure("standing directions", () => {
      const applying = knowledge.directions.applying("repo-harbor");
      const standing = knowledge.directions.standing({
        kind: "crewmate",
        taskId: "running-0",
        repoId: "repo-dock",
      });
      expect(applying.map(({ id, scopeName }) => ({ id, scopeName }))).toEqual([
        { id: "harbor-green", scopeName: "harbor" },
      ]);
      expect(standing.map(({ id, scopeName }) => ({ id, scopeName }))).toEqual([
        { id: "dock-green", scopeName: "dock" },
      ]);
      return applying.length + standing.length;
    });
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  } finally {
    list.mockRestore();
    get.mockRestore();
  }
}
