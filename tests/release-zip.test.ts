import { describe, expect, it } from "vitest";
import { findKeptZip, findSignedZip, SIGNING_JOB, ZIP_ARTIFACT } from "../scripts/release-zip.mjs";
import { loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

/**
 * The velocity review's fix 3, the captain's pick "start the update check
 * from the zip": in alpha.119 the update check waited 7.9 minutes for the
 * signing job's disk image, though it reads only the zip that job uploaded
 * before it. The zip job reads the run for that zip instead (docs/alpha.md,
 * "The update check"). Each reading below is one the run's jobs and artifacts
 * lists answer, newest attempt first.
 */
type Job = {
  name: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  started_at: string | null;
};
type Artifact = { id: number; name: string; expired: boolean; created_at: string };
type Reading = { jobs: Job[]; artifacts: Artifact[] };

// Release run 51522692388's own times: its signing job ran once, in attempt 1,
// and attempt 2 reran the jobs after it.
const FIRST = "2026-12-24T06:10:12Z";
const FIRST_ZIP = "2026-12-24T06:41:24Z";
const SECOND = "2026-12-24T08:16:32Z";
const SECOND_ZIP = "2026-12-24T08:47:44Z";

type Step = { id?: string; run?: string };
const release = loadYamlFile(".github/workflows/release.yml") as {
  jobs: { release: { name: string; steps: Step[] } };
};
const signingName = workflowString(String(release.jobs.release.name), {
  needs: { resolve: { outputs: { trigger: "Automatic alpha" } } },
});
const signing = (
  status: string,
  conclusion: string | null,
  attempt = 1,
  started_at: string | null = attempt === 1 ? FIRST : SECOND,
): Job => ({ name: signingName, status, conclusion, run_attempt: attempt, started_at });
const linux: Job = {
  name: "Automatic alpha · Linux packages / Automatic alpha · Build the Linux packages",
  status: "completed",
  conclusion: "success",
  run_attempt: 1,
  started_at: "2026-12-24T06:05:05Z",
};

/** Runs the finder over `readings`, one per read of the run, the last one repeated. */
async function find(readings: Reading[]) {
  const asked: string[] = [];
  const pauses: number[] = [];
  const lines: string[] = [];
  let at = 0;
  const reading = (): Reading =>
    readings[Math.min(at, readings.length - 1)] ?? { jobs: [], artifacts: [] };
  const listJobsForWorkflowRun = Symbol("jobs");
  const listWorkflowRunArtifacts = Symbol("artifacts");
  const github = {
    rest: { actions: { listJobsForWorkflowRun, listWorkflowRunArtifacts } },
    paginate: async (method: symbol, parameters: Record<string, unknown>) => {
      expect(parameters).toMatchObject({
        owner: "infinitary-labs",
        repo: "infinitary-apps",
        run_id: 47240127936,
      });
      if (method === listJobsForWorkflowRun) {
        expect(parameters.filter).toBe("latest");
        asked.push("jobs");
        return reading().jobs;
      }
      asked.push("artifacts");
      return reading().artifacts;
    },
  };
  const result = findSignedZip({
    github,
    repo: { owner: "infinitary-labs", repo: "infinitary-apps" },
    runId: 47240127936,
    pause: async (ms) => {
      pauses.push(ms);
      at++;
      // A reading the finder keeps repeating would loop without end.
      if (at > readings.length + 2) throw new Error(`still reading after ${at} pauses`);
    },
    log: (line) => lines.push(line),
  });
  return { result, asked, pauses, lines };
}

describe("finding the signing job's checked zip", () => {
  it("reads the signing job by the name release.yml gives it", () => {
    expect(signingName).toBe(`Automatic alpha · ${SIGNING_JOB}`);
    // The name the signing job's zip step gives its artifact, and not its disk image's.
    const zipStep = (release.jobs.release.steps ?? []).find((step) => step.id === "handoff-zip");
    const named = /name=(\S+?)\\n/.exec(
      zipStep?.run?.replaceAll(/\$\{env\.RUN_ATTEMPT\}/g, "2") ?? "",
    )?.[1];
    expect(named).toMatch(ZIP_ARTIFACT);
    expect("release-handoff-2").not.toMatch(ZIP_ARTIFACT);
  });

  const zip = { id: 4710, name: "release-handoff-1-zip", expired: false, created_at: FIRST_ZIP };
  const again = { id: 4790, name: "release-handoff-2-zip", expired: false, created_at: SECOND_ZIP };

  it("waits while the signing job runs and answers its zip once listed, before the job ends", async () => {
    const found = await find([
      { jobs: [linux], artifacts: [] },
      { jobs: [linux, signing("in_progress", null)], artifacts: [] },
      { jobs: [linux, signing("in_progress", null)], artifacts: [zip] },
    ]);
    await expect(found.result).resolves.toBe(4710);
    expect(found.pauses).toEqual([30_000, 30_000]);
    expect(found.asked).toEqual(["jobs", "jobs", "artifacts", "jobs", "artifacts"]);
    expect(found.lines.at(-1)).toBe(
      "The signing job's checked zip is artifact 4710, release-handoff-1-zip.",
    );
  });

  it("never takes a zip an earlier attempt left for the signing job running again", async () => {
    const found = await find([
      { jobs: [signing("queued", null, 2, null)], artifacts: [zip] },
      { jobs: [signing("in_progress", null, 2)], artifacts: [zip] },
      { jobs: [signing("in_progress", null, 2)], artifacts: [zip, again] },
    ]);
    await expect(found.result).resolves.toBe(4790);
  });

  // As GitHub answered for run 51522692388: the job it did not run again is
  // listed as attempt 2, with the start of attempt 1.
  it("keeps the zip of a signing job the attempt did not run again", async () => {
    const kept = await find([
      { jobs: [signing("completed", "success", 2, FIRST)], artifacts: [zip] },
    ]);
    await expect(kept.result).resolves.toBe(4710);
  });

  it("fails once the signing job ended with no zip of its own", async () => {
    const found = await find([
      { jobs: [signing("in_progress", null, 2)], artifacts: [] },
      { jobs: [signing("completed", "cancelled", 2)], artifacts: [zip] },
    ]);
    await expect(found.result).rejects.toThrow(
      `The signing job ended cancelled with no checked zip listed since it started at ${SECOND}.`,
    );
  });
});

/**
 * docs/alpha.md, "The update check": a signing job run again hands over the zip
 * an earlier attempt kept. The readings are alpha run 302's own: its first
 * attempt lost its Mac after uploading its zip, and GitHub lists both attempts'
 * artifacts on the second.
 */
describe("finding the zip an earlier attempt kept", () => {
  const artifact = (id: number, name: string, created_at: string, expired = false): Artifact => ({
    id,
    name,
    expired,
    created_at,
  });
  const first = artifact(7001, "release-handoff-1-zip", "2026-12-30T21:34:10Z");
  const second = artifact(7002, "release-handoff-2-zip", "2026-12-30T22:19:22Z");
  const image = artifact(7003, "release-handoff-2", "2026-12-30T22:30:02Z");
  const packages = artifact(7004, "linux-packages-x64", "2026-12-30T21:20:00Z");
  const kept = (artifacts: Artifact[], attempt: number) =>
    findKeptZip({
      github: {
        rest: { actions: { listWorkflowRunArtifacts: Symbol("artifacts") } },
        paginate: async (_method: symbol, parameters: Record<string, unknown>) => {
          expect(parameters).toMatchObject({ repo: "infinitary-apps", run_id: 52839913254 });
          return artifacts;
        },
      },
      repo: { owner: "infinitary-labs", repo: "infinitary-apps" },
      runId: 52839913254,
      attempt,
      log: () => {},
    });

  it("answers the earlier attempt's zip, never this attempt's or another file", async () => {
    await expect(kept([packages, first], 2)).resolves.toBe(7001);
    await expect(kept([image, second, packages, first], 2)).resolves.toBe(7001);
    await expect(kept([first, second, image], 3)).resolves.toBe(7002);
  });

  it("answers none when no earlier attempt kept one or GitHub no longer holds it", async () => {
    await expect(kept([packages], 2)).resolves.toBeNull();
    await expect(kept([packages, second], 2)).resolves.toBeNull();
    await expect(kept([packages, { ...first, expired: true }], 2)).resolves.toBeNull();
  });
});
