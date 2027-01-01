/**
 * INF-16814: a case over the crew harness's real workspace ends with the
 * copies of the tasks it closed parked. The record reads closed before the
 * copy is parked, and the park makes the pool's folder under the case's app
 * folder: one that outlives the case makes that folder again after the
 * file's cleanup removed it, and the run's temp check fails with every test
 * passing. Real git, since only a real copy is parked.
 */
import { TaskService } from "@core/tasks/taskService";
import { expect, it, onTestFinished, vi } from "vitest";
import { fakeCrewmate, intentOf, reboot, setup } from "./crewHarness";
import { gitRepo } from "./crewHarnessGit";

// Real git, not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../../src/core/utilityQos", async (importOriginal) =>
  (await import("./unclampedQos")).unclampedQos(importOriginal),
);

type Harness = ReturnType<typeof setup>;

it.each([
  { crew: "of the first launch", closes: async (h: Harness) => h.supervisor },
  {
    crew: "of a restarted app",
    closes: async (h: Harness) => {
      await h.supervisor.disposeAll();
      if (!h.realWorkspace) throw new Error("The harness has no real workspace.");
      const { paths, db, repos, realWorkspace: workspace } = h;
      return reboot({ paths, db, repos, workspace }, async () => fakeCrewmate());
    },
  },
])(
  "waits at the end of a case for the copy the crew $crew closed to be parked",
  async ({ closes }) => {
    // Vitest runs these last in, first out: this one, registered before the harness's, runs after it.
    onTestFinished(() => expect(h.realWorkspace?.pooledTrees()).toHaveLength(1));
    const h: Harness = setup(fakeCrewmate(), { realWorkspace: true });
    const { repo } = await h.repos.setup({ kind: "adopt", path: gitRepo().dir, name: "meterlab" });
    const { taskId, started } = await h.supervisor.intake.commission({
      title: "Read the meter",
      intent: intentOf("read the meter"),
      repoId: repo.id,
    });
    await started;

    const crew = await closes(h);
    await crew.sessions.interruptCrewmate(taskId, "cancel");

    expect(h.tasks.list().filter(TaskService.isClosed)).toHaveLength(1);
  },
);
