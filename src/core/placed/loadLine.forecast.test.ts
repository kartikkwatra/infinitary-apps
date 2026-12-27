import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLoadJournal } from "../../../tests/helpers/loadJournal";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { JOURNAL_FILE, type LoadJournalEntry, LoadLine } from "./loadLine";
import { processesFromPs } from "./processResources";
import { runAbout } from "./runForecasts";

// The run's folder is no repository, so no git is started to learn that.
vi.mock("./commandKey", () => ({
  commandOf: () => Promise.reject(new Error("not a repository")),
}));

// The stated intent: the journal keeps a run's step names (never its command's
// text), whether it could leave, each check a script times inside it, and the
// time it really took. Identities are recorded Mac metadata from
// processResources.test.ts.
const identities =
  processesFromPs(`  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026
  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026
`) ?? [];
const reading = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled" as const,
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 0 },
  memory: {
    totalBytes: 24 * 1024 ** 3,
    freeBytes: 16 * 1024 ** 3,
    availableBytes: 16 * 1024 ** 3,
    memoryPressure: "normal" as const,
  },
};
const START = Date.parse("2026-12-27T06:00:00.000Z");

const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

describe("a heavy run in the line's journal", () => {
  it("holds its step names, its checks and its real time, and no word of its command", async () => {
    const folder = join(scratchDir("line-forecast-"), "load");
    const stateFile = join(folder, "holds.json");
    let now = START;
    const line = new LoadLine({
      stateFile,
      journalFile: join(folder, JOURNAL_FILE),
      wallClock: () => now,
      groupExists: () => true,
    });
    lines.push(line);
    line.observe(reading, identities);
    const pid = identities[0]!.pid;
    const load = line.forTask("mine");
    const about = await runAbout(
      { command: "sh -c 'run private-words'", steps: "emulator-check", leave: "none" },
      dirname(folder),
    );
    const run = await load.claim({
      pid,
      demand: { cpu: 4, memoryBytes: 1024 ** 3 },
      about: about!,
    });
    expect(run.state).toBe("running");
    const hold = run.id!;

    load.check(hold, "smoke", 90);
    expect(() => line.forTask("theirs").check(hold, "smoke", 1)).toThrow(
      `This task has no running run ${hold}; the check was not recorded.`,
    );
    expect(() => load.check(hold, "two words", 1)).toThrow("Name the check");
    expect(() => load.check(hold, "smoke", -1)).toThrow("Name the check");

    now = START + 3 * 60_000;
    // The run's group is no longer listed, so the line ends it.
    line.observe({ ...reading, sequence: 2 }, identities.slice(1));
    const entries = await readLoadJournal<LoadJournalEntry>(folder);
    expect(entries.find((entry) => entry.event === "wait")).toMatchObject({
      hold: hold,
      steps: ["emulator-check"],
      canLeave: true,
      command: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(entries.filter((entry) => entry.event === "check")).toMatchObject([
      { hold: hold, taskId: "mine", check: "smoke", seconds: 90 },
    ]);
    expect(entries.find((entry) => entry.event === "release")).toMatchObject({
      hold: hold,
      ranMinutes: 3,
      canLeave: true,
    });
    expect(JSON.stringify(entries)).not.toContain("private-words");
  });
});
