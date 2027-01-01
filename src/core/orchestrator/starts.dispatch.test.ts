/**
 * What a queued task's start decides before its crewmate begins, and what it
 * says after (docs/task-graph.md; docs/helper.md, "Automatic starts"): whom it
 * asks, which wait it keeps, and which row it leaves alone. Each case drives a
 * real CrewSupervisor through the crew harness (tests/helpers/crewHarness.ts)
 * and reads the record, the feed and what the stand-ins were asked.
 */
import {
  AUTOMATIC_COMPUTER,
  type PlacementWait,
  placementPremiumModelWait,
} from "@shared/placement";
import { DEFAULT_ROUTING_POLICY, type WorkShape } from "@shared/routingPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  catalogLessRouter,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  type SetupExtras,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import type { AutomaticPlacement } from "../placed/automaticPlacement";
import type { CrewMachines } from "../placed/crewMachines";
import type { KindInput, KindVerdict } from "../routing/kindClassifier";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

type Choose = AutomaticPlacement["choose"];

const MACHINE = "875ece86-3e09-4c54-a108-15fafad9b31b";
const NAME = "the Mac mini";
const ROOM: PlacementWait = {
  kind: "room",
  words: "Waiting for room on This Mac: it has 0.2 of the 0.5 processors this task needs.",
};
const HERE = {
  computerId: null,
  routed: { choice: { provider: "fm-mock", id: "mock-1" }, bucket: "high", rule: "R8" },
} as const satisfies Awaited<ReturnType<Choose>>;

/**
 * A queued task of a project whose tasks run on Automatic, and what Automatic
 * was asked. `builds` seeds the work the task's shape names.
 */
async function automaticTask(
  choose: (...asked: Parameters<Choose>) => Awaited<ReturnType<Choose>>,
  options: {
    shape?: WorkShape;
    builds?: (tasks: ReturnType<typeof setup>["tasks"]) => WorkShape;
    difficulty?: TaskRecord["difficulty"];
    extras?: SetupExtras;
  } = {},
) {
  const asked = vi.fn(async (...of: Parameters<Choose>) => choose(...of));
  const h = setup(fakeCrewmate(), { ...options.extras, automatic: { choose: asked } });
  const { repo } = await h.repos.setup({ kind: "init", name: "ledger" });
  h.repos.configure(repo.id, { origin: "https://github.com/o/ledger.git" });
  h.repos.setRunsOn(repo.id, AUTOMATIC_COMPUTER);
  const task = seedTask(h.tasks, {
    id: "footer",
    title: "Fix the ledger footer",
    repoId: repo.id,
    prompt: "fix the ledger footer",
    status: "queued",
    startPolicy: "when-ready",
    difficulty: options.difficulty ?? null,
    shape: options.builds?.(h.tasks) ?? options.shape,
  });
  return { ...h, asked, taskId: task.id };
}

describe("a queued task's kind", () => {
  // S3 (docs/kind-classifier.md): the classifier runs once per row, on what was asked for.
  it("is asked once, from the row's own words, and kept with its detail while the task waits", async () => {
    const asked: KindInput[] = [];
    const h = await automaticTask(() => ({ wait: ROOM }), {
      extras: {
        classifier: {
          classify: async (input) => {
            asked.push(input);
            return { kind: "fix", source: "classifier:test", version: "kc4", detail: "sure" };
          },
        },
      },
    });
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(asked.map((input) => input.userWords)).toEqual(["fix the ledger footer"]);
    expect(h.tasks.get(h.taskId)?.shape).toMatchObject({
      kind: "fix",
      kind_source: "classifier:test",
      kind_detail: "sure",
    });
  });

  it("is not written on a task closed while it was asked, which is compared and started nowhere", async () => {
    const verdict = deferred<KindVerdict>();
    const h = await automaticTask(() => HERE, {
      extras: { classifier: { classify: () => verdict.promise } },
    });
    const starting = h.supervisor.starts.dispatchQueuedTask(h.taskId);
    h.tasks.close(h.taskId, { status: "dropped", reason: "cancelled", actor: "captain" });
    const closed = h.tasks.get(h.taskId);
    verdict.resolve({ kind: "fix", source: "classifier:test", version: "kc4" });
    await starting;
    expect(h.asked).not.toHaveBeenCalled();
    expect(h.tasks.get(h.taskId)).toEqual(closed);
  });
});

describe("an Automatic task no computer takes", () => {
  it("is held on the allowance of the level it asked for", async () => {
    const h = await automaticTask(
      () => ({
        wait: { kind: "other", words: "Waiting for a premium model." },
        held: { bucket: "premium", rule: "R1a" },
      }),
      { shape: { kind: "fix", kind_source: "firstmate:declared", premium_ask: true } },
    );
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(h.tasks.get(h.taskId)).toMatchObject({
      status: "open",
      gate: { kind: "quota-reset", ref: "bucket:premium" },
    });
  });

  it("keeps the wait it was told while a later look compares nothing", async () => {
    const answers = [{ wait: ROOM }, undefined];
    const h = await automaticTask(() => answers.shift());
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(h.asked).toHaveBeenCalledTimes(2);
    expect(h.tasks.get(h.taskId)?.shape?.placement_wait).toMatchObject(ROOM);
  });
});

describe("what Automatic is asked", () => {
  it("says the start is the captain's and takes a lower model, on that start and the sweeps after it", async () => {
    const h = await automaticTask(() => ({ wait: ROOM }));
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    await h.supervisor.starts.startQueuedNow(h.taskId, { audience: "captain", from: "task-card" });
    await tick();
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    const asked = h.asked.mock.calls.map(([, , , , how]) => how);
    expect(asked.map((how) => how?.captainStart)).toEqual([false, true, true]);
    expect(asked.map((how) => how?.ignoreAsk)).toEqual([false, true, true]);
  });

  // INF-7694: a part's model placed at premium since waits for its program's premium ask.
  it("is nothing for a part whose model now needs its program's premium ask", async () => {
    const premium = { provider: "openrouter", id: "meter-9" };
    const h = await automaticTask(() => HERE, {
      shape: {
        kind: "fix",
        kind_source: "firstmate:declared",
        override_model_id: premium.id,
        program_part: { call: 0, hash: "a1", label: "Read the meter", model: premium.id },
      },
      extras: {
        realRouter: (db) => catalogLessRouter(db, [premium], { slotsFor: () => ["premium"] }),
      },
    });
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(h.asked).not.toHaveBeenCalled();
    expect(h.tasks.get(h.taskId)?.shape?.placement_wait).toMatchObject(
      placementPremiumModelWait(premium.id),
    );
  });
});

describe("a queued task's saved facts", () => {
  it("lose the wait it was told once a computer takes it", async () => {
    const answers = [{ wait: ROOM }, HERE];
    const h = await automaticTask(() => answers.shift());
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    await tick();
    expect(h.tasks.get(h.taskId)?.status).toBe("active");
    expect(h.tasks.get(h.taskId)?.shape?.placement_wait).toBeUndefined();
  });

  // R4/R6: a basis that finished after the row was filed grounds it, and no other rewrites its level.
  const { grounded, ungrounded } = DEFAULT_ROUTING_POLICY.groundedTier.fix;
  it.each([
    ["take the level a basis that finished since gives it", true, ungrounded, grounded],
    ["keep the level it was filed with while its basis is unfinished", false, "low", "low"],
  ] as const)("%s", async (_what, finished, filed, level) => {
    const h = await automaticTask(() => ({ wait: ROOM }), {
      difficulty: filed,
      builds: (tasks) => {
        const basis = seedTask(tasks, {
          id: "cause",
          title: "Find why the footer drifts",
          status: "completed",
          ...(finished ? { outcome: "The footer reads the wrong total." } : {}),
        });
        return { kind: "fix", kind_source: "classifier:test", basis: basis.key };
      },
    });
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(h.tasks.get(h.taskId)?.difficulty).toBe(level);
  });
});

describe("a start that is not to begin", () => {
  it.each<[string, (h: Awaited<ReturnType<typeof automaticTask>>) => void]>([
    ["has quit", (h) => h.supervisor.disposeAll()],
    [
      "closed the task",
      (h) => h.tasks.close(h.taskId, { status: "dropped", reason: "cancelled", actor: "captain" }),
    ],
    [
      "keeps the captain's Start for the first mate's directions",
      (h) => vi.spyOn(h.supervisor.hostOps.pendingStarts, "has").mockReturnValue(true),
    ],
  ])("asks no model and no computer once the app %s", async (_what, before) => {
    const classify = vi.fn(async () => ({ kind: "fix", source: "classifier:test" }) as KindVerdict);
    const h = await automaticTask(() => HERE, { extras: { classifier: { classify } } });
    before(h);
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(classify).not.toHaveBeenCalled();
    expect(h.asked).not.toHaveBeenCalled();
  });
});

describe("a swept start of a task that names its model", () => {
  const part = { call: 0, hash: "a1", label: "Read the gauge" };
  // FI3-444 and INF-5123: only a model other than the one named, or none recorded, is news.
  // INF-799: a program started its part, and the program is what waits on it.
  it.each<[string, { provider: string; id: string } | undefined, Partial<WorkShape>, number]>([
    ["wakes the first mate when no model is recorded to confirm it", undefined, {}, 1],
    ["wakes no one on that model", { provider: "fm-mock", id: "meter-9" }, {}, 0],
    ["wakes no one for a program's part", undefined, { program_part: part }, 0],
  ])("%s", async (_what, model, shape, wakes) => {
    const h = setup(fakeCrewmate({ model }));
    const task = seedTask(h.tasks, {
      id: "gauge",
      title: "Read the gauge",
      prompt: "read it",
      status: "queued",
      startPolicy: "when-ready",
      shape: { kind: "fix", override_model_id: "meter-9", ...shape },
    });
    await h.supervisor.starts.dispatchQueuedTask(task.id);
    await tick();
    expect(h.tasks.get(task.id)?.status).toBe("active");
    expect(h.ops.filter((op) => op.includes("meter-9"))).toHaveLength(wakes);
  });
});

/**
 * A task named for a computer that runs work, which answers what `there`
 * says (docs/helper.md, "Its own sign-ins"). It was told a wait for room
 * while it ran on Automatic.
 */
async function placedTask(
  there: Partial<Record<"signInsOf" | "served" | "signInWait", () => unknown>>,
  extras: SetupExtras = {},
) {
  const h = setup(fakeCrewmate(), {
    ...extras,
    machines: {
      computers: () => [MACHINE],
      nameOf: () => NAME,
      placeOf: () => ({ who: NAME, where: `on ${NAME}`, label: "The Mac mini" }),
      ready: () => true,
      signInsOf: async () => null,
      served: async () => [],
      signInWait: () => undefined,
      accountOf: () => undefined,
      cutOffOf: () => undefined,
      ...there,
    } as unknown as CrewMachines,
  });
  const { repo } = await h.repos.setup({ kind: "init", name: "ledger" });
  h.repos.configure(repo.id, { origin: "https://github.com/o/ledger.git" });
  const task = seedTask(h.tasks, {
    id: "footer",
    title: "Fix the ledger footer",
    repoId: repo.id,
    prompt: "fix the ledger footer",
    status: "queued",
    startPolicy: "when-ready",
    shape: { kind: "fix", placement_wait: ROOM },
  });
  h.tasks.updateFields(task.id, { runsOn: { ask: MACHINE, words: NAME } }, "firstmate");
  return { ...h, taskId: task.id };
}

describe("a task for a computer that runs work", () => {
  const HELD = { account: "codex", provider: "openai-codex", class: "auth" };

  it("waits for a lost sign-in there before anything is asked, and drops the wait it was told before", async () => {
    const served = vi.fn(async () => []);
    const h = await placedTask(
      { signInWait: () => HELD, served },
      { routedModel: { provider: "fm-mock", id: "mock-1" } },
    );
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(served).not.toHaveBeenCalled();
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "open", deviceId: MACHINE });
    expect(h.tasks.get(h.taskId)?.shape?.placement_wait).toBeUndefined();
  });

  it("waits for a sign-in found lost only once routing asked that computer", async () => {
    let asked = false;
    const served = async () => {
      asked = true;
      return [];
    };
    const h = await placedTask(
      { signInWait: () => (asked ? HELD : undefined), served },
      { routeResult: { bucket: "high", rule: "R8" } },
    );
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(asked).toBe(true);
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "open", startNotice: null });
  });

  // INF-24110, a spent OpenRouter limit is named as spent and held until its reset:
  // the approved plan's line reads "Work goes on at 4:00 PM."
  it.each([
    {
      limit: "that resets today",
      resetsAt: new Date(2027, 0, 14, 16).getTime(),
      waits:
        "its spending limit at OpenRouter is used up until 16:00. It starts by itself then, or once you raise the limit.",
    },
    {
      limit: "that resets another day",
      resetsAt: new Date(2027, 1, 1, 16, 30).getTime(),
      waits:
        "its spending limit at OpenRouter is used up until Feb 1, 16:30. It starts by itself then, or once you raise the limit.",
    },
    {
      limit: "that never resets",
      waits:
        "its spending limit at OpenRouter is used up. It starts by itself once you raise the limit.",
    },
  ])("says when work goes on behind a spending limit there $limit", async ({ resetsAt, waits }) => {
    const spent = {
      account: "openrouter",
      provider: "OpenRouter",
      class: "no_headroom",
      spendingLimit: true,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    };
    const h = await placedTask(
      { signInWait: () => spent },
      { now: () => new Date(2027, 0, 14, 9).getTime() },
    );
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(
      h.events.flatMap((event) => (event.type === "firstmate_note" ? [event.text] : [])),
    ).toEqual([`"Fix the ledger footer" waits for ${NAME}: ${waits}`]);
    expect(await h.supervisor.starts.startQueuedNow(h.taskId, { audience: "captain" })).toBe(
      `LEDG-1 "Fix the ledger footer" waits for ${NAME}: ${waits} It never runs on this computer instead.`,
    );
  });

  it("counts as queued once that computer says it has no sign-in", async () => {
    const h = await placedTask(
      { signInsOf: async () => ({ providers: [], accounts: [], quota: null }) },
      { routedModel: { provider: "fm-mock", id: "mock-1" } },
    );
    await h.supervisor.starts.dispatchQueuedTask(h.taskId);
    expect(h.events.filter((event) => event.type === "crew_counts").at(-1)).toMatchObject({
      queued: 1,
    });
  });
});

it("a wait that can never end says when the task that waits acts outside", async () => {
  const h = setup(fakeCrewmate());
  const blocker = seedTask(h.tasks, { id: "fix", title: "Fix the reading", status: "queued" });
  seedTask(h.tasks, {
    id: "close-item",
    title: "Close the work item",
    status: "queued",
    blockedBy: [blocker.id],
    shape: { kind: "unclear", side_effect: true },
  });
  h.tasks.close(blocker.id, { status: "dropped", reason: "cancelled", actor: "captain" });
  await h.supervisor.watch.sweepGates(Date.now());
  expect(h.ops).toContainEqual(expect.stringContaining("is a side-effect task"));
});
