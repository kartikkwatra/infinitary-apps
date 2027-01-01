/**
 * The approved plan of INF-18770: a project's Runs in decides each task as it
 * starts, and a started task stays where it is. INF-24121's: a cloud sandbox
 * is a place Runs on names, for the project or for one task, whose own word
 * wins, and "the place is set once at the start". A bounded check: every order
 * of six choices, starts and returned starts, and of four with the places
 * Runs on names, on the real records.
 */
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD, type RunsIn } from "@shared/runsIn";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedTask } from "./seedTask";
import { inCloud } from "./taskRunsOn";
import { TaskService } from "./taskService";

const CHOICES = ["choose docker", "choose a working copy", "start", "return"] as const;
const PLACES = [
  "choose docker",
  "the project goes to the cloud",
  "the project comes back",
  "the task is named for the cloud",
  "the task is named for this computer",
  "start",
  "return",
] as const;
type Step = (typeof CHOICES | typeof PLACES)[number];

function* orders(steps: readonly Step[], length: number): Generator<Step[]> {
  if (length === 0) yield [];
  else
    for (const before of orders(steps, length - 1))
      for (const step of steps) yield [...before, step];
}

const project = {
  delivery: "local-only" as const,
  kind: "project" as const,
  runsIn: null as RunsIn,
  runsOn: null as string | null,
};

function service() {
  return new TaskService({
    db: freshDatabase(),
    strict: true,
    repos: { get: (id) => (id === "website" ? project : undefined) },
  });
}

describe("where a started task runs its commands", () => {
  it.each([
    ["Runs in", CHOICES, 6],
    ["Runs on", PLACES, 4],
  ] as const)(
    "is what %s said as it started, in every order of choices, starts and returns",
    async (_, steps, longest) => {
      const tasks = service();
      let tried = 0;
      for (const order of orders(steps, longest)) {
        const id = `t${tried++}`;
        project.runsIn = null;
        project.runsOn = null;
        let own: string | undefined;
        seedTask(tasks, { id, title: id, status: "queued", repoId: "website" });
        let started: { runsIn: RunsIn } | undefined;
        for (const step of order) {
          if (step === "choose docker") project.runsIn = "docker";
          else if (step === "choose a working copy") project.runsIn = null;
          else if (step === "the project goes to the cloud") project.runsOn = CLOUD;
          else if (step === "the project comes back") project.runsOn = null;
          else if (step.startsWith("the task is named")) {
            if (started) continue;
            own = step.endsWith("the cloud") ? CLOUD : RUNS_ON_THIS_MAC;
            tasks.updateFields(id, { runsOn: { ask: own, words: "" } }, "captain");
          } else if (step === "start") {
            if (tasks.starts.claimForDispatch(id))
              started = { runsIn: (own ?? project.runsOn) === CLOUD ? CLOUD : project.runsIn };
          } else if (started) {
            tasks.starts.returnStart(id, { kind: "retry", text: "not confirmed" });
            started = undefined;
          }
          if (started) {
            expect(tasks.placement.settleRunsIn(id, project), order.join(", ")).toBe(
              started.runsIn,
            );
            // Its reviews, models and Details read the place from the record alone.
            const task = tasks.get(id);
            const reads = { task: (other: string) => tasks.get(other), repo: () => project };
            expect(task && inCloud(task, reads), order.join(", ")).toBe(started.runsIn === CLOUD);
          }
        }
        await freeSpentMemory();
      }
      expect(tried).toBe(steps.length ** longest);
    },
    60_000,
  );
});
