/**
 * Work whose person set the model levels themselves, while no model in them
 * is available (the captain: "Work stops, and says why, until a placed
 * account is back"): a crew start and a review each go back in line with the
 * reason, open no session, and start once routing finds a model again. Each
 * case drives a real CrewSupervisor through the crew harness.
 */
import { LEVELS_WAIT } from "@shared/placement";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { KindVerdict } from "../routing/kindClassifier";
import type { RouteResult } from "../routing/router";

fakeCrewTimersEachTest();

const SOL = { provider: "openai-codex", id: "gpt-6.1-sol" };
const GROK = { provider: "xai", id: "grok-4.7" };
const HEAD = "4f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c";

/** What the router answers while the placed account is paused, and once it is back. */
const paused = (result: RouteResult) => {
  delete result.choice;
  result.levelsWait = true;
};
const back = (result: RouteResult, choice: typeof SOL) => {
  delete result.levelsWait;
  result.choice = choice;
};

function world(first: RouteResult, classifier?: { classify: () => Promise<KindVerdict> }) {
  const routes: { taskId: string; avoidProvider?: string }[] = [];
  const h = setup(fakeCrewmate(), {
    crewmates: [fakeCrewmate()],
    routeResult: first,
    routedModel: SOL,
    // This Mac's runtime serves something of its own, which must not stand in.
    accountlessServes: () => true,
    ...(classifier ? { classifier } : {}),
    onRouteDecide: ({ taskId, avoidProvider }) =>
      routes.push({ taskId, ...(avoidProvider ? { avoidProvider } : {}) }),
  });
  const waitOf = (id: string) => h.tasks.get(id)?.shape?.placement_wait?.words;
  const said = (id: string) =>
    h.events.flatMap((event) =>
      event.type === "firstmate_note" && event.taskId === id ? [event.text] : [],
    );
  return { ...h, routes, waitOf, said };
}

describe("work while no model in the person's own levels is available", () => {
  it("puts a crew start back in line, says why once, and starts it when a placed account is back", async () => {
    const route: RouteResult = { bucket: "high", rule: "R8", levelsWait: true };
    const { supervisor, tasks, sessionSpecs, waitOf, said } = world(route);
    const filed = supervisor.intake.plan({ title: "Trim the log", intent: intentOf("trim it") });
    for (let ask = 0; ask < 2; ask++) {
      await supervisor.starts.startQueuedNow(filed.key);
      await tick();
      expect(tasks.get(filed.id)?.status).toBe("open");
      expect(waitOf(filed.id)).toBe(LEVELS_WAIT.words);
    }
    expect(sessionSpecs).toEqual([]);
    expect(said(filed.id)).toEqual([`"Trim the log": ${LEVELS_WAIT.words}`]);

    back(route, SOL);
    await supervisor.starts.startQueuedNow(filed.key);
    await tick();
    expect(tasks.get(filed.id)?.status).toBe("active");
    expect(waitOf(filed.id)).toBeUndefined();
    expect(sessionSpecs.map((spec) => spec.model)).toEqual([SOL]);
  });

  it("asks the kind of the work again once a model can answer, since nobody was asked while it waited", async () => {
    const route: RouteResult = { bucket: "medium", rule: "R8", levelsWait: true };
    let answers = false;
    const { supervisor, tasks } = world(route, {
      classify: async () =>
        answers
          ? { kind: "chore", source: "classifier:openai-codex/gpt-6.1-sol", version: "kc1-abc" }
          : { kind: "unclear", source: "classifier-failed:no-model", version: "kc1-abc" },
    });
    const filed = supervisor.intake.plan({ title: "Trim the log", intent: intentOf("trim it") });
    await supervisor.starts.startQueuedNow(filed.key);
    await tick();
    expect(tasks.get(filed.id)?.shape?.kind).not.toBe("chore");
    answers = true;
    back(route, SOL);
    await supervisor.starts.startQueuedNow(filed.key);
    await tick();
    expect(tasks.get(filed.id)?.shape).toMatchObject({
      kind: "chore",
      kind_source: "classifier:openai-codex/gpt-6.1-sol",
    });
  });

  it("puts work asked for now back in line instead of opening the runtime's own model", async () => {
    const route: RouteResult = { bucket: "high", rule: "R8", levelsWait: true };
    const { supervisor, tasks, sessionSpecs, waitOf } = world(route);
    const asked = await supervisor.intake.commission({
      title: "Trim the log",
      intent: intentOf("trim it"),
    });
    await asked.started;
    await tick();
    expect(tasks.get(asked.taskId)?.status).toBe("open");
    expect(waitOf(asked.taskId)).toBe(LEVELS_WAIT.words);
    expect(sessionSpecs).toEqual([]);
  });

  it("holds a review the same way, and still prefers another provider than its builder's when it starts", async () => {
    const route: RouteResult = { choice: SOL, bucket: "high", rule: "R8" };
    const { supervisor, tasks, sessionSpecs, workspace, routes, waitOf } = world(route);
    const builder = await supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
    });
    await builder.started;
    await tick();
    expect(sessionSpecs).toHaveLength(1);
    vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);

    paused(route);
    await supervisor.intake.commissionReview(
      { title: "Review: Fix the meter test", intent: intentOf("review it") },
      builder.taskId,
    );
    await tick();
    const review = tasks.list().find((task) => task.title.startsWith("Review"));
    if (!review) throw new Error("the review left no task");
    expect(review.status).toBe("open");
    expect(waitOf(review.id)).toBe(LEVELS_WAIT.words);
    expect(sessionSpecs).toHaveLength(1);
    // The work it reads goes on.
    expect(tasks.get(builder.taskId)?.status).toBe("active");

    back(route, GROK);
    await supervisor.starts.startQueuedNow(review.key);
    await tick();
    expect(tasks.get(review.id)?.status).toBe("active");
    expect(sessionSpecs[1]?.model).toEqual(GROK);
    expect(routes.filter((asked) => asked.taskId === review.id).at(-1)?.avoidProvider).toBe(
      SOL.provider,
    );
  });
});
