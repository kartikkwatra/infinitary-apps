import type { WorkKind } from "@shared/routingPolicy";
import { expect, it, vi } from "vitest";
import {
  bundledRunbooks,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { CrewMachines } from "../placed/crewMachines";
import type { SessionSpec } from "../session/session";
import { seedProject } from "../workspace/seedProject";

// Intent: the captain's approved plan serves "every builder" a short text and leaves planning,
// answers, research and reviews on today's, and their words "these changes should be consistent
// across all crewmates" cover one on another computer, which must hold the guides that text names.

fakeCrewTimersEachTest();

/** The first words of a builder's own instructions, and of the full ones. */
const SHORT = "Work autonomously, in few, full steps";
const FULL = "Your task's structured intent gives goal, verbatim user words";

async function opened(
  kind: Exclude<WorkKind, "review">,
  origin = "https://github.com/octo/meterlab.git",
  repoId: string | undefined = "meterlab",
) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { runbooks: bundledRunbooks() });
  seedProject(h.db, {
    id: "meterlab",
    name: "Meterlab",
    path: scratchDir("inf-builder-text-"),
    origin,
    delivery: "queue-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Load saved readings whole",
    intent: intentOf("a saved meter reading loses its unit"),
    ...(repoId ? { repoId } : {}),
    shape: { kind },
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  const spec = h.sessionSpecs.at(-1);
  if (!spec) throw new Error("no session opened");
  return { h, crewmate, taskId, spec };
}

/** The guide a session's own command answers with. */
async function guide(spec: SessionSpec, name: string): Promise<string> {
  const tool = spec.appCommands?.find((each) => each.name === "guide");
  if (!tool) throw new Error("no guide command");
  return (await tool.run({ name }, new AbortController().signal)).text;
}

it("opens a builder on the short text and its own guides, and a researcher on the full one", async () => {
  const { spec: builder } = await opened("fix");
  expect(builder.instructions.base).toContain(SHORT);
  expect(builder.instructions.base).not.toContain(FULL);
  expect(builder.instructions.base).toContain("Test only what they ask or the defect you fix");
  expect(builder.instructions.base).toContain("one when you start and one when the change works");
  expect(await guide(builder, "cards")).toContain("Never steer an unstarted builder");

  const { spec: reader } = await opened("research");
  expect(reader.instructions.base).toContain(FULL);
  expect(reader.instructions.base).not.toContain(SHORT);
  expect(await guide(reader, "cards")).not.toContain("Never steer an unstarted builder");
});

it("leaves the app's own source facts out of a builder's text unless its project is the app", async () => {
  expect((await opened("implement")).spec.withoutSource).toBe(true);
  const own = await opened("implement", "https://github.com/infinitary-labs/infinitary-apps.git");
  expect(own.spec.withoutSource).toBeUndefined();
  expect((await opened("research")).spec.withoutSource).toBeUndefined();
});

it("keeps the full text and the app's source facts for work with no project, such as a feedback report", async () => {
  const { spec } = await opened("chore", undefined, "");
  expect(spec.instructions.base).toContain(FULL);
  expect(spec.instructions.base).not.toContain(SHORT);
  expect(spec.withoutSource).toBeUndefined();
});

/** The spec a builder's conversation reopens with on another computer that lists `changes`. */
async function reopenedElsewhere(changes: readonly string[]): Promise<SessionSpec> {
  const first = await opened("fix");
  first.crewmate.finishPrompt();
  await tick();
  await first.h.supervisor.disposeAll();
  first.h.tasks.placement.setDevice(first.taskId, "mac-mini");
  const boot = fakeCrewmate();
  const specs: SessionSpec[] = [];
  const factory = {
    backend: "pi" as const,
    controlProfile: PI_CONTROL_PROFILE,
    open: async (spec: SessionSpec) => {
      specs.push(spec);
      return boot;
    },
  };
  const machines = {
    computers: () => [],
    folders: () => ({ work: "/Users/kun/work/wt", sessions: "/Users/kun/work/sessions" }),
    factories: () => ({ pi: factory, claude: { ...factory, backend: "claude" as const } }),
    ready: () => true,
    nameOf: () => "Mac mini",
    placeOf: () => ({ where: "on Mac mini", name: "Mac mini" }),
    served: async () => ({ accounts: new Map() }),
    servingAccount: () => undefined,
    accountOf: () => undefined,
    signInsOf: async () => null,
    cutOffOf: () => undefined,
    knows: () => false,
    listsChange: (_machine: string, change: string) => changes.includes(change),
  } as unknown as CrewMachines;
  const fresh = reboot(
    first.h,
    vi.fn(async () => boot),
    { machines, runbooks: bundledRunbooks() },
  );
  await fresh.steer.steerCrewmate(first.taskId, "carry on");
  await vi.waitFor(() => expect(boot.promptCalls.length).toBeGreaterThan(0));
  await fresh.disposeAll();
  const spec = specs.at(-1);
  if (!spec) throw new Error("no session opened there");
  return spec;
}

it("serves a builder on another computer the short text only where that computer holds its guides", async () => {
  const current = await reopenedElsewhere(["crew-guides", "builder-text"]);
  expect(current.instructions.base).toContain(SHORT);
  expect(current.callbacks?.guides).toBe("builder");

  const older = await reopenedElsewhere(["crew-guides"]);
  expect(older.instructions.base).toContain(FULL);
  expect(older.instructions.base).not.toContain(SHORT);
  expect(older.callbacks?.guides).toBe(true);
  expect(older.withoutSource).toBeUndefined();
});
