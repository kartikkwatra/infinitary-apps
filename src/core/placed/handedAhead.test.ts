import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { HandedAhead } from "./handedAhead";

// docs/leftover-programs.md, "On a computer that runs work" (review INF-24000): a retry's
// crewmate "hears nothing" of the stops handed on to it that ran where it never ran, also after a
// restart of the app, and hears what the close did on a computer it ran on and moved off.
it("tells handed-on stops from what a retry left on a computer it ran on, holding nothing across a restart", () => {
  const tasks = new TaskService({ db: freshDatabase() });
  const seeded = (id: string, deviceId?: string) =>
    seedTask(tasks, {
      id,
      title: "Serve the site",
      status: "idle",
      ...(deviceId ? { deviceId } : {}),
    });
  seeded("t-first", "mini");
  seeded("t-retry");
  seeded("t-other");
  const keyed = (id: string) => ({ id, key: tasks.get(id)?.key ?? id });
  tasks.turns.recordEscalation({
    from: keyed("t-first"),
    to: keyed("t-retry"),
    attempt: 2,
    tier: "high",
  });
  tasks.close("t-first", { status: "dropped", reason: "superseded", actor: "host" });

  const restarted = new HandedAhead({ tasks, retire: () => {} });
  const only = (deviceId: string, task: string, order: string) =>
    restarted.onlyHandedOn(deviceId, task, order);
  expect(only("mini", "t-retry", "close:t-retry")).toBe(true);
  expect(only("mini", "t-retry", "move-close:t-retry:1")).toBe(false);
  expect(only("mini", "t-retry", "left-close:t-retry:1")).toBe(false);
  expect(only("studio", "t-retry", "close:t-retry")).toBe(false);
  expect(only("mini", "t-other", "close:t-other")).toBe(false);
});
