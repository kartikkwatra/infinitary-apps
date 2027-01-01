/**
 * INF-13309's audit, finding 3, which the captain chose to build: a start
 * that failed for want of room starts again by itself once a reading shows
 * room, on the go it already had (docs/task-graph.md, "A start that found no
 * room"). Each case drives a real CrewSupervisor and a real Router through
 * the crew harness, as the spent allowance's own cases do.
 */

import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  LOCAL,
  type SpentReading,
  spentClaudeRouter,
} from "../../../tests/helpers/spentClaudeRouter";

import { spentStartCardId } from "./spentStarts";

fakeCrewTimersEachTest();

const HOUR = 60 * 60 * 1000;

function world(local?: SpentReading["local"]) {
  const reading: SpentReading = {
    resetsAtMs: Date.now() + 3 * HOUR,
    ...(local ? { local } : {}),
  };
  const harness = setup(fakeCrewmate(), {
    realRouter: (db) => spentClaudeRouter(db, reading),
    accountlessServes: () => local !== undefined,
    accounts: {
      selectForSpawn: () => "acct_claude",
      reselectForResume: () => ({ changed: false }),
      labelOf: () => "Claude",
    },
  });
  const commission = (title: string) =>
    harness.supervisor.intake.commission({
      title,
      intent: intentOf(title.toLowerCase()),
      shape: { intelligence: "high" },
    });
  return { ...harness, reading, commission };
}

describe("a failed start that found no room", () => {
  it("starts again by itself once a reading shows room, and the spent card's wake no longer asks the first mate to start it", async () => {
    const { commission, supervisor, reading, sessionSpecs, opWakes, tasks } = world();
    const first = await commission("Rework the sync engine");
    await first.started;
    await tick();
    await vi.advanceTimersByTimeAsync(5_000);
    const id = first.taskId;
    expect(tasks.get(id)?.status).toBe("open");
    expect(tasks.get(id)?.startNotice).toContain('"room":{"device":"local"');
    const opened = sessionSpecs.length;
    // A reading with no room starts nothing.
    await supervisor.starts.allowanceRead("local");
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get(id)?.status).toBe("open");
    expect(tasks.get(id)?.startPolicy).toBe("on-request");
    reading.opusLeft = 40;
    await supervisor.starts.allowanceRead("local");
    expect(tasks.get(id)?.startPolicy).toBe("when-ready");
    // The ready sweep, which runs each minute and after every reading, starts it on its go.
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get(id)?.status).toBe("active");
    expect(sessionSpecs.length).toBe(opened + 1);
    // The spent allowance's group, weighed after it, has no stopped task left to tell.
    expect(opWakes.filter((sent) => sent.line.includes("has room again before its reset"))).toEqual(
      [],
    );
  });

  // INF-20903: a models.json model placed in a level is room for a start, but no sign that the
  // spent allowance is back.
  it("starts again on a models.json model once the person places it, without saying the allowance is back", async () => {
    const { commission, supervisor, reading, sessionSpecs, cardStore, opWakes, tasks } = world({
      "llama-9": null,
    });
    const { taskId, started } = await commission("Rework the sync engine");
    await started;
    await tick();
    await vi.advanceTimersByTimeAsync(5_000);
    await supervisor.starts.allowanceRead("local");
    expect(tasks.get(taskId)?.startPolicy).toBe("on-request");
    reading.place?.("llama-9", "medium");
    // The spent card's own weighing, before the task leaves its group.
    await supervisor.starts.spent.allowanceRead("local");
    await supervisor.starts.allowanceRead("local");
    expect(tasks.get(taskId)?.startPolicy).toBe("when-ready");
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get(taskId)?.status).toBe("active");
    expect(sessionSpecs.map((spec) => spec.model)).toEqual([{ provider: LOCAL, id: "llama-9" }]);
    expect(cardStore.resolutionOf(spentStartCardId("local", "high"))?.action).not.toBe(
      m.cardSpentStartBack(),
    );
    expect(opWakes.filter((sent) => sent.line.includes("has room again before its reset"))).toEqual(
      [],
    );
  });
});
