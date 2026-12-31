/**
 * Bounded check of outside report #3364's rule for the write check: a task
 * its record sorts as an answer asks before every write to its own project,
 * as every task that only answers does (FI3-1571 piece 4), though its record
 * says it delivers a change. A run start on that project still goes at once
 * (INF-729, way D). An operation, and work of a kind that ships a change,
 * still sends without asking.
 *
 * Every kind a record can hold times each deliverable that is no answer, and
 * none, is seeded as saved and served by the real gateway and integrations
 * service over the GitHub stand-in, in every crew's mode, through both tools,
 * with no saved yes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "../../../tests/helpers/githubGatewayHarness";
import { oneCard } from "../../../tests/helpers/oneCardGateway";
import { seedTask } from "../tasks/seedTask";

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const KINDS = {
  asks: ["plan", "research", "retrieval", "reproduce"],
  sends: ["implement", "fix", "chore", "unclear"],
} as const;
const DELIVERABLES = ["change", undefined, "operation"] as const;
const MODES = [
  { mode: "full" },
  { mode: "ask" },
  { mode: "auto", verdict: "allow" },
  { mode: "auto", verdict: "block-data" },
] as const;
const REASON = "Tell the author what the review found.";
const START = "/repos/octo/meter/actions/workflows/verify.yml/dispatches";

describe("a task sorted as an answer asks before it writes to its project", () => {
  it.each(DELIVERABLES)("whose record delivers %s", async (deliverable) => {
    const world = await oneCard();
    const { integrations, presented, seen, writeAs, tasks } = world;
    const sentTo = (path: string) => seen.filter((one) => one.path === path).length;
    let issue = 100;
    let cases = 0;
    for (const [sort, kinds] of Object.entries(KINDS))
      for (const kind of kinds) {
        const id = `task-${kind}`;
        const shape = {
          kind,
          kind_source: "classifier:fm-mock/mock-1",
          ...(deliverable ? { deliverable } : {}),
        };
        seedTask(tasks, {
          id,
          title: "Review the meter change",
          status: "idle",
          repoId: "repo-1",
          worktreeDir: world.dir,
          branch: `fm/${id}`,
          shape,
        });
        const asks = sort === "asks" && deliverable !== "operation";
        for (const crew of MODES) {
          world.setMode(crew.mode);
          if ("verdict" in crew) world.setVerdict(crew.verdict);
          const label = JSON.stringify({ kind, deliverable, crew });
          const comment = () => ({
            method: "POST" as const,
            path: `/repos/octo/meter/issues/${++issue}/comments`,
            body: '{"body":"Two findings."}',
          });
          const cards = presented.length;
          const own = comment();
          await writeAs(id).run({ ...own, reason: REASON });
          expect([sentTo(own.path), presented.length - cards], label).toEqual(
            asks ? [0, 1] : [1, 0],
          );
          // The integrations call never sends here: it asks, or names the task's own tool.
          const called = comment();
          await integrations.forTask(id).call("GitHub", "write", called, undefined, REASON);
          expect([sentTo(called.path), presented.length - cards], label).toEqual([0, asks ? 2 : 0]);
          const starts = sentTo(START);
          await writeAs(id).run({
            method: "POST",
            path: START,
            body: '{"ref":"main","return_run_details":true}',
          });
          expect(sentTo(START) - starts, label).toBe(1);
          cases++;
        }
        // The check reads the kind; it never changes what the task delivers.
        expect(tasks.get(id)?.shape, kind).toMatchObject(shape);
      }
    expect(cases).toBe(8 * 4);
  });
});
