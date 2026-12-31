/**
 * Bounded check of the captain's answer on FI3-1571 for every task that only
 * answers, "Yes, every write it makes asks you", held for the four kinds of
 * reading the app starts itself: an independent review, a plan critique, the
 * advice on review findings and a repair assessment (docs/forge.md, "A write
 * that asks"). A run start on the task's own project still goes at once
 * (INF-729, way D).
 *
 * Each kind is started through the app's own path, and the record that start
 * left is served by the real gateway and integrations service over the GitHub
 * stand-in, in every crew's mode, through both tools, with no saved yes.
 */
import { isRepairAssessment } from "@shared/checkRepair";
import { isPlanCritique, PLAN_CRITIQUE_ACTION } from "@shared/planCritique";
import { isReviewAdvice } from "@shared/reviewAdvice";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { kept, REPAIRED, repair, repairTurn } from "../../../tests/helpers/crewHarnessGit";
import { reviewedFinding } from "../../../tests/helpers/findingBench";
import { cleanup } from "../../../tests/helpers/githubGatewayHarness";
import { oneCard } from "../../../tests/helpers/oneCardGateway";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { initOverflowDir } from "../overflow";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";

// The repair's fixture chains real git, which runs at this run's own priority.
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
fakeCrewTimersEachTest();
// The card a critic or an advisor reads is kept where pasted files are.
initOverflowDir(scratchDir("host-review-writes-overflow-"));
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

type Started = { tasks: TaskService; repos: RepoRegistry; readerId: string; shipperId: string };

const idOf = (record: { id: string } | undefined) => {
  if (!record) throw new Error("the app started nothing");
  return record.id;
};

async function review(): Promise<Started> {
  const h = await reviewedFinding();
  return { tasks: h.tasks, repos: h.repos, readerId: h.reviewId, shipperId: h.builderId };
}

async function advice(): Promise<Started> {
  const h = await reviewedFinding();
  h.press();
  await h.briefed();
  const readerId = idOf(h.advices().find((task) => isReviewAdvice(task.shape)));
  return { tasks: h.tasks, repos: h.repos, readerId, shipperId: h.builderId };
}

async function critique(): Promise<Started> {
  const planner = fakeCrewmate();
  const h = setup(planner, {
    crewmates: [fakeCrewmate()],
    routedModel: { provider: "fm-mock", id: "mock-1" },
  });
  seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/meter-co/meter.git",
    delivery: "direct-pr",
  });
  const words = "plan reading the meter on its first paint";
  const commission = (constraints: { kind: "read-only" }[], shape: { kind?: "plan" }) =>
    h.supervisor.intake.commission({
      title: "Read the meter on its first paint",
      intent: { ...intentOf(words), constraints },
      repoId: "meter",
      shape,
    });
  const { taskId } = await commission([{ kind: "read-only" }], { kind: "plan" });
  await tick();
  await h.specs[0]?.onCard?.({
    id: "meter-plan",
    title: "Plan: read the meter on its first paint",
    body: "<p>The plan reads the meter once on the first paint.</p>",
    actions: [
      { id: "build", label: "Build it", default: true },
      { id: "later", label: "Save and defer" },
    ],
  } as never);
  await endTurn(planner, taskId, "The plan is up.");
  await tick();
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  h.supervisor.cardActions.act(card?.id ?? "", PLAN_CRITIQUE_ACTION, "chrome");
  const started = () => h.tasks.graph.children(taskId).find((child) => isPlanCritique(child.shape));
  await vi.waitFor(() => expect(started()).toBeDefined());
  const { taskId: shipperId } = await commission([], {});
  return { tasks: h.tasks, repos: h.repos, readerId: idOf(started()), shipperId };
}

async function assessment(): Promise<Started> {
  const h = await kept();
  await repairTurn(h, async () => {
    h.forge.headSha = REPAIRED;
    await h.declare(repair("unknown"));
  });
  const started = () =>
    h.tasks.graph.children(h.taskId).find((child) => isRepairAssessment(child.shape));
  await vi.waitFor(() => expect(started()).toBeDefined());
  return { tasks: h.tasks, repos: h.repos, readerId: idOf(started()), shipperId: h.taskId };
}

const STARTS = { review, critique, advice, assessment };
const MODES = [
  { mode: "full" },
  { mode: "ask" },
  { mode: "auto", verdict: "allow" },
  { mode: "auto", verdict: "block-data" },
] as const;
const REASON = "Tell the reporter the meter fix is in.";

describe("a reading the app starts asks before it writes to its project", () => {
  it.each(Object.keys(STARTS) as (keyof typeof STARTS)[])(
    "asks for the %s's write in every mode through both tools, and still starts its checks at once",
    async (kind) => {
      const { tasks, repos, readerId, shipperId } = await STARTS[kind]();
      // The stand-in host answers over a real socket.
      vi.useRealTimers();
      const world = await oneCard(true, undefined, { tasks, repos });
      const { integrations, presented, seen, writeAs } = world;
      let issue = 0;
      const comment = () => {
        issue += 1;
        const path = `/repos/octo/meter/issues/${100 + issue}/comments`;
        return { method: "POST" as const, path, body: '{"body":"Fixed."}' };
      };
      const sentTo = (path: string) => seen.filter((one) => one.path === path).length;
      for (const crew of MODES) {
        world.setMode(crew.mode);
        if ("verdict" in crew) world.setVerdict(crew.verdict);
        for (const tool of ["github_write", "integrations"] as const) {
          const label = JSON.stringify({ kind, crew, tool });
          const write = comment();
          const cards = presented.length;
          if (tool === "github_write") await writeAs(readerId).run({ ...write, reason: REASON });
          else
            await integrations.forTask(readerId).call("GitHub", "write", write, undefined, REASON);
          expect(sentTo(write.path), label).toBe(0);
          expect(presented.length - cards, label).toBe(1);
        }
        const label = JSON.stringify({ kind, crew });
        const start = "/repos/octo/meter/actions/workflows/verify.yml/dispatches";
        const before = sentTo(start);
        await writeAs(readerId).run({
          method: "POST",
          path: start,
          body: '{"ref":"main","return_run_details":true}',
        });
        expect(sentTo(start) - before, label).toBe(1);
        // The work it reads ships a change, so its own write still goes at once.
        const own = comment();
        await writeAs(shipperId).run(own);
        expect(sentTo(own.path), label).toBe(1);
      }
    },
  );
});
