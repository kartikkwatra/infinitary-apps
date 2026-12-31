import type { RepoDelivery } from "@shared/repos";
import { describe, expect, it } from "vitest";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

// A task whose delivery moved to local-only after it opened its pull request:
// the local merge card names that pull request and says the merge closes it.
describe("a local merge card's pull request kept from before the move", () => {
  const now = Date.parse("2026-12-28T18:00:00Z");
  const change = (delivery: RepoDelivery, prNumber?: number) => {
    const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => now });
    seedTask(tasks, { id: "t1", title: "Keep the meter's reading", status: "completed" });
    seedDelivery(tasks, "t1", {
      mode: delivery,
      ...(prNumber !== undefined
        ? { prNumber, prUrl: `https://github.com/x/y/pull/${prNumber}` }
        : {}),
    });
    const facts = new SettleFacts(
      { tasks, repos: { get: () => undefined } } as unknown as CrewSupervisorOptions,
      { now: () => now, taskDelivery: () => delivery, reviewOpen: () => false },
    );
    return (facts.strip("t1") ?? "")
      .split(/(?=<span class="inf-foot-(?:state|rest)|<span data-fact=|<\/p>)/)
      .find((part) => part.includes('data-fact="change"'))
      ?.replace(/<[^>]*>/g, "")
      .trim();
  };

  it("says the local merge closes the pull request", () => {
    expect(change("local-only", 42)).toBe("#42\u2003the merge closes it");
  });

  it("says nothing more for a pull request the merge puts in, or a local task with none", () => {
    expect(change("direct-pr", 42)).toBe("#42");
    expect(change("local-only")).toBeUndefined();
  });
});
