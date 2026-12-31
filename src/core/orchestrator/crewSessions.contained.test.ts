import type { RunsIn } from "@shared/runsIn";
import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { NO_CLOUD_SANDBOX } from "../../../tests/helpers/noCloudSandbox";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type SaidPart, saidPart } from "../../shared/i18n/said";
import type { CrewMachines } from "../placed/crewMachines";
import { seedProject } from "../workspace/seedProject";

// INF-18976's goal: "Every crew command enters the container", "No command inside waits in the
// line of heavy runs", and "A missing runtime refuses the start, says what passes and never falls
// back to a working copy" - as the first mate's own computer starts a task.

fakeCrewTimersEachTest();

const ENTER = "/app/environments/enter/task";

const CODEX = { provider: "openai-codex", id: "gpt-6.1-sol" };

async function started(
  runsIn: RunsIn,
  refusal?: SaidPart,
  extras: Parameters<typeof setup>[1] = {},
) {
  const crewmate = fakeCrewmate({ model: CODEX });
  const opened: { cwd: string; runtime: string }[] = [];
  const h = setup(crewmate, {
    ...extras,
    taskCommands: {
      grant: () => ({ env: {}, path: ["/app/axi-bin"] }),
      grantAppTools: () => ({ env: {}, path: ["/app/axi-bin"] }),
    },
    load: { available: () => true, forTask: () => ({}) as never },
    environments: {
      ...NO_CLOUD_SANDBOX,
      refusal: async () => refusal,
      open: async ({ cwd, runtime }) => {
        opened.push({ cwd, runtime });
        return { name: "Docker", enter: ENTER, size: { cpus: 2, memoryMiB: 4096 } };
      },
    },
  });
  seedProject(h.db, {
    id: "tides",
    name: "Tides",
    path: scratchDir("contained-start-"),
    delivery: "local-only",
  });
  h.repos.configure("tides", { runsIn });
  const { taskId, started: start } = await h.supervisor.intake.commission({
    title: "Chart the tides",
    intent: intentOf("chart the tides"),
    repoId: "tides",
  });
  await start?.catch(() => undefined);
  const task = () => h.tasks.get(taskId);
  return { h, opened, crewmate, spec: h.sessionSpecs.at(-1), taskId, task };
}

it("opens a session whose shell enters its task's container, with no word of the heavy-run line", async () => {
  const contained = await started("docker");
  await vi.waitFor(() => expect(contained.crewmate.promptCalls).toHaveLength(1));
  expect(contained.opened).toEqual([{ cwd: contained.task()?.worktreeDir, runtime: "docker" }]);
  expect(contained.spec?.shell?.enter).toBe(ENTER);
  expect(contained.spec?.instructions.base).not.toContain("infinitary-load-axi run");

  const plain = await started(null);
  await vi.waitFor(() => expect(plain.crewmate.promptCalls).toHaveLength(1));
  expect(plain.opened).toEqual([]);
  expect(plain.spec?.shell?.enter).toBeUndefined();
  expect(plain.spec?.instructions.base).toContain("infinitary-load-axi run");
});

// The second is INF-18980's goal: "The app asks once per project before that project's code first
// leaves the computer."
it.each([
  [
    "the runtime is missing",
    "docker",
    saidPart("crewmateContainerMissingHere", { runtime: "Docker" }),
  ],
  [
    "its project's code may not go to the provider",
    "cloud",
    saidPart("crewmateCloudNotAllowed", { provider: "E2B" }),
  ],
] as const)("opens no session and makes no copy where %s", async (_why, runsIn, refusal) => {
  const { h, opened, spec } = await started(runsIn, refusal);
  expect(spec).toBeUndefined();
  expect(opened).toEqual([]);
  expect(h.workspace.createTaskWorktree).not.toHaveBeenCalled();
});

// INF-24120's goal: "Antigravity stays refused by name" for a cloud sandbox, and INF-18980's: each
// provider's key stays on the first mate's computer, so a begun task there keeps to both.
it("refuses a begun cloud task a model that cannot work there and another computer, and leaves it as it was", async () => {
  const moveIn = vi.fn();
  const machines = {
    computers: () => ["mini"],
    ready: () => true,
    placeOf: () => ({ where: "on Mac mini", name: "Mac mini" }),
    takesMoves: () => true,
    nameOf: () => "Mac mini",
    served: async () => ({ accounts: { has: () => true }, modelAccounts: { has: () => true } }),
    moveIn,
  } as unknown as CrewMachines;
  const { h, opened, crewmate, taskId, task } = await started("cloud", undefined, {
    machines,
    routedModel: CODEX,
    movePick: ({ override_model_id: named = "" }) => {
      const [provider = "", id = ""] = named.split("/");
      return { provider, id };
    },
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  crewmate.finishPrompt();
  await tick();
  const model = "google-antigravity/gemini-3-pro";
  expect(await h.supervisor.moves.requestMove(taskId, { by: "captain", model })).toEqual({
    ok: false,
    text: "Antigravity runs its commands on the computer itself, and this task’s commands run in a cloud sandbox. Choose another model for it.",
  });
  const away = await h.supervisor.moves.requestComputerMove(taskId, "mini", "captain");
  expect(away.ok).toBe(false);
  // INF-24134's goal: the move lands "on the first mate's computer", and "the existing moves can take it on".
  expect(!away.ok && away.text).toContain(
    "A task in a cloud sandbox moves to the computer where your first mate lives first",
  );
  // INF-24121's approved plan leaves a move into a sandbox out: only a task that has not started goes there.
  const into = await h.supervisor.moves.requestComputerMove(taskId, "cloud", "captain");
  expect(!into.ok && into.text).toContain("only a task that has not started can go to a cloud");
  await tick();
  expect(task()?.model).toBe("openai-codex/gpt-6.1-sol");
  expect(h.sessionSpecs).toHaveLength(1);
  expect(opened).toHaveLength(1);
  expect(moveIn).not.toHaveBeenCalled();
});
