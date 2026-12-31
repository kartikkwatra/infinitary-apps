import { join } from "node:path";
import type { ReviewVerdict } from "@shared/actionGate";
import type { ApprovalMode } from "@shared/approvalMode";
import type { IntegrationApprovalChoice } from "@shared/integrations";
import type { IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { integrationApprovalCard } from "../orchestrator/integrationApprovalCard";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { type IntegrationActionSpec, IntegrationSettingsStore, IntegrationsService } from ".";
import { forgeScope } from "./scopes";

/**
 * Intent: the approved plan behind INF-18859 ("Why it asks: the real reason,
 * from the check that decided to ask"), for the captain's "why is it still
 * asking me??". Each case makes a crewmate's calls through the real service,
 * answers its kept asks as a card's press does, and reads the sentence on the
 * next ask's card. The place is a stand-in whose write action takes GitHub's
 * own scopes.
 */

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

const TASK = "publish";
const OTHER = "tidy";

const write = (description: string): IntegrationActionSpec => ({
  name: "write",
  label: "Write",
  effect: "changes",
  description,
  input: z.strictObject({ method: z.string(), path: z.string() }),
  scope: forgeScope("github"),
});

function fixture(mode: ApprovalMode = "full", verdict: ReviewVerdict = "allow") {
  const db = openInMemoryDatabase();
  cleanup.push(() => db.close());
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, { id: TASK, title: "Publish the readings", status: "idle" });
  seedTask(tasks, { id: OTHER, title: "Tidy the labels", status: "idle" });
  const asksOf = (task: string) =>
    (tasks.get(task)?.delivery?.writeAsks ?? []).filter(
      (ask): ask is IntegrationAsk => ask.kind === "integration",
    );
  let spec = write("Make a change through the GitHub REST API.");
  const integrations = new IntegrationsService({
    bindings: [
      {
        kind: "github",
        connections: () => [{ id: "octo", account: "sam", health: "ok", actions: [spec] }],
        check: async () => {},
        remove: () => {},
        call: async () => ({ text: "done" }),
      },
    ],
    store: new IntegrationSettingsStore(join(scratchDir("infinitary-why-asks-"), "integrations")),
    asks: {
      keep: (task, ask) => tasks.delivery.keepWriteAsk(task, ask),
      take: (task, ask) => tasks.delivery.takeWriteAsk(task, ask),
      record: (task, ask, outcome, given) =>
        tasks.delivery.recordWriteAskOutcome(task, ask, outcome, given),
      allow: (task, allowance) => tasks.delivery.allowIntegration(task, allowance),
      allowances: (task) => tasks.get(task)?.delivery?.integrationAllowances ?? [],
      past: (task) => ({ own: asksOf(task), others: [asksOf(task === TASK ? OTHER : TASK)] }),
    },
    crew: { mode: () => mode, review: async () => verdict },
  });
  const name = integrations.view().integrations[0]?.name ?? "";
  return {
    /** The sentence beside Why it asks on the card this call raised. */
    asks: async (method: string, path: string, task = TASK) => {
      const before = asksOf(task).length;
      const answer = await integrations
        .forTask(task)
        .call(name, "write", { method, path }, undefined, "Publish the readings.");
      expect(answer.refused).toBe("refused");
      const kept = asksOf(task);
      expect(kept).toHaveLength(before + 1);
      const ask = kept.find((one) => one.sentAt === undefined) as IntegrationAsk;
      const card = integrationApprovalCard(ask, { id: task, title: "Publish the readings" });
      return /data-inf-ask-asks>([^<]*)</.exec(card.body)?.[1];
    },
    press: async (choice: IntegrationApprovalChoice, task = TASK) => {
      const ask = asksOf(task).find((one) => one.sentAt === undefined);
      const { outcome } = await integrations.sendAsk(task, ask?.id ?? "", choice);
      expect(outcome).toEqual({ kind: "ran" });
    },
    changeRule: () => {
      for (const on of [true, false]) {
        const row = integrations.view().integrations[0];
        integrations.setRule(row?.id ?? "", "write", on, row?.runsRevision);
      }
    },
    changeAction: () => {
      spec = write("Make or remove anything through the GitHub REST API.");
    },
  };
}

const CHANGE = ["POST", "/repos/octo/meterlab/issues"] as const;

describe("Why an integration's card says it asks", () => {
  it("counts the project's other tasks allowed the action today on a task's first ask", async () => {
    const f = fixture();
    expect(await f.asks(...CHANGE, OTHER)).toBe("This task has not asked for this before.");
    await f.press("once", OTHER);
    expect(await f.asks(...CHANGE)).toBe(
      "This task has not asked for this before. Your yes to 1 other task today covered only that task.",
    );
  });

  it("names Only this time when that was the task's last yes", async () => {
    const f = fixture();
    await f.asks(...CHANGE);
    await f.press("once");
    expect(await f.asks(...CHANGE)).toBe("Your last yes to this task was Only this time.");
  });

  it("names another place only for one: another project, not a removal in the project the yes covers", async () => {
    const elsewhere = fixture();
    await elsewhere.asks(...CHANGE);
    await elsewhere.press("task");
    expect(await elsewhere.asks("POST", "/repos/octo/meterbox/issues")).toBe(
      "Your yes to this task covered another place.",
    );
    for (const [method, path] of [
      ["DELETE", "/repos/octo/meterlab/issues/comments/1"],
      ["PATCH", "/repos/octo/meterlab"],
    ] as const) {
      const here = fixture();
      await here.asks(...CHANGE);
      await here.press("task");
      expect(await here.asks(method, path)).toBe(
        "Your yes to this task did not cover this request.",
      );
    }
  });

  it("says how the task's yes ended: by a Settings change, or because the action changed", async () => {
    const rule = fixture();
    await rule.asks(...CHANGE);
    await rule.press("task");
    rule.changeRule();
    expect(await rule.asks(...CHANGE)).toBe(
      "Your yes to this task ended when you changed this action's rule in Settings.",
    );
    const action = fixture();
    await action.asks(...CHANGE);
    await action.press("task");
    action.changeAction();
    expect(await action.asks(...CHANGE)).toBe(
      "Your yes to this task ended when the action changed.",
    );
  });

  it("names the crew's mode when that is what asked", async () => {
    expect(await fixture("ask").asks(...CHANGE)).toBe(
      "Crew actions is Ask first, so every change or send asks you.",
    );
    expect(await fixture("auto", "block-data").asks(...CHANGE)).toBe(
      "The automatic review did not pass it, so it asks you.",
    );
  });
});
