/**
 * Read-only evidence from hosted workflows; every id is scoped to this
 * forge's project. On GitHub a run is an Actions workflow run, a job one of
 * its jobs and an artifact one the run uploaded; on GitLab a run is a
 * pipeline, a job one of its jobs, and an artifact a job's artifacts
 * archive, named by that job's id.
 */
export type WorkflowRun = {
  id: number;
  name: string;
  headSha: string;
  /**
   * The branch it ran on; for a pull request's run its source branch, except
   * GitLab's merge request pipelines, which name the request's own ref
   * (`refs/merge-requests/<N>/head`, `/merge` or `/train`) and its `request`.
   */
  branch: string | null;
  /** The number of the change request whose own ref it ran on, where the host names a run by it. */
  request?: number;
  attempt: number;
  status: string;
  conclusion: string | null;
  url: string;
  /**
   * When the host says the run (its latest attempt) started, and when a
   * finished run finished, epoch ms; absent where the host gives none.
   */
  startedAt?: number;
  finishedAt?: number;
};

export type WorkflowJob = {
  id: number;
  runId: number;
  headSha: string;
  attempt: number;
  name: string;
  /** GitLab's stage for the job; GitHub has steps instead. */
  stage?: string;
  status: string;
  conclusion: string | null;
  steps: { name: string; number: number; status: string; conclusion: string | null }[];
};

export type WorkflowArtifact = {
  id: number;
  name: string;
  sizeBytes: number;
  expired: boolean;
  /** When the host removes it; null where it is kept until someone removes it. */
  expiresAt: string | null;
};

export type WorkflowJobLine = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  /** A failed step's name on GitHub, or GitLab's failure reason, when the host named one. */
  failedAt: string | null;
  /** GitLab names allowed failures; GitHub's jobs API supplies no equivalent flag. */
  allowedToFail?: boolean;
};

/**
 * The latest attempt's jobs.
 * `total` is the host's count when it gave one; `complete` is false when the
 * read stopped before that count, and the short read then says how many it left out.
 */
export type WorkflowJobList = {
  jobs: WorkflowJobLine[];
  total: number | null;
  complete: boolean;
};

/**
 * How long before a cancelled run ended its replacement may have started.
 * A newer run cancels an older one as it starts, and the older one ends once
 * its jobs stop: within 71 seconds in 28 real cancelled runs. A newer run that
 * went on beside it for longer than this did not cancel it.
 */
export const REPLACED_WITHIN_MS = 10 * 60_000;

/** How many of the newest runs a host is asked for to find a replacement. */
export const REPLACEMENT_PAGE = 20;

/**
 * The newest of `runs`, all of the cancelled run's own workflow and branch,
 * that took its place. A time the host does not give answers none, so the
 * cancel is told rather than passed over.
 */
export function replacementOf<T>(
  cancelled: { id: number; endedAt: number | undefined },
  runs: readonly T[],
  factsOf: (run: T) => { id: number | undefined; createdAt: number | undefined },
): T | undefined {
  const { id, endedAt } = cancelled;
  if (endedAt === undefined) return undefined;
  let newest: { run: T; id: number } | undefined;
  for (const run of runs) {
    const next = factsOf(run);
    if (next.id === undefined || next.id <= id || next.id <= (newest?.id ?? id)) continue;
    if (next.createdAt === undefined || next.createdAt < endedAt - REPLACED_WITHIN_MS) continue;
    newest = { run, id: next.id };
  }
  return newest?.run;
}

/**
 * Whether a cancelled run may have been replaced at all. Runs started by hand
 * on the default branch share it with every other request started there, by
 * any task, and no host's run reading names what each one asked for (GitHub
 * leaves a dispatch's inputs out of it), so a newer one there may be another
 * request's run and never this one's replacement: such a cancel is told. A run
 * started by hand on any other branch, and one started by a push, can be.
 * A default branch the host does not name fails the read, which tells the cancel.
 */
export async function mayBeReplaced(
  cancelled: { branch: string; byHand: boolean },
  defaultBranch: () => Promise<string>,
): Promise<boolean> {
  return !cancelled.byHand || cancelled.branch !== (await defaultBranch());
}

/** Both hosts list 100 jobs a page; ten pages is the read, and a remainder is named. */
export const WORKFLOW_JOB_PAGES = 10;
export const WORKFLOW_JOBS_PER_PAGE = 100;

/**
 * What the crewmate's job-log and artifact tools need beyond the JSON gateway:
 * GitHub answers both with a redirect to signed storage, and GitLab its
 * archive, which `github_read` never follows; neither is JSON. Listing
 * runs and artifacts is `github_read`'s job. A named run's jobs are `jobs`.
 */
export interface ForgeWorkflows {
  /**
   * A rerun keeps each job's number, as Bitbucket's does with a step's place;
   * absent where a rerun's jobs get numbers of their own (GitHub, GitLab).
   */
  readonly rerunKeepsJobIds?: true;
  run(id: number): Promise<WorkflowRun>;
  /**
   * The newest run of the same workflow on the same branch that took the
   * place of cancelled run `id` (`replacementOf`), none when there is none
   * or the run may not have been replaced (`mayBeReplaced`).
   * What one workflow is differs by host: GitHub's workflow, GitLab's
   * pipelines of one source, Bitbucket's pipelines of one selector.
   */
  newerRun(id: number): Promise<WorkflowRun | undefined>;
  /** Latest-attempt jobs: GitHub `?filter=latest`, GitLab's list with retried jobs left out. */
  jobs(runId: number): Promise<WorkflowJobList>;
  /** `known` is the job as `knownJob` gave it, which leaves only the log to read. */
  jobLog(
    runId: number,
    jobId: number,
    known?: WorkflowJob,
  ): Promise<{ job: WorkflowJob; text: string }>;
  /**
   * Finished runs read together, each as `run` and `jobs` read it; one still
   * going, or not answered whole, is not in the answer and takes those reads.
   * Absent on a host that answers one run at a time.
   */
  runs?(ids: readonly number[]): Promise<Map<number, { run: WorkflowRun; list: WorkflowJobList }>>;
  /**
   * A finished job this sign-in read lately in run `runId`'s own list, with
   * its run; none where the job was not in that list, or the run is not known.
   */
  knownJob?(
    runId: number,
    jobId: number,
  ): Promise<{ run: WorkflowRun; job: WorkflowJob } | undefined>;
  download(
    runId: number,
    artifactId: number,
  ): Promise<{ artifact: WorkflowArtifact; bytes: Uint8Array }>;
  /**
   * The artifact's archive read in parts from signed storage, for listing
   * its files and saving selected ones; absent where the host cannot.
   */
  archive?(
    runId: number,
    artifactId: number,
  ): Promise<{ artifact: WorkflowArtifact; archive: ArchiveRanges }>;
}

/** An archive read in parts: storage answers each with exactly the bytes asked for. */
export type ArchiveRanges = {
  /** The whole archive's size in bytes. */
  size: number;
  /** Bytes `start` to `end` (exclusive) of the archive. */
  read(start: number, end: number): Promise<Uint8Array>;
};

export type ReadWorkflowInput = {
  /** Several only for a short read. */
  runId: number | number[];
  /** Every run of a read of several, `runId` the first, as a computer that runs work sends them (`read-many-runs.md`). */
  runIds?: number[];
  /** Omit for the short read of the run and its jobs. */
  jobId?: number;
  offset?: number;
  limit?: number;
  /** Save the job's whole log into task evidence instead of answering a page of it. */
  save?: boolean;
  /** With runId alone: watch a running run that is not the task's own (docs/forge.md, "The run watch"). */
  watch?: boolean;
  /**
   * The branches the task created through the git endpoint of the computer
   * it runs on, which that computer sends in place of anything the crewmate
   * wrote.
   */
  created?: readonly string[];
};

export type DownloadArtifactInput = {
  runId: number;
  artifactId: number;
  /** One exact member to unpack into task evidence, streamed rather than held in memory. */
  file?: string;
  /** Answer the archive's files instead of saving anything. */
  list?: boolean;
  /** Paths inside the archive; a folder's path takes everything under it. */
  files?: string[];
  /** The listing's first file, 1-based; only with `list`. */
  offset?: number;
};

export const WORKFLOW_LOG_MAX_BYTES = 8 * 1024 * 1024;
export const WORKFLOW_ARTIFACT_MAX_BYTES = 64 * 1024 * 1024;
