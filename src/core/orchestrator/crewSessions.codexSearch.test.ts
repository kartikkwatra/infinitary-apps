import { describe, expect, it, vi } from "vitest";
import {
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
import { seedProject } from "../workspace/seedProject";
import type { CrewmateSpec } from "./crewSession";

// Intent: INF-10079's approved plan, part 2 - a Codex crewmate searches with
// the app's own `web_search`, which the Pi factory of the computer it runs on
// adds; a computer built before that change has no such tool, so its
// crewmate is told it has no web search tool rather than of one it lacks
// (src/shared/contract-changes/README.md, "A feature that needs the other
// side to have the change").

fakeCrewTimersEachTest();

/** A task's conversation reopened on another computer, whose app lists this one change or none. */
async function reopenedElsewhere(listed?: string) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  seedProject(h.db, {
    id: "meterlab",
    name: "Meterlab",
    path: scratchDir("inf-codex-search-elsewhere-"),
    origin: "https://github.com/octo/meterlab.git",
    delivery: "queue-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Load saved readings whole",
    intent: intentOf("a saved meter reading loses its unit"),
    repoId: "meterlab",
    shape: { kind: "fix" },
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  crewmate.finishPrompt();
  await tick();
  await h.supervisor.disposeAll();
  h.tasks.placement.setDevice(taskId, "mac-mini");
  const boot = fakeCrewmate();
  const open = async () => boot;
  const factory = { backend: "pi" as const, controlProfile: PI_CONTROL_PROFILE, open };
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
    listsChange: (_machine: string, change: string) => change === listed,
  } as unknown as CrewMachines;
  const specs: CrewmateSpec[] = [];
  const fresh = reboot(h, vi.fn(open), { machines, specs });
  await fresh.steer.steerCrewmate(taskId, "carry on");
  await vi.waitFor(() => expect(boot.promptCalls.length).toBeGreaterThan(0));
  await fresh.disposeAll();
  return specs.at(-1);
}

describe("a crewmate on another computer", () => {
  it("is served as having no app search where that computer's app lacks it", async () => {
    expect((await reopenedElsewhere())?.noAppSearch).toBe(true);
    expect((await reopenedElsewhere("codex-web-search"))?.noAppSearch).toBeUndefined();
  });

  // INF-21966's approved plan: "older homes keep working". An app before the one story form refuses
  // the command written out for it, so its crewmate is sent to that app's own help.
  it("is served the written-out story only where that computer's app takes it", async () => {
    expect((await reopenedElsewhere())?.procedure?.olderStory).toBe(true);
    expect((await reopenedElsewhere("story-base-measured"))?.procedure?.olderStory).toBe(undefined);
  });
});
