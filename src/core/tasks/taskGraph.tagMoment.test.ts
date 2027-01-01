import { describe, expect, it } from "vitest";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import { seedProject } from "../workspace/seedProject";
import { TaskGraph } from "./taskGraph";
import { queryTasks } from "./taskQuery";
import { TaskService } from "./taskService";

function setup() {
  const db = openInMemoryDatabase();
  seedProject(db, {
    id: "r1",
    name: "nimbus-api",
    path: "/fleet/nimbus-api",
    delivery: "direct-pr",
    addedAt: 1,
  });
  const tasks = new TaskService({
    db,
    repos: { get: (id) => (id === "r1" ? { delivery: "direct-pr" as const } : undefined) },
    now: () => 1_000,
    strict: true,
  });
  const work = (id: string, extra: Partial<Parameters<TaskService["create"]>[0]> = {}) =>
    tasks.create({ id, title: id.toUpperCase(), prompt: "p", repoId: null, ...extra });
  // The tag watcher's look found a tag holding exactly these merges for the task (`TagWaits.look`).
  const tagHolds = (task: string, merged: readonly { id: string }[]) =>
    tasks.graph.holdTagged(
      new Map([[task, { inputs: TaskGraph.tagInputs(undefined, merged), tag: "v1.4.0" }]]),
    );
  return { tasks, work, tagHolds };
}

// The captain's merge click, spent by the merge it allowed.
const approveConsumed = (tasks: TaskService, id: string) =>
  seedDelivery(tasks, id, {
    mergeAuthorization: {
      version: 1,
      id: `approval-${id}`,
      generation: 1,
      issuer: "captain",
      at: 1,
      card: { id: "merge-card", offerId: "offer-1", actionId: "merge" },
      target: {
        repoId: "r1",
        host: "github.com",
        owner: "example",
        name: "nimbus-api",
        branch: "inf/first-part-a1b2",
        delivery: "direct-pr",
        method: "squash",
      },
      approvedHead: "0f3c9a1e4b7d2c6a8e5f1b3d9c7a2e4f6b8d0c1a",
      proceedWithOpen: false,
      status: "consumed",
      lineage: [],
    },
  });

describe("a side-effect task whose moment is a tag", () => {
  // INF-7198 part 1, the captain's "Approve and build", moved to tags by INF-7716's plan:
  // a tag-moment side-effect task starts only once a tag holds each merged wait, never at
  // the merge, and says on its queue line which work it waits for a tag to hold.
  it("starts a tag-moment side-effect task only once a tag holds each merged wait", () => {
    const { tasks, work, tagHolds } = setup();
    const inProject = { repoId: "r1", startPolicy: "on-request" } as const;
    const fix = work("fix", inProject);
    const answer = work("answer", {
      ...inProject,
      shape: { kind: "research", deliverable: "answer" },
    });
    const waits = { repoId: "r1", blockedBy: ["fix", "answer"] };
    work("reply", {
      ...waits,
      shape: { kind: "implement", side_effect: true, side_effect_moment: "tag" },
    });
    work("at-merge", {
      ...waits,
      shape: { kind: "implement", side_effect: true, side_effect_moment: "merge" },
    });
    work("unset", { ...waits, shape: { kind: "implement", side_effect: true } });
    tasks.close(fix.id, { status: "done", reason: "merged", actor: "host" });
    tasks.close(answer.id, { status: "done", reason: "answered", actor: "captain" });

    const ready = () =>
      tasks.graph
        .listReady()
        .map((r) => r.id)
        .sort();
    expect(ready()).toEqual(["at-merge", "unset"]);
    expect(tasks.graph.waitingOn("reply").map((r) => r.id)).toEqual(["fix"]);
    expect(tasks.graph.flagsOf(tasks.get("reply")!)).toMatchObject({
      blocked: true,
      ready: false,
      deadBlocker: false,
    });
    const reply = tasks.get("reply")!;
    expect(queryTasks(tasks, { key: reply.key }).rows[0]?.waiting).toMatch(
      new RegExp(`^Waiting for a tag holding ${fix.key}\\u2003since `),
    );

    tagHolds("reply", [fix]);
    expect(ready()).toEqual(["at-merge", "reply", "unset"]);
    expect(tasks.graph.waitingOn("reply")).toEqual([]);
  });

  // INF-7216 review: a wait merged by the captain's approval is merged work whatever its
  // close, so a tag holding it clears the wait and no merged wait holds the task for good.
  it("clears a wait merged by the captain's approval, whatever its close, once a tag holds it", () => {
    const { tasks, work, tagHolds } = setup();
    const fix = work("fix", { repoId: "r1", startPolicy: "on-request" });
    work("reply", {
      repoId: "r1",
      blockedBy: ["fix"],
      shape: { kind: "implement", side_effect: true, side_effect_moment: "tag" },
    });
    approveConsumed(tasks, fix.id);
    tasks.close(fix.id, { status: "done", reason: "finished", actor: "firstmate" });
    expect(tasks.graph.waitingOn("reply").map((r) => r.id)).toEqual(["fix"]);

    tagHolds("reply", [fix]);
    expect(tasks.graph.waitingOn("reply")).toEqual([]);
    expect(tasks.graph.listReady().map((r) => r.id)).toContain("reply");
  });

  // INF-7238 review, from the approved plan's INF-6932 row: a parent the host closes finished
  // when its last part merges holds its tag-moment waiter until a tag holds that part.
  it("holds a tag-moment task on a finished parent's merged part, naming the part", () => {
    const { tasks, work, tagHolds } = setup();
    const parent = work("parent", { repoId: "r1", startPolicy: "on-request" });
    const part = work("part", { repoId: "r1", startPolicy: "on-request", parentId: parent.id });
    work("reply", {
      repoId: "r1",
      blockedBy: ["parent"],
      shape: { kind: "implement", side_effect: true, side_effect_moment: "tag" },
    });
    tasks.close(part.id, { status: "done", reason: "merged", actor: "host" });
    tasks.close(parent.id, { status: "done", reason: "finished", actor: "host" });

    expect(tasks.graph.listReady().map((r) => r.id)).not.toContain("reply");
    expect(tasks.graph.waitingOn("reply").map((r) => r.id)).toEqual(["part"]);
    const reply = tasks.get("reply")!;
    expect(queryTasks(tasks, { key: reply.key }).rows[0]?.waiting).toMatch(
      new RegExp(`^Waiting for a tag holding ${part.key}\\u2003since `),
    );

    tagHolds("reply", [part]);
    expect(tasks.graph.waitingOn("reply")).toEqual([]);
    expect(tasks.graph.listReady().map((r) => r.id)).toContain("reply");
  });

  // INF-7756's live intake run: once a tag held a waiting task's merged work, its read named no
  // wait, so neither the intake wake nor the thank-you sender could find the work it thanks for.
  it("names every wait of a side-effect task in its read after a tag held them", () => {
    const { tasks, work, tagHolds } = setup();
    const fix = work("fix", { repoId: "r1", startPolicy: "on-request" });
    const plan = work("plan", { repoId: "r1", startPolicy: "on-request" });
    work("reply", {
      repoId: "r1",
      blockedBy: ["fix", "plan"],
      shape: { kind: "implement", side_effect: true, side_effect_moment: "tag" },
    });
    work("plain", { repoId: "r1", blockedBy: ["fix"] });
    tasks.close(fix.id, { status: "done", reason: "merged", actor: "host" });
    tasks.close(plan.id, { status: "done", reason: "answered", actor: "firstmate" });
    tagHolds("reply", [fix]);

    const read = (id: string) => queryTasks(tasks, { key: tasks.get(id)!.key }).rows[0]!;
    expect(read("reply").blocked_by).toBeUndefined();
    expect(read("reply").waits).toEqual([fix.key, plan.key]);
    expect(read("plain").waits).toBeUndefined();
  });
});
