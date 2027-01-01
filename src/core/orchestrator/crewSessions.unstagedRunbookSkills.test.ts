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
import type { SessionSpec } from "../session/session";
import { seedProject } from "../workspace/seedProject";

// Intent: when a conversation could not write the runbook skills its
// instructions name, the person reads why on the task's timeline and what
// clears it (INF-19729), once for each reason, however often the
// conversation reopens or attaches.

fakeCrewTimersEachTest();

const FULL = "Error: ENOSPC: no space left on device, mkdir '/data/staged/a1/runbook-files'";
const OWNED = "Error: EACCES: permission denied, mkdir '/data/staged/b2/runbook-files'";

/** A conversation whose attaches each could not write the skills, for `reasons`. */
function opening(crewmate: ReturnType<typeof fakeCrewmate>, reasons: string[]) {
  return vi.fn(async (spec: SessionSpec) => {
    for (const reason of reasons) spec.runbookSkillsUnstaged?.(reason);
    return crewmate;
  });
}

async function task() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  seedProject(h.db, {
    id: "meterlab",
    name: "Meterlab",
    path: scratchDir("inf-unstaged-runbook-skills-"),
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
  return {
    /** Opens the conversation again, as an app restart does. */
    reopen: async (reasons: string[]) => {
      const boot = fakeCrewmate();
      const fresh = reboot(h, opening(boot, reasons));
      await fresh.steer.steerCrewmate(taskId, "carry on");
      await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
      boot.finishPrompt();
      await tick();
      await fresh.disposeAll();
    },
    lines: () =>
      h.tasks
        .timeline(taskId)
        .map((event) => event.text)
        .filter((text) => text.includes("runbooks' skills")),
  };
}

const said = (reason: string) =>
  `This conversation opened without its runbooks' skills, because Infinitary could not write them to its data folder: ${reason}. Make that folder writable or free some disk space; they are written again each time the conversation opens.`;

describe("the timeline of a task whose conversation could not write its runbook skills", () => {
  it("says why and what clears it once for each reason", async () => {
    const { reopen, lines } = await task();
    await reopen([]);
    expect(lines()).toEqual([]);
    await reopen([FULL, FULL]);
    await reopen([FULL]);
    expect(lines()).toEqual([said(FULL)]);
    await reopen([OWNED]);
    expect(lines()).toEqual([said(FULL), said(OWNED)]);
  });
});
