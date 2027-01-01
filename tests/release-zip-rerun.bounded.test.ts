import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { findSignedZip, SIGNING_JOB } from "../scripts/release-zip.mjs";
import {
  envOf,
  githubScript,
  hookedClient,
  loadYamlFile,
  outputsOf,
  root,
  workflowValue,
} from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * docs/alpha.md, "The update check": the upload publishes only the zip the
 * update check tested. So however a release run is run again, once every job
 * the upload needs has passed, the zip the signing job handed over is the one
 * the update check tested, and of the release's version; alpha run 302's rerun
 * broke that and published nothing.
 *
 * A bounded check on the workflow's own steps and scripts: every mix of how
 * the signing job and the update check can end over up to three attempts, each
 * later one GitHub's Re-run failed jobs or its Re-run all jobs, which may
 * resolve another version. A signing job builds other bytes each time, and is
 * lost before its zip's artifact, lost after it, or passes. What GitHub runs
 * again is worked out in `runsAgain`; Apple's tools and the app's own gates
 * always pass.
 */
vi.setConfig({ testTimeout: 120_000 });

type Step = {
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
type Job = { needs?: string | string[]; steps: Step[] };
const { jobs } = loadYamlFile(".github/workflows/release.yml") as { jobs: Record<string, Job> };
const step = (id: string) => {
  const found = jobs.release!.steps.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`release.yml's signing job has no step "${id}"`);
  return found;
};

const SIGNING_ENDS = ["lost before its zip", "lost after its zip", "passed"] as const;
const UPDATE_ENDS = ["failed", "passed"] as const;
const RERUNS = ["failed jobs", "all jobs", "all jobs, as another version"] as const;
type SigningEnd = (typeof SIGNING_ENDS)[number];
type UpdateEnd = (typeof UPDATE_ENDS)[number];
type Rerun = (typeof RERUNS)[number];
type Attempt = { rerun: Rerun; signing: SigningEnd; update: UpdateEnd };

const JOBS = ["release", "zip", "update", "upload"] as const;
type Id = (typeof JOBS)[number];
/** A signed zip: its file name, which names its version, and its bytes. */
type Zip = { file: string; bytes: string };
type Artifact = { id: number; name: string; expired: boolean; created_at: string; zip: Zip };

/** The jobs a rerun runs: every one, or each that did not pass and all that need one of those. */
function runsAgain(rerun: Rerun, passed: ReadonlySet<Id>): Set<Id> {
  const again = new Set<Id>(JOBS.filter((id) => rerun !== "failed jobs" || !passed.has(id)));
  // JOBS lists each job after the ones it needs.
  for (const id of JOBS)
    if ([jobs[id]!.needs ?? []].flat().some((need) => again.has(need as Id))) again.add(id);
  return again;
}

const temp = scratchDir("infinitary-release-rerun-");
/** The signing job's tooling checkout: only the files it names. */
const tooling = join(temp, "workspace", ".release-tooling");
const sparse = jobs.release!.steps.find((each) => each.with?.path === ".release-tooling");
for (const file of sparse!.with!["sparse-checkout"]!.trim().split("\n"))
  cpSync(join(root, file), join(tooling, file), { recursive: true });

const repo = { owner: "infinitary-labs", repo: "infinitary-apps" };
const runId = 52839913254;

/** The checked-out release, whose own gates pass, beside stand-ins for Apple's tools. */
const source = join(temp, "source");
const bin = join(temp, "bin");
mkdirSync(join(source, "scripts"), { recursive: true });
mkdirSync(bin);
for (const gate of ["scripts/verify-app.sh", "scripts/check-app-launch.sh"])
  writeFileSync(join(source, gate), "#!/bin/bash\n", { mode: 0o755 });
writeFileSync(join(source, "scripts/release-notes.ts"), "");
writeFileSync(join(bin, "ditto"), "#!/bin/bash\n", { mode: 0o755 });

/** Runs a signing job's step on the runner's files and answers its outputs. */
function ran(id: string, contexts: Record<string, unknown>, env: Record<string, string>) {
  const output = join(temp, "step-output");
  writeFileSync(output, "");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", step(id).run ?? ""], {
    cwd: source,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      APP_NAME: "Infinitary.app",
      VERSION: "",
      SOURCE_COMMIT: "",
      ...envOf(step(id), contexts),
      ...env,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: output,
    },
  });
  expect(result.status, result.stderr).toBe(0);
  return outputsOf(output);
}

/** The signing job's own look for an earlier attempt's zip: the one it fetches. */
async function keptZip(attempt: number, artifacts: Artifact[]): Promise<Zip | undefined> {
  const github = { run_attempt: String(attempt) };
  const starts = workflowValue(step("earlier").if!, {
    github,
    steps: { recorded: { outputs: {} } },
  });
  if (!starts) return undefined;
  const outputs: Record<string, string> = {};
  await githubScript(step("earlier").with!.script!, [
    "github",
    "context",
    "core",
    "process",
    "require",
  ])(
    hookedClient({
      rest: { actions: { listWorkflowRunArtifacts: async () => [] } },
      paginate: async () => artifacts,
    }),
    { repo, runId },
    {
      info: () => {},
      setOutput: (name: string, value: string) => {
        outputs[name] = value;
      },
    },
    {
      ...process,
      env: {
        ...process.env,
        GITHUB_WORKSPACE: join(temp, "workspace"),
        GITHUB_RUN_ATTEMPT: String(attempt),
      },
    },
    createRequire(import.meta.url),
  );
  const fetches = workflowValue(step("kept-fetch").if!, { steps: { earlier: { outputs } } });
  if (!fetches) return undefined;
  const kept = artifacts.find(({ id }) => String(id) === outputs.id);
  if (!kept) throw new Error(`The signing job fetches artifact ${outputs.id}, which is not listed`);
  return kept.zip;
}

const handed = new Map<string, { name: string; zip: Zip }>();
/** The real steps from a fetched zip to the artifact handed over, on this attempt's build. */
function handOver(attempt: number, built: Zip, fetched: Zip | undefined) {
  const key = JSON.stringify([attempt, built, fetched]);
  const known = handed.get(key);
  if (known) return known;
  const place = (folder: string, { file, bytes }: Zip) => {
    rmSync(join(temp, folder), { recursive: true, force: true });
    mkdirSync(join(temp, folder), { recursive: true });
    writeFileSync(join(temp, folder, file), bytes);
    return join(temp, folder, file);
  };
  const env = { ZIP_NAME: built.file, dist_zip: place("dist", built) };
  if (fetched) place("kept-zip/zip", fetched);
  const outputs = ran(
    "handoff-zip",
    {
      github: { run_attempt: String(attempt) },
      steps: {
        recorded: { outputs: {} },
        kept: { outputs: fetched ? ran("kept", {}, env) : {} },
        checksum: {
          outputs: { sha256: createHash("sha256").update(built.bytes).digest("hex") },
        },
      },
    },
    env,
  );
  const [file, ...more] = readdirSync(join(outputs.path!, "zip"));
  expect(more).toEqual([]);
  const zip = { file: file!, bytes: readFileSync(join(outputs.path!, "zip", file!), "utf8") };
  const over = { name: outputs.name!, zip };
  handed.set(key, over);
  return over;
}

/** The run's attempts in order until its upload may start: the zip handed over and the zip tested then. */
async function release(attempts: Attempt[]) {
  const artifacts: Artifact[] = [];
  const passed = new Set<Id>();
  let minutes = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 21, ++minutes)).toISOString();
  let signing = { status: "queued", conclusion: null as string | null, started_at: "" };
  let version = 1;
  let handedOver: Zip | undefined;
  let found: number | undefined;
  let tested: Zip | undefined;

  for (const [index, ends] of attempts.entries()) {
    const attempt = index + 1;
    const again = runsAgain(attempt === 1 ? "all jobs" : ends.rerun, passed);
    for (const id of again) passed.delete(id);
    if (attempt > 1 && ends.rerun === "all jobs, as another version") version += 1;
    const file = `Infinitary-0.8.${version}-alpha.302-universal.zip`;
    // What the zip job reads while the signing job still runs, then once it ended.
    const readings: { signing: typeof signing; artifacts: Artifact[] }[] = [];
    const reads = () => readings.push({ signing: { ...signing }, artifacts: [...artifacts] });
    if (again.has("release")) {
      signing = { status: "in_progress", conclusion: null, started_at: now() };
      reads();
      const built = { file, bytes: `built by attempt ${attempt}` };
      const over = handOver(attempt, built, await keptZip(attempt, artifacts));
      if (ends.signing !== "lost before its zip")
        artifacts.push({ id: 4700 + attempt, expired: false, created_at: now(), ...over });
      reads();
      const conclusion = ends.signing === "passed" ? "success" : "failure";
      signing = { ...signing, status: "completed", conclusion };
      if (ends.signing === "passed") {
        passed.add("release");
        handedOver = over.zip;
      }
    }
    reads();
    if (again.has("zip")) {
      let at = 0;
      const listJobsForWorkflowRun = Symbol("jobs");
      const listWorkflowRunArtifacts = Symbol("artifacts");
      found = await findSignedZip({
        github: {
          rest: { actions: { listJobsForWorkflowRun, listWorkflowRunArtifacts } },
          paginate: async (method: symbol) => {
            const reading = readings[Math.min(at, readings.length - 1)]!;
            return method === listJobsForWorkflowRun
              ? [{ name: `Automatic alpha · ${SIGNING_JOB}`, ...reading.signing }]
              : reading.artifacts;
          },
        },
        repo,
        runId,
        pause: async () => {
          if (++at > readings.length)
            throw new Error("The zip job reads on after the last reading");
        },
        log: () => {},
      }).catch((error: Error) => {
        if (!/ended failure with no checked zip/.test(error.message)) throw error;
        return undefined;
      });
      if (found !== undefined) passed.add("zip");
    }
    if (again.has("update") && passed.has("zip")) {
      tested = artifacts.find(({ id }) => id === found)!.zip;
      if (ends.update === "passed") passed.add("update");
    }
    if (passed.has("release") && passed.has("update")) return { attempt, file, handedOver, tested };
  }
  return undefined;
}

const ends = SIGNING_ENDS.flatMap((signing) => UPDATE_ENDS.map((update) => ({ signing, update })));
const first: Attempt[] = ends.map((each) => ({ rerun: "all jobs", ...each }));
const later: Attempt[] = RERUNS.flatMap((rerun) => ends.map((each) => ({ rerun, ...each })));

it("hands the upload the zip the update check tested, however the run was run again", async () => {
  let mixes = 0;
  const reached = new Map<number, number>();
  for (const one of first)
    for (const two of later)
      for (const three of later) {
        mixes += 1;
        const ended = await release([one, two, three]);
        if (!ended) continue;
        reached.set(ended.attempt, (reached.get(ended.attempt) ?? 0) + 1);
        const label = JSON.stringify([one, two, three].slice(0, ended.attempt));
        expect(ended.handedOver, label).toEqual(ended.tested);
        expect(ended.handedOver?.file, label).toBe(ended.file);
      }
  expect(mixes).toBe(6 * 18 * 18);
  // The upload starts in some mix at every attempt, so each one was compared.
  expect([...reached.keys()].sort()).toEqual([1, 2, 3]);
});
