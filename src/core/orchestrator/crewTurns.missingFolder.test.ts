/**
 * A crewmate whose task's folder is not at its place (issue #3590: a task
 * whose folder a person moved away closed itself): no turn that meets it
 * closes the task, its words wait unspent and go once the folder is back,
 * the timeline names the folder and where it belongs, and nothing blames a
 * provider no try reached. Each case drives a
 * real CrewSupervisor and its inbox (tests/helpers/idleLadderHarness.ts) over
 * a folder that is really moved, and fails the turn as Claude's client does
 * there.
 */
import { existsSync, renameSync } from "node:fs";
import type { FmEvent } from "@shared/events";
import { failureProblem } from "@shared/plainProblem";
import { workPostureLabel } from "@shared/workPostureWords";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  makeTaskFolder,
  reboot,
} from "../../../tests/helpers/crewHarness";
import { failTurn, idleLadderHarness, settle } from "../../../tests/helpers/idleLadderHarness";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";

fakeCrewTimersEachTest();

const GUIDANCE = "check the hinge before the latch";
/** The words a client's start fails with when the folder it should run in is not there. */
const CANNOT_START = "Failed to spawn Claude Code process: spawn /opt/claude ENOENT";

const missingLine = (folder: string) =>
  `the folder it works in is missing - it goes on once the folder is back at ${folder}`;

describe("a crewmate whose task's folder is missing", () => {
  const { stopped, sweepWhenDue } = idleLadderHarness();

  async function withFolderAway(crewmate?: FakeCrewmate) {
    const harness = await stopped({}, crewmate);
    const folder = harness.tasks.get(harness.taskId)?.worktreeDir ?? "";
    makeTaskFolder(folder);
    renameSync(folder, `${folder}-aside`);
    const failures = () =>
      harness.tasks.timeline(harness.taskId).filter((event) => event.kind === "failed");
    const putBack = () => renameSync(`${folder}-aside`, folder);
    return { ...harness, folder, failures, putBack };
  }

  it("keeps the task open however often it fails, and sends the same words once the folder is back", async () => {
    const harness = await withFolderAway();
    const { supervisor, crewmate, taskId, inbox, tasks, folder, failures, putBack } = harness;
    await supervisor.steer.steerCrewmate(taskId, GUIDANCE);
    await settle();
    const prompts = crewmate.promptCalls.length;

    for (const failures of [1, 2, 3, 4, 5, 6]) {
      crewmate.failPrompt(CANNOT_START);
      await settle();
      expect(tasks.get(taskId)?.status).toBe("active");
      expect(inbox.allFor(taskId)).toMatchObject([{ failures, refusals: 0, attempts: 0 }]);
      const record = tasks.get(taskId);
      if (!record) throw new Error("the task is gone");
      expect(workPostureLabel(supervisor.postures.workPosture(record))).toBe("A reply is queued");
      await sweepWhenDue(harness, taskId);
      expect(crewmate.promptCalls).toHaveLength(prompts + failures);
      expect(crewmate.promptCalls.at(-1)).toBe(GUIDANCE);
    }
    for (const { data, text } of failures()) {
      expect(text).toContain(missingLine(folder));
      expect(failureProblem(data as Record<string, unknown>, text ?? "", true)).toBe(
        `${missingLine(folder)} - the app tries again on its own`,
      );
    }

    putBack();
    await endTurn(crewmate, taskId, "Checked the hinge.");
    expect(tasks.timeline(taskId).map(({ text }) => text)).toContain(
      "Working again now that its folder is back, after 6 failed tries",
    );
    const wakes = harness.ops.filter((line) => line.includes("folder"));
    expect(wakes).toEqual([
      expect.stringContaining(`the folder it works in is missing: it belongs at ${folder}.`),
      expect.stringContaining(`only once the folder is back at ${folder}`),
      expect.stringContaining(`after 6 failed tries: its folder is back at ${folder}`),
    ]);
    expect(harness.ops.filter((line) => line.includes("provider"))).toEqual([]);
    expect(inbox.allFor(taskId)).toEqual([]);
    expect(tasks.get(taskId)?.status).toBe("active");
  });

  // The second message of the report's case: it arrives while the first one waits.
  it("keeps a task open that is sent more words while its folder is away", async () => {
    const harness = await withFolderAway();
    const { supervisor, crewmate, taskId, inbox, tasks } = harness;
    for (const words of [GUIDANCE, "and the latch after it"]) {
      await supervisor.steer.steerCrewmate(taskId, words);
      await settle();
      crewmate.failPrompt(CANNOT_START);
      await settle();
      expect(tasks.get(taskId)?.status).toBe("active");
    }
    expect(inbox.allFor(taskId).map((row) => row.text)).toEqual([
      GUIDANCE,
      "and the latch after it",
    ]);
  });

  it("names the folder when a live client reports the failure itself", async () => {
    const harness = await withFolderAway(fakeCrewmate({ controlProfile: CLAUDE_CONTROL_PROFILE }));
    const { supervisor, crewmate, taskId, inbox, tasks, folder, failures } = harness;
    await supervisor.steer.steerCrewmate(taskId, GUIDANCE);
    await settle();
    await failTurn(crewmate, taskId, "The working directory was deleted");
    expect(tasks.get(taskId)?.status).toBe("active");
    expect(inbox.allFor(taskId)).toMatchObject([{ failures: 1, refusals: 0 }]);
    expect(failures().at(-1)?.text).toContain(missingLine(folder));
  });

  it("says it once however often a reopen after a restart finds the folder missing", async () => {
    const harness = await withFolderAway();
    const { taskId, tasks, folder, putBack } = harness;
    const notes: FmEvent[] = [];
    const next = fakeCrewmate();
    const open = vi.fn(async () => {
      if (!existsSync(folder)) throw new Error(CANNOT_START);
      return next;
    });
    const supervisor = reboot(harness, open, {
      broadcastEvent: (event) => {
        if (event.type === "firstmate_note") notes.push(event);
      },
    });
    await supervisor.steer.steerCrewmate(taskId, GUIDANCE).catch(() => {});
    await settle();
    await sweepWhenDue({ ...harness, supervisor }, taskId);
    await sweepWhenDue({ ...harness, supervisor }, taskId);
    expect(open.mock.calls.length).toBeGreaterThan(1);
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    const said = () =>
      tasks.timeline(taskId).filter((event) => event.text?.includes(missingLine(folder)));
    expect(said()).toHaveLength(1);
    expect(harness.inbox.allFor(taskId).map((row) => row.text)).toEqual([GUIDANCE]);

    putBack();
    await sweepWhenDue({ ...harness, supervisor }, taskId);
    expect(next.promptCalls.at(-1)).toContain(GUIDANCE);
  });

  it("keeps a sign-in's own words for a client that says only in prose what failed", async () => {
    expect(PI_CONTROL_PROFILE.failureSignals).toBe("text");
    const harness = await withFolderAway();
    const { supervisor, crewmate, taskId, failures } = harness;
    await supervisor.steer.steerCrewmate(taskId, GUIDANCE);
    await settle();
    await failTurn(crewmate, taskId, "upstream 529");
    expect(failures().at(-1)?.data).not.toHaveProperty("folderMissing");
  });
});
