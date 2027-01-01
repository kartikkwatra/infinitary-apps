import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

// The person's answer on outside issue #2427: every merge card names the branch
// its change goes into, so a wrong one shows before they press Merge.
describe("the branch a merge card names", () => {
  const git = (root: string, ...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });

  /**
   * A project whose clone was made while its host's default was main, which is
   * trunk now, with only the branch local checked out; and the card's branch as
   * its strip reads.
   */
  function card(at: {
    workingBranch?: string;
    into?: string;
    base?: string;
    delivery?: "direct-pr" | "queue-pr" | "local-only";
  }) {
    const delivery = at.delivery ?? "queue-pr";
    const root = scratchDir("infinitary-change-base-");
    execFileSync("git", ["init", "-q", "--initial-branch=local", root], { stdio: "pipe" });
    git(root, "config", "user.name", "Test");
    git(root, "config", "user.email", "test@localhost");
    git(root, "commit", "-q", "--allow-empty", "-m", "chore: start");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true });
    const repos = new RepoRegistry(db, join(root, "fleet"));
    seedProject(db, {
      id: "repo-meter",
      name: "meter",
      path: root,
      delivery,
      origin: "https://github.com/acme/meter.git",
    });
    if (at.workingBranch) repos.configure("repo-meter", { workingBranch: at.workingBranch });
    seedTask(tasks, {
      id: "t1",
      title: "Read the meter",
      status: "idle",
      repoId: "repo-meter",
      ...(at.into ? { shape: { kind: "implement", into: at.into } } : {}),
    });
    seedDelivery(tasks, "t1", {
      mode: delivery,
      ...(at.base ? { prNumber: 42, prBase: at.base } : {}),
    });
    const redraw = vi.fn();
    let now = 1;
    const host = { branch: "trunk", down: false, reads: 0 };
    const hostDefaultBranch = async () => {
      host.reads += 1;
      if (host.down) throw new Error("the host did not answer");
      return host.branch;
    };
    const options = { tasks, repos, hostDefaultBranch } as unknown as CrewSupervisorOptions;
    const facts = new SettleFacts(options, {
      now: () => now,
      taskDelivery: () => delivery,
      reviewOpen: () => false,
      redraw,
    });
    const names = () =>
      (facts.strip("t1") ?? "")
        .match(/<span data-fact="into">.*?<\/span><\/span>/)?.[0]
        .replace(/<[^>]*>/g, "");
    const minuteOn = () => {
      now += 60_000;
    };
    return { names, redraw, minuteOn, host };
  }

  it("is the pull request's own base, over the branch the work was given", () => {
    expect(card({ into: "release", base: "main" }).names()).toBe("into main");
  });

  it("is the branch the work goes into while no pull request's base was read", () => {
    expect(card({ into: "release", workingBranch: "staging" }).names()).toBe("into release");
    expect(card({ workingBranch: "staging" }).names()).toBe("into staging");
  });

  it.each(["direct-pr", "queue-pr"] as const)(
    "is the default branch the host names, not the one the folder was cloned with (%s)",
    async (delivery) => {
      const { names, redraw } = card({ delivery });
      names();
      await expect.poll(() => redraw.mock.calls.length).toBe(1);
      expect(names()).toBe("into trunk");
    },
  );

  it("is the checked-out branch for a local merge whose default is no local branch, over an earlier pull request's base", async () => {
    const { names, redraw, host } = card({ delivery: "local-only", base: "release" });
    names();
    await expect.poll(() => redraw.mock.calls.length).toBe(1);
    expect(names()).toBe("into local");
    expect(host.reads).toBe(0);
  });

  // Every record change draws the open cards again, and each read asks the host.
  it("reads a project's branch at most once a minute, and follows one that changed", async () => {
    const { names, redraw, minuteOn, host } = card({});
    names();
    await expect.poll(() => redraw.mock.calls.length).toBe(1);
    host.branch = "next";
    for (let draw = 0; draw < 20; draw += 1) expect(names()).toBe("into trunk");
    expect(host.reads).toBe(1);
    minuteOn();
    names();
    await expect.poll(() => redraw.mock.calls.length).toBe(2);
    expect(names()).toBe("into next");
  });

  it("keeps the last answer while the host cannot be read, and names none before the first", async () => {
    const { names, redraw, minuteOn, host } = card({});
    host.down = true;
    names();
    await expect.poll(() => host.reads).toBe(1);
    minuteOn();
    host.down = false;
    expect(names()).toBeUndefined();
    await expect.poll(() => redraw.mock.calls.length).toBe(1);
    minuteOn();
    host.down = true;
    names();
    await expect.poll(() => host.reads).toBe(3);
    expect(names()).toBe("into trunk");
  });
});
