import { homedir } from "node:os";
import { type BatchChange, type BatchRecord, type OpenBatch, repairTrialOf } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { type Forge, isSignInForgeFailure, isTransientForgeFailure } from "../forge";
import { fetchFailure } from "../workspace/fetchFailure";
import type { BatchesOptions } from "./batches";
import { declarationsOf, fixJoinsNext, fixLeft, isRefusedFix } from "./repairSet";
import { scheduleTimeout, type TurnDoing } from "./turns";

/** How long an approved fix may wait with no step forward before its owners hear it. */
export const FIX_WAIT_QUIET_MS = 5 * 60_000;

/** How long an idle look waits for the host to say which version the batch's branch holds. */
export const FIX_WAIT_READ_MS = 30_000;

/** The steps a fix passes on its way into its held batch, in order. */
const STAGES = ["waiting", "reading", "combining", "pushing"] as const;
export type FixWaitStage = (typeof STAGES)[number];

/** What the look found while nothing moved. */
export type FixWaitState =
  /** A turn at the project's record runs, such as a git read that has not ended. */
  | "running"
  /** A push or merge was sent and its answer is not known, or the branch could not be read. */
  | "unknown"
  /** The batch's branch holds a version the record does not name. */
  | "elsewhere"
  /** Nothing runs, and the branch holds the version the record names. */
  | "idle";

/** An approved fix that stopped on its way into its held batch, as its owners hear it. */
export type FixStopped = {
  repo: RepoView;
  open: OpenBatch;
  /** Names this wait: the held version and its hold, the fix's version and its approval in line. */
  wait: string;
  fix: Pick<BatchChange, "taskId" | "head">;
  /** Since this run of the app first saw the fix wait. */
  waitedMs: number;
  /** The furthest step it reached, or, with `failed`, the step that failed. */
  stage: FixWaitStage;
  /** How many passes ended without taking the fix. */
  passes: number;
  /** Why the last pass failed: one line, with no sign-in and no path of this computer. */
  reason?: string;
} & (
  | { cause: "failed" }
  | {
      cause: "quiet";
      quietMs: number;
      state: FixWaitState;
      /** What runs, and for how long, where `state` is `running`. */
      doing?: Omit<TurnDoing, "since"> & { ms: number };
      /** This look asked for one ordinary pass. */
      asked?: true;
    }
);

type Wait = {
  key: string;
  since: number;
  movedAt: number;
  furthest: FixWaitStage;
  /** The step the pass running now is at, or the last one was. */
  at: FixWaitStage;
  passes: number;
  /** `tell`: told at once, where a sign-in or a busy host waits for the quiet limit. */
  failure?: { at: number; stage: FixWaitStage; reason: string; tell: boolean };
  /** What the one idle reading of this wait found; `reading` while it runs. */
  idle?: "reading" | { state: "unknown" | "elsewhere" | "idle"; asked?: true };
};

/** What the watch reaches of `Batches`, the record's owner. */
export type FixWaitOwner = {
  options: Pick<BatchesOptions, "repos" | "forgeFor" | "now" | "schedule" | "approved"> &
    Pick<BatchesOptions, "fixStopped" | "fixWaitOver">;
  record: (repoId: string) => BatchRecord;
  doing: (repoId: string) => TurnDoing | undefined;
  pass: (repoId: string) => Promise<void>;
  pushedHead: (forge: Forge, branch: string) => Promise<string | undefined>;
  atBatchAddress: (repo: RepoView, open: OpenBatch) => boolean;
  /** When a pass last read the checks at `head`, if it did. */
  readAt: (repoId: string, head: string) => number | undefined;
};

/**
 * The approved fix the held batch takes at its next pass, or undefined when none is due: a fix
 * whose early run failed waits for an answer, and none joins while one that joined before has
 * its next version still to come (`fixLeft`). Of several, the first in line: one pass takes them
 * all, so what stops one stops each, and its owners hear it once.
 */
function dueFix(record: BatchRecord): BatchChange | undefined {
  if (!fixJoinsNext(record) || fixLeft(record) !== undefined) return undefined;
  const trial = repairTrialOf(record);
  return record.line.find(
    (entry) =>
      declarationsOf(record, entry).length > 0 &&
      !isRefusedFix(record, entry) &&
      !(trial?.failed && trial.task === entry.taskId && trial.version === entry.head),
  );
}

function waitKey(record: BatchRecord): string | undefined {
  const fix = dueFix(record);
  const open = record.open;
  // The hold's start: checks run again can hold the same version anew.
  return fix && open?.hold
    ? [
        open.head,
        open.hold.at,
        fix.taskId,
        fix.head,
        fix.approval ?? "",
        fix.at,
        fix.admitted ?? "",
      ].join(":")
    : undefined;
}

/** A push or merge whose answer the record still waits for (`BatchRecord.pushing`). */
function effectUnknown(record: BatchRecord): boolean {
  const open = record.open;
  return record.pushing !== undefined || (!!open && open.unconfirmed?.head === open.head);
}

/** Why a pass failed, as it may leave this computer inside a notice. */
export function failureReason(caught: unknown, repo: Pick<RepoView, "path">): string {
  const { kind, said } = fetchFailure(caught);
  if (!said) {
    // i18n-exempt: served to the crew inside a wake, never shown to a person
    if (kind === "timeout") return "git ran past its time limit";
    // i18n-exempt: served to the crew inside a wake, never shown to a person
    if (kind === "transport")
      return "git could not reach the project's address or read its history";
    // i18n-exempt: served to the crew inside a wake, never shown to a person
    return "it failed without saying why";
  }
  // i18n-exempt: served to the crew inside a wake, never shown to a person
  const [folder, local] = ["the project's folder", "a local path"];
  return said
    .replaceAll(repo.path, folder)
    .replaceAll(homedir(), "~")
    .replace(/(['"])(?:~|[A-Za-z]:)?[\\/][^'"]*\1/g, local)
    .replace(/(^|[\s(])(?:~|[A-Za-z]:)?[\\/][^\s'")]*[^\s'"):;,.]/g, `$1${local}`);
}

/**
 * Watches an approved fix from its place in line until its held batch moves (docs/forge.md, "An
 * approved fix that stops moving"). It writes nothing: a wait is read from the record, and what
 * it saw is kept in memory alone, so a restart gives the fix its five minutes again and the
 * inbox's once rule keeps what was told. Only a step further than any before counts as movement:
 * passes asked again and again say nothing about one that never ends.
 */
export class FixWaits {
  private readonly waits = new Map<string, Wait>();

  constructor(private readonly owner: FixWaitOwner) {}

  /** The record was written: a wait that ended takes its undelivered notices with it. */
  saved(repoId: string, before: BatchRecord): void {
    this.watch(repoId, () => {
      const ended = waitKey(before);
      const now = this.waiting(repoId);
      if (ended && ended !== now?.key) this.owner.options.fixWaitOver?.(ended);
    });
  }

  /** The pass running now reached `stage`. */
  reached(repoId: string, stage: FixWaitStage): void {
    this.watch(repoId, () => {
      const wait = this.waiting(repoId);
      if (!wait) return;
      wait.at = stage;
      if (STAGES.indexOf(stage) <= STAGES.indexOf(wait.furthest)) return;
      wait.furthest = stage;
      wait.movedAt = this.owner.options.now();
    });
  }

  /** A pass ended without failing. */
  passed(repoId: string): void {
    this.watch(repoId, () => {
      const wait = this.waiting(repoId);
      if (!wait) return;
      wait.passes += 1;
      delete wait.failure;
    });
  }

  /** A pass failed: its owners hear it now, unless it passes by itself or its push may have landed. */
  failed(repoId: string, caught: unknown): void {
    this.watch(repoId, () => {
      const wait = this.waiting(repoId);
      const repo = this.owner.options.repos.get(repoId);
      if (!wait || !repo) return;
      wait.passes += 1;
      wait.failure = {
        at: this.owner.options.now(),
        stage: wait.at,
        reason: failureReason(caught, repo),
        tell:
          !isSignInForgeFailure(caught) &&
          !isTransientForgeFailure(caught) &&
          !effectUnknown(this.owner.record(repoId)),
      };
      if (wait.failure.tell) this.tellFailed(repo, wait);
    });
  }

  /** The minute's look at every held batch with an approved fix due. */
  look(): void {
    for (const repo of this.owner.options.repos.list())
      if (repo.batch) this.watch(repo.id, () => this.lookAt(repo));
  }

  /** A pass or save the watch hears of never fails for it, as when the app closes meanwhile. */
  private watch(repoId: string, look: () => void): void {
    try {
      look();
    } catch (caught) {
      this.unwatched(repoId, caught);
    }
  }

  private unwatched(repoId: string, caught: unknown): void {
    console.warn(`[batches] ${repoId}: could not watch an approved fix:`, caught);
  }

  private lookAt(repo: RepoView): void {
    const wait = this.waiting(repo.id);
    if (!wait) return;
    // Told again on each look: the first mate may not have been built at the failure itself.
    if (wait.failure?.tell) {
      this.tellFailed(repo, wait);
      // Passes that go on failing say no more; one that never ends, or none at all, does.
      if (this.owner.options.now() - wait.failure.at < FIX_WAIT_QUIET_MS) return;
    }
    if (this.quietMs(repo.id, wait) < FIX_WAIT_QUIET_MS) return;
    const doing = this.owner.doing(repo.id);
    if (effectUnknown(this.owner.record(repo.id))) this.tellQuiet(repo, wait, "unknown", { doing });
    else if (doing) this.tellQuiet(repo, wait, "running", { doing });
    else if (wait.idle === undefined)
      this.readIdle(repo, wait).catch((caught: unknown) => this.unwatched(repo.id, caught));
    else if (wait.idle !== "reading") this.tellQuiet(repo, wait, wait.idle.state, wait.idle);
  }

  /**
   * Nothing runs: the branch is read before anything is asked, once for each wait and with a
   * limit, outside every turn. Only a branch at a version the record names, a fix still approved,
   * a last pass that did not fail and a queue still empty get one ordinary pass.
   */
  private async readIdle(repo: RepoView, wait: Wait): Promise<void> {
    const { options } = this.owner;
    const open = this.owner.record(repo.id).open as OpenBatch;
    const { movedAt } = wait;
    wait.idle = "reading";
    const pushed = await this.branchHead(repo, open);
    const record = this.owner.record(repo.id);
    const fix = dueFix(record);
    const current = options.repos.get(repo.id);
    const approved =
      fix && current && this.owner.atBatchAddress(current, open)
        ? options.approved(fix.taskId, fix.head, current) === true
        : false;
    if (this.waiting(repo.id) !== wait || wait.movedAt !== movedAt || !current || !approved) {
      delete wait.idle;
      return;
    }
    if (pushed === undefined || effectUnknown(record)) wait.idle = { state: "unknown" };
    else if (pushed !== open.head && pushed !== repairTrialOf(record)?.head)
      wait.idle = { state: "elsewhere" };
    else {
      const ask = !wait.failure && this.owner.doing(repo.id) === undefined;
      wait.idle = { state: "idle", ...(ask ? { asked: true as const } : {}) };
      if (ask) void this.owner.pass(repo.id);
    }
    this.tellQuiet(current, wait, wait.idle.state, wait.idle);
  }

  /** The version the batch's branch holds; undefined when the host does not say in time. */
  private branchHead(repo: RepoView, open: OpenBatch): Promise<string | undefined> {
    const { options } = this.owner;
    return new Promise((resolve) => {
      const cancel = (options.schedule ?? scheduleTimeout)(FIX_WAIT_READ_MS, () =>
        resolve(undefined),
      );
      const done = (head: string | undefined) => {
        cancel();
        resolve(head);
      };
      Promise.resolve()
        .then(() => this.owner.pushedHead(options.forgeFor(repo), open.branch))
        .then(done, () => done(undefined));
    });
  }

  /** The project's wait as its record reads now; a wait seen first starts its time here. */
  private waiting(repoId: string): Wait | undefined {
    const key = waitKey(this.owner.record(repoId));
    const known = this.waits.get(repoId);
    if (known && known.key === key) return known;
    this.waits.delete(repoId);
    if (key === undefined) return undefined;
    const now = this.owner.options.now();
    const wait: Wait = {
      key,
      since: now,
      movedAt: now,
      furthest: "waiting",
      at: "waiting",
      passes: 0,
    };
    this.waits.set(repoId, wait);
    return wait;
  }

  /** Time with no movement. An early run whose checks a pass read moves the fix as it is read. */
  private quietMs(repoId: string, wait: Wait): number {
    const trial = repairTrialOf(this.owner.record(repoId));
    const read = trial && !trial.passed ? this.owner.readAt(repoId, trial.head) : undefined;
    return this.owner.options.now() - Math.max(wait.movedAt, read ?? 0);
  }

  private facts(repo: RepoView, wait: Wait) {
    const record = this.owner.record(repo.id);
    const { taskId, head } = dueFix(record) as BatchChange;
    return {
      repo,
      open: record.open as OpenBatch,
      wait: wait.key,
      fix: { taskId, head },
      waitedMs: this.owner.options.now() - wait.since,
      passes: wait.passes,
      ...(wait.failure ? { reason: wait.failure.reason } : {}),
    };
  }

  private tellFailed(repo: RepoView, wait: Wait): void {
    this.owner.options.fixStopped?.({
      ...this.facts(repo, wait),
      cause: "failed",
      stage: wait.failure?.stage ?? wait.at,
    });
  }

  private tellQuiet(
    repo: RepoView,
    wait: Wait,
    state: FixWaitState,
    found: { doing?: TurnDoing | undefined; asked?: true } = {},
  ): void {
    const { doing, asked } = found;
    const now = this.owner.options.now();
    this.owner.options.fixStopped?.({
      ...this.facts(repo, wait),
      cause: "quiet",
      quietMs: this.quietMs(repo.id, wait),
      stage: wait.furthest,
      state,
      ...(doing
        ? {
            doing: {
              kind: doing.kind,
              ...(doing.reads ? { reads: doing.reads } : {}),
              ms: now - doing.since,
            },
          }
        : {}),
      ...(asked ? { asked } : {}),
    });
  }
}
