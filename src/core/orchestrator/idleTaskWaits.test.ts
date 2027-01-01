/**
 * What a started task waits on (`TaskWaits`; docs/report-sort.md, "A wait on
 * work nobody has started is the first mate's turn" and "A wait on work
 * underway moves on its own"), read off a real task record.
 */

import type { WorkShape } from "@shared/routingPolicy";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { IdleLadder, type IdleLadderHost } from "./idleLadder";

function record() {
  const clock = { now: Date.UTC(2026, 11, 8, 18, 0) };
  const tasks = new TaskService({ db: freshDatabase(), strict: true, now: () => clock.now });
  const putOffs: string[] = [];
  const found = (id: string) => tasks.get(id) as TaskRecord;
  const { taskWaits } = new IdleLadder({
    tasks,
    putOffAwaits: () => putOffs.map(found),
  } as unknown as IdleLadderHost);
  const task = (
    id: string,
    status: "queued" | "running" | "idle",
    extra: { startPolicy?: "on-request"; shape?: WorkShape } = {},
  ) => seedTask(tasks, { id, title: `The ${id}`, status, createdAt: clock.now, ...extra });
  const waits = (waiter: string, on: string) => tasks.graph.link(on, waiter, "blocks", "firstmate");
  const later = () => {
    clock.now += 60_000;
  };
  return { clock, tasks, taskWaits, putOffs, found, task, waits, later };
}

type Fixture = ReturnType<typeof record>;

describe("what a started task waits on", () => {
  // INF-1428, the wait chain: "a chain that ends in work underway is a wait on
  // work underway", and "an open task a dropped blocker holds is named itself,
  // since nothing will free it". A review never counts: its own verdict moves
  // its builder. INF-3846's put-offs count only what is still live.
  it.each<{ name: string; seed: (f: Fixture) => void; unstarted: string[]; underway: string[] }>([
    {
      name: "a part that waits on work underway",
      seed: (f) => {
        f.task("part", "queued");
        f.task("owner", "running");
        f.waits("part", "owner");
        f.waits("builder", "part");
      },
      unstarted: [],
      underway: ["part"],
    },
    {
      name: "a part a dropped blocker holds beside work underway",
      seed: (f) => {
        f.task("part", "queued");
        f.task("owner", "running");
        f.task("draft", "queued", { startPolicy: "on-request" });
        f.waits("part", "owner");
        f.waits("part", "draft");
        f.waits("builder", "part");
        f.tasks.close("draft", { status: "dropped", reason: "superseded", actor: "firstmate" });
      },
      unstarted: ["part"],
      underway: [],
    },
    {
      name: "a review linked into it",
      seed: (f) => {
        f.task("review", "running", { shape: { kind: "review", kind_source: "host:review" } });
        f.waits("builder", "review");
      },
      unstarted: [],
      underway: [],
    },
    {
      name: "a put-off until work nobody has started",
      seed: (f) => {
        f.task("release", "queued", { startPolicy: "on-request" });
        f.putOffs.push("release");
      },
      unstarted: ["release"],
      underway: [],
    },
    {
      name: "a put-off until work that has closed since",
      seed: (f) => {
        f.task("release", "queued", { startPolicy: "on-request" });
        f.putOffs.push("release");
        f.tasks.close("release", { status: "dropped", reason: "superseded", actor: "firstmate" });
      },
      unstarted: [],
      underway: [],
    },
  ])("reads $name", ({ seed, unstarted, underway }) => {
    const f = record();
    f.task("builder", "idle");
    seed(f);
    const builder = f.found("builder");
    const ids = (tasks: TaskRecord[]) => tasks.map((task) => task.id);
    expect({
      unstarted: ids(f.taskWaits.unstartedWaits(builder)),
      underway: ids(f.taskWaits.underwayWaits(builder)),
    }).toEqual({ unstarted, underway });
  });

  // FI3-250: a close resumes its waiter "only for work that closed after the
  // wait began and after the task started - and while the task has not gone
  // idle since the close". A review is no wait, and a failure's diagnosis says
  // more of the same work than a link does.
  it.each<{ name: string; seed: (f: Fixture) => void; ended: string[] }>([
    {
      name: "a close while the task stood idle on the wait",
      seed: (f) => {
        f.task("owner", "running");
        f.task("builder", "idle");
        f.tasks.turns.markIdle("builder");
        f.waits("builder", "owner");
        f.later();
        f.tasks.close("owner", { status: "done", reason: "merged", actor: "host" });
      },
      ended: ["blocks owner"],
    },
    {
      name: "a close both a failing check's diagnosis and a link wait on",
      seed: (f) => {
        f.task("owner", "running");
        f.task("builder", "idle");
        f.waits("builder", "owner");
        seedDelivery(f.tasks, "builder", {
          headSha: "c0ffee",
          ci: "red",
          ciRepair: {
            failures: [{ headSha: "c0ffee", checks: ["unit"] }],
            diagnoses: [
              {
                headSha: "c0ffee",
                check: "unit",
                classification: "baseline-blocked",
                dependencyTask: "owner",
                evidence: "The same case fails on untouched main.",
                at: f.clock.now,
              },
            ],
            repairs: [],
          },
        });
        f.later();
        f.tasks.close("owner", { status: "done", reason: "merged", actor: "host" });
      },
      ended: ["baseline owner"],
    },
    {
      name: "its review's own close",
      seed: (f) => {
        f.task("review", "running", { shape: { kind: "review", kind_source: "host:review" } });
        f.task("builder", "idle");
        f.waits("builder", "review");
        f.later();
        f.tasks.close("review", { status: "done", reason: "finished", actor: "host" });
      },
      ended: [],
    },
    {
      name: "a close before the task started",
      seed: (f) => {
        f.task("owner", "running");
        f.task("builder", "queued");
        f.waits("builder", "owner");
        f.later();
        f.tasks.close("owner", { status: "done", reason: "merged", actor: "host" });
        f.later();
        f.tasks.starts.dispatch("builder", {
          workspace: { repoDir: "", worktreeDir: "", branch: "" },
          accountId: null,
          assignee: "crewmate",
        });
      },
      ended: [],
    },
    {
      name: "a close the task's own turn ran past",
      seed: (f) => {
        f.task("owner", "running");
        f.task("builder", "running");
        f.waits("builder", "owner");
        f.later();
        f.tasks.close("owner", { status: "done", reason: "merged", actor: "host" });
        f.later();
        f.tasks.turns.setActivity("builder", "idle");
        f.tasks.turns.markIdle("builder");
      },
      ended: [],
    },
  ])("ends the wait on $name: $ended", ({ seed, ended }) => {
    const f = record();
    seed(f);
    const waits = f.taskWaits.endedWaits(f.found("builder"));
    expect(waits.map((wait) => `${wait.kind} ${wait.task.id}`)).toEqual(ended);
  });
});
