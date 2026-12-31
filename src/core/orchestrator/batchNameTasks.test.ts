import type { RepoView } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import type { NameFilesOn } from "../batches/nameRules";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { batchNameTasks } from "./batchNameTasks";

// Intent: INF-23525's approved plan: Add first "files a crew task that adds the new name beside
// the old one", and while a name waits "saving another replaces it and steers the same task".

const REPO = "repo-meter";
const FILES: NameFilesOn[] = [
  {
    branch: "main",
    commit: "9d1c7e2a4b6f8091a3c5e7d9f1b3a5c7e9d1f3b5",
    checksOld: [".github/workflows/ci.yml"],
    checksNew: [],
    othersOld: ["docs/batches.md"],
    there: [],
  },
];
const names = (name: string) => ({ before: "infinitary-batch/", name });

function home() {
  const db = freshDatabase();
  const repos = new RepoRegistry(db, "/fleet");
  seedProject(db, {
    id: REPO,
    name: "meter",
    path: "/code/meter",
    origin: "https://github.com/acme/meter.git",
    delivery: "queue-pr",
  });
  const tasks = new TaskService({ db, strict: true, repos });
  const steers = vi.fn(async () => ({}));
  const drops = vi.fn(async () => ({ ok: true, text: "" }));
  const supervisor = {
    steer: { steerInternal: steers },
    settling: { drops: { drop: drops } },
    facts: { broadcastCrewCounts: () => {} },
    watch: { sweepGates: async () => {} },
  };
  const filed = batchNameTasks({
    tasks,
    supervisor: () => supervisor as never,
    now: () => 1_790_000_000_000,
  });
  return { tasks, filed, steers, drops, repo: repos.get(REPO) as RepoView };
}

describe("the task that adds a batch branch name", () => {
  it("is ready to start as it is filed, and a second name replaces its whole goal and steers it once it started", () => {
    const { tasks, filed, steers, repo } = home();
    const first = filed.add(repo, names("acme/batch-"), FILES);
    expect(tasks.get(first.id)).toMatchObject({
      repoId: REPO,
      status: "open",
      startPolicy: "when-ready",
    });
    expect(filed.stands(first.id)).toBe("open");

    expect(filed.add(repo, names("train/"), FILES, first.id)).toEqual(first);
    const second = tasks.get(first.id);
    expect(second?.title).toContain("train/");
    expect(second?.goal).not.toContain("acme/batch-");
    expect(second?.prompt).toBe(`Goal: ${second?.goal}`);
    expect(steers).not.toHaveBeenCalled();

    tasks.starts.dispatch(first.id, {
      workspace: { repoDir: "/code/meter", worktreeDir: "/fleet/meter", branch: "inf/add-train" },
      accountId: null,
      assignee: "crewmate 1",
    });
    filed.add(repo, names("release/"), FILES, first.id);
    expect(steers).toHaveBeenCalledOnce();
    expect(tasks.listLive().map((task) => task.id)).toEqual([first.id]);
  });

  // Intent: "until every listed check file at a new batch's base holds both names": where some rules
  // run from the default branch's copy, the change has to reach the branch whose file lacks the name.
  it("goes into the default branch where only its copy lacks the name, and asks for that copy too where both do", () => {
    const { tasks, filed, repo } = home();
    const on = (branch: string, checksNew: string[]): NameFilesOn => ({
      ...(FILES[0] as NameFilesOn),
      branch,
      checksNew,
    });
    const both = filed.add(repo, names("acme/batch-"), [on("staging", []), on("main", [])]);
    expect(tasks.get(both.id)?.shape?.into).toBeUndefined();
    expect(tasks.get(both.id)?.goal).toContain("as work that goes into main");

    const known = [".github/workflows/ci.yml"];
    const short = [on("staging", known), on("main", [])];
    const second = filed.add(repo, names("acme/batch-"), short, both.id);
    expect(second.id).not.toBe(both.id);
    expect(tasks.get(second.id)?.shape?.into).toBe("main");
    expect(tasks.get(second.id)?.goal).toContain("The change is needed on main");
  });
});
