import type {
  UsageQuery,
  UsageSummary,
  UsageTaskCosts,
  UsageTaskCostsQuery,
  UsageTasks,
  UsageTasksQuery,
} from "@shared/usage";
import type { UsageWrapped, UsageWrappedQuery } from "@shared/usageWrapped";
import type { HostChildProcess, HostChildSpawner } from "../host";
import type { PlacedWorkAnswer, PlacedWorkRead } from "../routing/placedWork";
import type { CardSearchSlice, CardSearchSliceAnswer } from "../storage/cardSearch";
import type { RecentFamilies } from "../storage/costLimitStore";
import type { WarmableTable } from "../storage/queryIndexes";
import type { SavedWorkPage } from "../storage/savedWork";
import type { SessionTurnsRead } from "../storage/sessionTurns";
import type {
  ClosedTaskSearch,
  ClosedTaskSearchInput,
  TaskSelection,
  TaskSelectionInput,
} from "../storage/taskSelection";
import type { WindowUsage, WindowUsageInput } from "../storage/windowUsage";
import type {
  CostLimitRecentInput,
  RecordAnswer,
  RecordChild,
  RecordParent,
  RecordRead,
  WarmTableAnswer,
} from "./protocol";

// Keep reader failure recoverable at attachment points. Opening uses the SQL
// process startup allowance; answering gets the same bounded wait before
// optional placement charges are dropped and task searches report the failure.
// The process goes after a minute with nothing to read, since most of its
// memory is the code it loads and a process at rest held 40 to 55 MB; the
// next read waits for a new one to open. A minute outlasts the gaps inside a
// burst of reads (a filter typed, a turn's commands) and is shorter than the
// five minutes between allowance readings.
export const RECORD_READER_TIMEOUTS = { openMs: 10_000, answerMs: 10_000, idleMs: 60_000 };

type Pending = {
  timer?: ReturnType<typeof setTimeout>;
  request: RecordRead;
  resolve: (answer: RecordAnswer) => void;
  reject: (error: Error) => void;
};

/**
 * One read-only process, shared by concurrent starts and the agents' and
 * window's searches; never a synchronous fallback. It starts on the first
 * read and goes once it has had nothing to answer for `idleMs`.
 */
export class RecordReader {
  private child: HostChildProcess | undefined;
  private ready = false;
  private disposed = false;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly queued: number[] = [];
  private scheduled: ReturnType<typeof setImmediate> | undefined;
  private opening: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly spawner: HostChildSpawner | undefined,
    private readonly path: string,
    private readonly timeouts = RECORD_READER_TIMEOUTS,
  ) {}

  placed(input: PlacedWorkRead): Promise<PlacedWorkAnswer> {
    return this.read({ kind: "placed", input }) as Promise<PlacedWorkAnswer>;
  }

  tasks(input: TaskSelectionInput): Promise<TaskSelection> {
    return this.read({ kind: "tasks", input }) as Promise<TaskSelection>;
  }

  /** The window's search of earlier work (`TaskProtocol.search`). */
  closed(input: ClosedTaskSearchInput): Promise<ClosedTaskSearch> {
    return this.read({ kind: "closed", input }) as Promise<ClosedTaskSearch>;
  }

  /** One slice of the first mate's card search (`searchCards`). */
  cards(input: CardSearchSlice): Promise<CardSearchSliceAnswer> {
    return this.read({ kind: "cards", input }) as Promise<CardSearchSliceAnswer>;
  }

  /**
   * Settings → Usage's reads (docs/usage.md), over the daily totals as the
   * core last folded them: the caller folds first, since this process
   * cannot write. The summary's models carry their recorded ids as names.
   */
  usageSummary(input: { query: UsageQuery; now: number }): Promise<UsageSummary> {
    return this.read({ kind: "usageSummary", input }) as Promise<UsageSummary>;
  }

  usageTasks(input: { query: UsageTasksQuery; now: number }): Promise<UsageTasks> {
    return this.read({ kind: "usageTasks", input }) as Promise<UsageTasks>;
  }

  usageTaskCosts(input: { query: UsageTaskCostsQuery; now: number }): Promise<UsageTaskCosts> {
    return this.read({ kind: "usageTaskCosts", input }) as Promise<UsageTaskCosts>;
  }

  /** Usage's Wrapped numbers; its models carry their recorded ids as names. */
  usageWrapped(input: { query: UsageWrappedQuery; now: number }): Promise<UsageWrapped> {
    return this.read({ kind: "usageWrapped", input }) as Promise<UsageWrapped>;
  }

  /**
   * The cost limit row's count of recent task families (docs/usage.md,
   * "The cost limit"), over the ledger as the core last wrote it.
   */
  costLimitRecent(input: CostLimitRecentInput): Promise<RecentFamilies> {
    return this.read({ kind: "costLimitRecent", input }) as Promise<RecentFamilies>;
  }

  /** A review window's token use: a page's tasks by model, and the window's totals when asked (`windowUsage`). */
  windowUsage(input: WindowUsageInput): Promise<WindowUsage> {
    return this.read({ kind: "windowUsage", input }) as Promise<WindowUsage>;
  }

  /** The commits the record says closed tasks' work was saved as, a page at a time (`savedWorkPage`). */
  savedWork(after: number, limit: number): Promise<SavedWorkPage> {
    return this.read({ kind: "savedWork", input: { after, limit } }) as Promise<SavedWorkPage>;
  }

  /**
   * The next step of a session file's turns (`SessionTurnsReader`), read
   * from the file itself, so a long session is parsed in this process.
   */
  sessionTurns(path: string): Promise<SessionTurnsRead> {
    return this.read({ kind: "sessionTurns", input: { path } }) as Promise<SessionTurnsRead>;
  }

  /** Reads a task's own rows so a by-key read of it finds them in memory (`warmTaskRows`). */
  async warmTask(taskId: string): Promise<void> {
    await this.read({ kind: "warmTask", input: { taskId } });
  }

  /** Reads one rowid-bounded slice of a table so deferred index creation hits warm pages. */
  warmTable(table: WarmableTable, afterRowid: number, limit: number): Promise<number | null> {
    return (
      this.read({
        kind: "warmTable",
        input: { table, afterRowid, limit },
      }) as Promise<WarmTableAnswer>
    ).then((answer) => answer.nextRowid);
  }

  /** Whether this host has the process to read in; without it every read is refused. */
  get available(): boolean {
    return this.spawner !== undefined && !this.disposed;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    const child = this.child;
    const stopped = child
      ? new Promise<void>((resolve) => child.onExit(() => resolve()))
      : Promise.resolve();
    this.fail(new Error("the record reader is shut down"));
    return stopped;
  }

  private fail(error: Error): void {
    this.stopIdle();
    if (this.scheduled) clearImmediate(this.scheduled);
    this.scheduled = undefined;
    if (this.opening) clearTimeout(this.opening);
    this.opening = undefined;
    const child = this.child;
    this.child = undefined;
    this.ready = false;
    this.queued.length = 0;
    child?.kill();
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private read(request: RecordRead): Promise<RecordAnswer> {
    const spawner = this.spawner;
    if (this.disposed || !spawner)
      return Promise.reject(new Error("the record reader is unavailable"));
    this.stopIdle();
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { request, resolve, reject });
      this.queued.push(id);
      try {
        if (!this.child) {
          const child = spawner.spawn();
          this.child = child;
          child.onMessage((raw) => {
            if (this.child !== child) return;
            const message = raw as RecordChild;
            if (message.type === "ready") {
              if (this.opening) clearTimeout(this.opening);
              this.opening = undefined;
              this.ready = true;
              this.schedule();
              return;
            }
            if (message.type === "failed") {
              this.fail(new Error(message.message));
              return;
            }
            const pending = this.pending.get(message.id);
            if (pending?.timer) clearTimeout(pending.timer);
            this.pending.delete(message.id);
            if (message.type === "answer") pending?.resolve(message.answer);
            else pending?.reject(new Error(message.message));
            if (!this.pending.size) this.startIdle();
          });
          child.onExit(() => {
            if (this.child === child) this.fail(new Error("the record reader stopped"));
          });
          this.opening = setTimeout(() => {
            if (this.child === child && !this.ready)
              this.fail(new Error("the record reader did not open in time"));
          }, this.timeouts.openMs);
          const open: RecordParent = { type: "open", path: this.path };
          child.postMessage(open);
        }
        this.schedule();
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private stopIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
  }

  private startIdle(): void {
    this.stopIdle();
    this.idle = setTimeout(() => {
      this.idle = undefined;
      const child = this.child;
      if (!child || this.pending.size) return;
      // Detached first, so its exit is a let-go rather than a failure.
      this.child = undefined;
      this.ready = false;
      child.kill();
    }, this.timeouts.idleMs);
    // A headless host's idle reader never keeps it running.
    this.idle.unref?.();
  }

  private schedule(): void {
    if (!this.ready || this.scheduled || !this.queued.length) return;
    // One event-loop batch of starts shares the expensive work snapshot.
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      const reads = this.queued.splice(0).flatMap((id) => {
        const pending = this.pending.get(id);
        return pending ? [{ id, request: pending.request }] : [];
      });
      for (const { id } of reads) {
        const pending = this.pending.get(id);
        if (pending)
          pending.timer = setTimeout(() => {
            if (this.pending.has(id))
              this.fail(new Error("the record reader did not answer in time"));
          }, this.timeouts.answerMs);
      }
      const message: RecordParent = { type: "batch", reads };
      try {
        this.child?.postMessage(message);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}
