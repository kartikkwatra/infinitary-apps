import { existsSync, renameSync } from "node:fs";
import { expect, it, vi } from "vitest";
import {
  adoptHere,
  gitProject,
  model,
  placedWorldHooks,
  world,
} from "../../../tests/helpers/placedWorld";

/**
 * A task on a computer that runs work whose folder there is missing (issue
 * #3590; docs/task-record.md, "A folder that is away"): only that computer
 * can read its disk, so it tells its home which folder is missing. The home
 * keeps the task open with the words unspent and says so once, and the task
 * goes on once the folder is back. Real home, computer, connection and Pi
 * over the stub model (`placedWorld.ts`).
 */

// Integration budget (docs/test-cohorts/away-copies.md): real git on both sides and a restart of the computer.
vi.setConfig({ testTimeout: 15_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

let ahead = 0;
placedWorldHooks({
  now: () => Date.now() + ahead,
  reset: () => {
    ahead = 0;
  },
});

it("keeps the task open while its folder on that computer is missing, and goes on once it is back", async () => {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.alloc(0)));
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([{ text: "Started on the footer." }, { text: "Carried on." }]);
  const taskId = "t-away";
  await at.start(taskId, "Continue the footer change.", repo.id);
  await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
  const { work } = at.folders(taskId);
  expect(existsSync(work)).toBe(true);

  renameSync(work, `${work}-aside`);
  await at.restartComputer();
  await at.inReach(taskId);
  await home.supervisor.steer.steerCrewmate(taskId, "Read the next part.").catch(() => {});
  const said = () =>
    home.tasks.timeline(taskId).filter((event) => event.text?.includes(`is back at ${work}`));
  await expect.poll(() => said().length).toBe(1);
  const again = () => {
    ahead += 20 * 60_000;
    return home.supervisor.watch.sweepTaskLane(taskId, Date.now() + ahead);
  };
  await again();
  expect(said()).toHaveLength(1);
  expect(home.tasks.get(taskId)?.status).toBe("active");
  expect(home.inbox.allFor(taskId).map((row) => row.text)).toEqual(["Read the next part."]);

  renameSync(`${work}-aside`, work);
  await again();
  await expect.poll(() => home.inbox.allFor(taskId)).toEqual([]);
  expect(home.tasks.get(taskId)?.status).toBe("active");
});
