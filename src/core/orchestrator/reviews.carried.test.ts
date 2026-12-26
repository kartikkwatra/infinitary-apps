import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { crewmateCardPicturesDir } from "../paths";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const BUILDER_REPORT =
  "Intent: the meter test passes ten runs in a row. What changed: the test awaits the queue flush. Verified: pnpm test on the final commit; PR is green. Risk: low. Not done: nothing.";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

const scenario = {
  id: "meter-run",
  source: "fix it",
  importance: "required" as const,
  action: "Run the meter test",
  expected: "It passes ten runs in a row.",
  adverse: "A failed run is a failure.",
  environment: "The test runner",
  signal: "Ten passes.",
  boundary: "The meter test",
};
const observed = {
  scenario: scenario.id,
  result: "pass" as const,
  live: true,
  actual: "Ten of ten passed.",
  evidence: ["meter-run"],
  standIns: [],
  unproven: [],
  attempted: [],
};
const repeat = {
  ...scenario,
  id: "meter-repeat",
  action: "Run the meter test again after the fix",
  expected: "It passes ten more runs in a row.",
};
const run = {
  kind: "run" as const,
  head: HEAD,
  scenarioRevision: 1,
  deviceId: null,
  completion: "complete" as const,
  verdict: "go" as const,
  reason: "Ten of ten passed.",
};

/**
 * Commissions a review of a builder whose first run kept `first` and whose
 * second run carries that run's observation and, given `second`, observes
 * the repeat scenario keeping it; returns the review's prompt and the kept
 * files' paths.
 */
async function reviewOfCarriedRun(first: string, second: string | undefined) {
  const repo = gitRepo();
  try {
    const builder = fakeCrewmate();
    const { supervisor, tasks, repos, paths, workspace } = setup(builder);
    const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
    repos.configure(view.id, { delivery: "direct-pr" });
    const { taskId: builderId } = await supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
      repoId: view.id,
    });
    await tick();
    await reportTurn(builder, builderId, BUILDER_REPORT);
    vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
    const pictures = crewmateCardPicturesDir(paths, builderId);
    mkdirSync(pictures, { recursive: true });
    const kept = (id: string, file: string, text: string) => {
      writeFileSync(join(pictures, file), text);
      return {
        id,
        description: `The meter test's runs (${id})`,
        digest: createHash("sha256").update(text).digest("hex"),
        bytes: Buffer.byteLength(text),
        file,
        text,
      };
    };
    const files = {
      first: join(pictures, `${builderId}-meter-run.txt`),
      ...(second ? { second: join(pictures, `${builderId}-meter-rerun.txt`) } : {}),
    };
    seedDelivery(tasks, builderId, {
      liveValidation: {
        scenarioRevision: 1,
        scenarios: second ? [scenario, repeat] : [scenario],
        plans: [
          {
            revision: 1,
            reason: "fix it",
            scenarios: second ? [scenario, repeat] : [scenario],
            at: 1,
          },
        ],
        runs: [
          {
            ...run,
            id: "first",
            revision: 1,
            at: 2,
            observations: [observed],
            evidence: [kept("meter-run", `${builderId}-meter-run.txt`, first)],
          },
          {
            ...run,
            id: "second",
            revision: 2,
            at: 3,
            observations: [
              { ...observed, carriedFrom: 1 },
              ...(second ? [{ ...observed, scenario: repeat.id, evidence: ["meter-rerun"] }] : []),
            ],
            evidence: second ? [kept("meter-rerun", `${builderId}-meter-rerun.txt`, second)] : [],
          },
        ],
        reviews: [],
        permissions: [],
      },
    });
    await supervisor.intake.commission({
      title: "Review",
      intent: intentOf("fix it"),
      shape: { review_of: builderId },
    });
    const [opened] = tasks.graph
      .children(builderId)
      .filter((child) => child.shape?.kind === "review");
    return { prompt: opened?.prompt ?? "", files };
  } finally {
    repo.dispose();
  }
}

/** A replay's turns log, one line per pushed turn, cut to `bytes`. */
const turnsLog = (bytes: number) => {
  const line =
    '{"turn":"turn-7","reply":"reply-7","state":"answered","heard":"Show me the next important card","answer":"Here is the next important card."}\n';
  return line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes);
};

describe("a reviewer's brief for a run that carries observations", () => {
  it("serves the reader a carried observation's home run and its kept file", async () => {
    // INF-11899 part F: a run carries an unchanged scenario's observation by
    // reference; its evidence stays on the earlier run, which the proof read
    // is served beside it.
    const { prompt, files } = await reviewOfCarriedRun(
      "pnpm test src/meter.test.ts: 10 of 10 passed\n",
      undefined,
    );
    expect(prompt).toContain(
      `Read these kept proof files on this computer: ${JSON.stringify([
        { run: 1, id: "meter-run", file: files.first },
      ])}`,
    );
    const assigned = prompt
      .split("\n")
      .find((line) => line.startsWith("Assigned live-validation record: "));
    expect(
      JSON.parse(assigned?.slice("Assigned live-validation record: ".length) ?? "null").runs.map(
        (item: { revision: number }) => item.revision,
      ),
    ).toEqual([1, 2]);
  });

  it("hands over each run's kept transcripts by path when the two runs' text together passes 1 MB", async () => {
    // INF-16359: a review hand-off was refused with "Kept transcripts exceed
    // 1 MB in this report." for a run that kept 1,003,390 bytes of text and
    // carried a run that kept 966,861; each report keeps its own 1 MB.
    const first = turnsLog(966_861);
    const second = turnsLog(1_003_390);
    const { prompt, files } = await reviewOfCarriedRun(first, second);
    expect(prompt).toContain(
      `Read these kept proof files on this computer: ${JSON.stringify([
        { run: 1, id: "meter-run", file: files.first },
        { run: 2, id: "meter-rerun", file: files.second },
      ])}`,
    );
    expect(prompt).not.toContain('"heard":"Show me the next important card"');
  });
});
