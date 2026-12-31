import { checkTimes, ForgeError } from "../../forge";
import {
  type ArchiveRanges,
  type ForgeWorkflows,
  mayBeReplaced,
  REPLACEMENT_PAGE,
  replacementOf,
  WORKFLOW_ARTIFACT_MAX_BYTES,
  WORKFLOW_JOB_PAGES,
  WORKFLOW_JOBS_PER_PAGE,
  WORKFLOW_LOG_MAX_BYTES,
  type WorkflowArtifact,
  type WorkflowJob,
  type WorkflowJobLine,
  type WorkflowJobList,
  type WorkflowRun,
} from "../../workflows";
import type { FinishedRuns, ListedJob } from "./finishedRuns";
import type { GitHubWatchReads } from "./watchReads";

export type RunJson = {
  id: number;
  name: string;
  workflow_id?: number;
  head_sha: string;
  head_branch: string | null;
  /** What started it, such as `push` or `workflow_dispatch`. */
  event?: string;
  /** A fork's branch may carry the same name as the project's own. */
  head_repository?: { id?: number } | null;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at?: string | null;
  /** The latest attempt's start; a rerun moves it. */
  run_started_at?: string | null;
  /** A run has no completed_at: once it is completed, its last update is its end. */
  updated_at?: string | null;
};
/** What a batched read of runs needs, and what is known of the runs last read. */
export interface RunsTogether {
  reads(): GitHubWatchReads;
  /** The project's runs as last read, for every client of the home. */
  readonly finished: FinishedRuns;
  /** The sign-in and project a finished run is known for; none is without a sign-in. */
  reader(): string | undefined;
  /** A run just read, by itself or in a list. */
  heard(run: WorkflowRun): void;
}
/** A step as REST gives it; its times pass through to the reader. */
export type StepJson = WorkflowJob["steps"][number] & {
  started_at?: string | null;
  completed_at?: string | null;
};
export type JobJson = {
  id: number;
  run_id: number;
  head_sha: string;
  run_attempt: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps?: StepJson[];
};
type ArtifactJson = {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  expires_at: string;
  workflow_run?: { id: number };
};

/** GitHub Actions reads share the forge's app-owned sign-in and typed failures. */
export class GitHubWorkflows implements ForgeWorkflows {
  constructor(
    private readonly repoPath: () => string,
    private readonly json: (path: string) => Promise<unknown>,
    private readonly bytes: (path: string, maxBytes: number) => Promise<Uint8Array>,
    private readonly ranges: (path: string, size: number) => Promise<ArchiveRanges>,
    private readonly defaultBranch: () => Promise<string>,
    private readonly together: RunsTogether,
  ) {}

  async run(id: number) {
    const run = runOf((await this.json(`${this.repoPath()}/actions/runs/${id}`)) as RunJson);
    this.together.heard(run);
    return run;
  }

  async runs(ids: readonly number[]) {
    const read = await this.together.reads().finished(ids);
    return new Map(
      [...read].map(([id, { run, jobs }]) => {
        this.together.heard(run);
        this.listed(id, jobs);
        const lines = jobs.map(lineOf);
        return [id, { run, list: { jobs: lines, total: lines.length, complete: true } }] as const;
      }),
    );
  }

  async knownJob(runId: number, jobId: number) {
    const reader = this.together.reader();
    if (!reader) return undefined;
    const { finished } = this.together;
    const known = finished.job(reader, runId, jobId);
    if (!known) return undefined;
    if (!known.job.steps) {
      // A log answers its job's steps, which a batched read names for failed
      // jobs alone. Refused here, the ordinary reads answer them.
      const steps = await this.together
        .reads()
        .steps(runId, known.run.attempt)
        .catch(() => undefined);
      if (!steps?.has(jobId)) return undefined;
      finished.listed(
        reader,
        runId,
        finished.jobs(reader, runId).map((job) => ({ ...job, ...stepsIn(steps, job.id) })),
      );
    }
    const { run, job } = finished.job(reader, runId, jobId) ?? known;
    return job.steps && { run, job: { ...job, steps: job.steps } };
  }

  private listed(runId: number, jobs: readonly JobJson[]): void {
    const reader = this.together.reader();
    if (reader) this.together.finished.listed(reader, runId, jobs.map(listedOf));
  }

  async newerRun(id: number): Promise<WorkflowRun | undefined> {
    const cancelled = (await this.json(`${this.repoPath()}/actions/runs/${id}`)) as RunJson;
    const { workflow_id: workflow, head_branch: branch } = cancelled;
    if (workflow === undefined || !branch) return undefined;
    const byHand = cancelled.event === "workflow_dispatch";
    if (!(await mayBeReplaced({ branch, byHand }, this.defaultBranch))) return undefined;
    const read = (await this.json(
      `${this.repoPath()}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&exclude_pull_requests=true&per_page=${REPLACEMENT_PAGE}`,
    )) as { workflow_runs?: RunJson[] } | null;
    if (!Array.isArray(read?.workflow_runs))
      throw new ForgeError("transient", "GitHub's list of a workflow's runs could not be read.");
    const newer = replacementOf(
      { id, endedAt: checkTimes(null, cancelled.updated_at).finishedAt },
      read.workflow_runs.filter(
        (run) =>
          run.head_branch === branch && run.head_repository?.id === cancelled.head_repository?.id,
      ),
      (run) => ({ id: run.id, createdAt: checkTimes(run.created_at, null).startedAt }),
    );
    return newer && runOf(newer);
  }

  /** Latest attempt only (`filter=latest`), 100 a page, up to ten pages. */
  async jobs(runId: number): Promise<WorkflowJobList> {
    const jobs: WorkflowJobLine[] = [];
    const whole: JobJson[] = [];
    let total: number | null = null;
    for (let page = 1; page <= WORKFLOW_JOB_PAGES; page++) {
      const answer = (await this.json(
        `${this.repoPath()}/actions/runs/${runId}/jobs?filter=latest&per_page=${WORKFLOW_JOBS_PER_PAGE}&page=${page}`,
      )) as { total_count?: number; jobs?: JobJson[] } | null;
      if (!answer || !Array.isArray(answer.jobs)) {
        throw new ForgeError("transient", "GitHub's job list could not be read.");
      }
      if (typeof answer.total_count === "number") total = answer.total_count;
      jobs.push(...answer.jobs.map(lineOf));
      whole.push(...answer.jobs);
      if (answer.jobs.length < WORKFLOW_JOBS_PER_PAGE || (total !== null && jobs.length >= total)) {
        const complete = total === null || jobs.length >= total;
        if (complete) this.listed(runId, whole);
        return { jobs, total, complete };
      }
    }
    return { jobs, total, complete: total !== null && jobs.length >= total };
  }

  async jobLog(runId: number, jobId: number, known?: WorkflowJob) {
    const job =
      known ?? jobOf((await this.json(`${this.repoPath()}/actions/jobs/${jobId}`)) as JobJson);
    if (job.runId !== runId)
      throw new ForgeError("refused", "The job belongs to a different workflow run.");
    const bytes = await this.bytes(
      `${this.repoPath()}/actions/jobs/${jobId}/logs`,
      WORKFLOW_LOG_MAX_BYTES,
    );
    return { job, text: new TextDecoder().decode(bytes) };
  }

  async download(runId: number, artifactId: number) {
    const artifact = await this.artifactIn(runId, artifactId);
    if (artifact.sizeBytes > WORKFLOW_ARTIFACT_MAX_BYTES) {
      throw new ForgeError(
        "refused",
        "The artifact exceeds the 64 MiB download limit; list its files with list true and save the ones you need with files.",
      );
    }
    const bytes = await this.bytes(
      `${this.repoPath()}/actions/artifacts/${artifactId}/zip`,
      WORKFLOW_ARTIFACT_MAX_BYTES,
    );
    return { artifact, bytes };
  }

  /** The archive in parts, whatever its size: only what a listing or selection reads is fetched. */
  async archive(runId: number, artifactId: number) {
    const artifact = await this.artifactIn(runId, artifactId);
    const archive = await this.ranges(
      `${this.repoPath()}/actions/artifacts/${artifactId}/zip`,
      artifact.sizeBytes,
    );
    return { artifact, archive };
  }

  /** The artifact by its id, only when the run uploaded it and GitHub still keeps it. */
  private async artifactIn(runId: number, artifactId: number): Promise<WorkflowArtifact> {
    const raw = (await this.json(
      `${this.repoPath()}/actions/artifacts/${artifactId}`,
    )) as ArtifactJson;
    if (raw.workflow_run?.id !== runId) {
      throw new ForgeError("refused", "The artifact belongs to a different workflow run.");
    }
    const artifact = artifactOf(raw);
    if (artifact.expired) throw new ForgeError("not-found", "The artifact has expired on GitHub.");
    return artifact;
  }
}

export function runOf(run: RunJson): WorkflowRun {
  return {
    id: run.id,
    name: run.name,
    headSha: run.head_sha,
    branch: run.head_branch,
    attempt: run.run_attempt,
    status: run.status,
    conclusion: run.conclusion,
    url: run.html_url,
    ...checkTimes(
      run.run_started_at ?? run.created_at,
      run.status === "completed" ? run.updated_at : null,
    ),
  };
}
export const FAILED_JOB = new Set(["failure", "timed_out", "startup_failure", "action_required"]);
const FAILED_STEP = new Set(["failure", "timed_out"]);

function lineOf(job: JobJson): WorkflowJobLine {
  if (!job || !Number.isSafeInteger(job.id) || typeof job.name !== "string") {
    throw new ForgeError("transient", "GitHub's job list could not be read.");
  }
  const failed =
    job.conclusion && FAILED_JOB.has(job.conclusion)
      ? (job.steps?.find((step) => step.conclusion && FAILED_STEP.has(step.conclusion))?.name ??
        null)
      : null;
  return {
    id: job.id,
    name: job.name,
    status: typeof job.status === "string" ? job.status : "unknown",
    conclusion: job.conclusion ?? null,
    failedAt: failed,
  };
}

function jobOf(job: JobJson): WorkflowJob {
  return { ...listedOf(job), steps: job.steps ?? [] };
}

function stepsIn(steps: Map<number, StepJson[]>, jobId: number): { steps?: StepJson[] } {
  const its = steps.get(jobId);
  return its ? { steps: its } : {};
}

function listedOf(job: JobJson): ListedJob {
  return {
    id: job.id,
    runId: job.run_id,
    headSha: job.head_sha,
    attempt: job.run_attempt,
    name: job.name,
    status: job.status,
    conclusion: job.conclusion,
    ...(job.steps ? { steps: job.steps } : {}),
  };
}
function artifactOf(artifact: ArtifactJson): WorkflowArtifact {
  return {
    id: artifact.id,
    name: artifact.name,
    sizeBytes: artifact.size_in_bytes,
    expired: artifact.expired,
    expiresAt: artifact.expires_at,
  };
}
