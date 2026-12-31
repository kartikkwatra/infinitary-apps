import { dirname } from "node:path";
import type { BatchChange } from "@shared/batches";
import { expect, it, vi } from "vitest";
import { GitBatchHost } from "../../../tests/helpers/batchHost";
import { AT, change, host, PARSER, run } from "../../../tests/helpers/combineHost";
import {
  approvalOf,
  home,
  look,
  REPO,
  fixSteered as steeredOf,
  fixTold as toldOf,
} from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";

// Integration budget: one case chains real git against a bare host.
vi.setConfig({ testTimeout: 20_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Intent: the approved plan for a held batch that waited in silence after its fix was approved
// ("report a failed combine to the first mate and repair owner promptly, with its phase and a
// safe reason"), on real git whose address to the project is gone.

const MINUTE = 60_000;

it("tells the first mate and the repair once, as it fails, why git could not combine an approved fix", async () => {
  const code = host();
  const origin = "https://github.com/acme/";
  run(code.home, "config", `url.${dirname(code.bare)}/.insteadOf`, origin);
  const at = home({}, { path: code.home, startsAt: AT, forge: new GitBatchHost(code) });
  const approve = (work: BatchChange) => {
    if (!at.tasks.get(work.taskId))
      insertTask(at.tasks, { id: work.taskId, repoId: REPO, branch: work.branch });
    const approval = approvalOf({ id: work.taskId, title: work.title, head: work.head });
    seedDelivery(at.tasks, work.taskId, {
      mergeAuthorization: { ...approval, target: { ...approval.target, branch: work.branch } },
    });
    return at.enqueue(work);
  };
  await approve(change(code, PARSER));
  const total = { "src/report.ts": "export const rows = ['date', 'total', 'sum'];\n" };
  await approve(
    change(code, { taskId: "task-total", title: "feat: sum", files: total, approvedAt: 2_000 }),
  );
  await at.pass();
  expect(at.members()).toEqual(["task-parser", "task-total"]);
  at.forge.report([{ name: "unit-tests", state: "failure" }]);
  await at.pass();
  const held = at.record().open?.head as string;

  const fix = change(code, {
    taskId: "task-fix",
    title: "fix: count the sum",
    files: { "src/sum.ts": "export const sum = 1;\n" },
    approvedAt: 3_000,
  });
  insertTask(at.tasks, { id: fix.taskId, repoId: REPO, branch: fix.branch });
  expect(await at.batches().declareFix(REPO, fix.taskId, fix.head)).toBeUndefined();
  await at.pass();
  // The address git reads now is gone, and git names it, sign-in and folder included.
  run(code.home, "config", "--unset", `url.${dirname(code.bare)}/.insteadOf`);
  const gone = `file://mae:hunter2@localhost${dirname(code.bare)}/gone/`;
  run(code.home, "config", `url.${gone}.insteadOf`, origin);
  await approve(fix);
  await at.pass();

  /** The app's tick: a look, then a pass that git fails again. */
  const minutes = async (count: number) => {
    for (let minute = 0; minute < count; minute++) {
      at.advance(MINUTE);
      look(at);
      await at.pass();
    }
  };
  const [told] = toldOf(at);
  expect(told).toMatchObject({
    lane: "firstmate",
    project: { id: REPO, name: "meter" },
    fix: { task: at.tasks.get(fix.taskId)?.key, head: fix.head },
    held,
    change: "#31",
    stage: "combining",
  });
  expect(told?.quiet).toBeUndefined();
  expect(told?.reason).toMatch(/^fatal: /);
  expect(told?.reason).not.toMatch(/hunter2|mae|\/gone|infinitary-batch-combine/);

  await at.pass();
  await minutes(6);
  at.restart();
  await at.pass();
  await minutes(6);
  expect(toldOf(at)).toHaveLength(1);
  expect(steeredOf(at)).toMatchObject([
    { taskId: fix.taskId, facts: { lane: "crewmate", fix: { own: true }, reason: told?.reason } },
  ]);
  expect(at.record().open?.head).toBe(held);

  // Git reaches the project again: the ordinary pass takes the fix, and both notices are taken back.
  expect(at.undelivered(FIRSTMATE_RECIPIENT)).toHaveLength(1);
  run(code.home, "config", "--unset", `url.${gone}.insteadOf`);
  run(code.home, "config", `url.${dirname(code.bare)}/.insteadOf`, origin);
  await at.pass();
  expect(at.members()).toEqual(["task-parser", "task-total", "task-fix"]);
  expect(at.undelivered(FIRSTMATE_RECIPIENT)).toEqual([]);
  expect(at.undelivered(fix.taskId)).toEqual([]);
});
