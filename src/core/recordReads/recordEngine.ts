import { PlacedWorkScores } from "../routing/placedWork";
import { selectCardSlice } from "../storage/cardSearch";
import { CostLimitStore } from "../storage/costLimitStore";
import type { AppDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { WARM_TABLE_COLUMNS, type WarmableTable } from "../storage/queryIndexes";
import { savedWorkPage } from "../storage/savedWork";
import { SessionTurnsReader } from "../storage/sessionTurns";
import { TaskEventStore } from "../storage/taskEventStore";
import { TaskStore } from "../storage/taskRecords";
import { registerTaskSearch, selectClosedTasks, selectTasks } from "../storage/taskSelection";
import { RECORDED_USAGE_NAMES, UsageStore } from "../storage/usageStore";
import { usageWrapped } from "../storage/usageWrapped";
import type {
  MergeQuestionAnswer,
  MergeQuestionInput,
  RecordAnswer,
  RecordChild,
  RecordParent,
  RecordRead,
} from "./protocol";
import { warmTaskRows } from "./warmTask";

/**
 * How much of a session file one ask reads: about 60 ms, so an ask never
 * nears the reader's answer timeout however long the session is, and the
 * other reads in line wait no longer than that.
 */
const SESSION_STEP_BYTES = 16 * 1024 * 1024;

/** Owns the reader's scoring state and one committed work snapshot per incoming batch. */
export class RecordReadEngine {
  private readonly scores: PlacedWorkScores;
  private prices: Record<string, number> = {};
  private readonly observations = new Map<string, string>();
  private readonly usage: UsageStore;
  private readonly costLimits: CostLimitStore;
  private readonly tasks: TaskStore;
  private readonly sessionTurns = new SessionTurnsReader(SESSION_STEP_BYTES);
  private readonly ledger: DecisionStore;
  private readonly events: TaskEventStore;
  private tookUp = false;

  constructor(private readonly db: AppDatabase) {
    registerTaskSearch(db);
    this.usage = new UsageStore(db, { folds: false });
    this.costLimits = new CostLimitStore(db);
    this.tasks = new TaskStore(db);
    this.ledger = new DecisionStore(db);
    this.events = new TaskEventStore(db);
    this.scores = new PlacedWorkScores(db, {
      getAllowancePrices: () => ({ ...this.prices }),
      setAllowancePrices: (next) => {
        this.prices = next;
      },
    });
  }

  batch(reads: Extract<RecordParent, { type: "batch" }>["reads"]): RecordChild[] {
    try {
      return this.db.transaction(() => {
        for (const { request } of reads) {
          if (request.kind !== "placed") continue;
          this.prices = { ...request.input.prices, ...this.prices };
          // Only a fresh reader takes up the caller's copy: a running one is
          // ahead of any request already on its way.
          if (!this.tookUp && request.input.learning) this.scores.takeUp(request.input.learning);
          this.tookUp = true;
          for (const observation of request.input.observations) {
            // Callers replay current readings so a restarted reader can seed itself.
            // Equal replays must not repeat learning's usage queries per start.
            const value = JSON.stringify(observation.snapshot);
            if (this.observations.get(observation.source) === value) continue;
            this.scores.observe(observation.source, observation.snapshot);
            this.observations.set(observation.source, value);
          }
        }
        const placed = reads.find(
          (read) => read.request.kind === "placed" && read.request.input.rows.length > 0,
        );
        const data =
          placed?.request.kind === "placed"
            ? this.scores.data(placed.request.input.now)
            : undefined;
        return reads.map(({ id, request }): RecordChild => {
          try {
            return { type: "answer", id, answer: this.answer(request, data) };
          } catch (error) {
            return { type: "error", id, message: String(error) };
          }
        });
      })();
    } catch (error) {
      return reads.map(({ id }): RecordChild => ({ type: "error", id, message: String(error) }));
    }
  }

  private answer(
    request: RecordRead,
    data: ReturnType<PlacedWorkScores["data"]> | undefined,
  ): RecordAnswer {
    switch (request.kind) {
      case "tasks":
        return selectTasks(this.db, request.input);
      case "closed":
        return selectClosedTasks(this.db, request.input);
      case "cards":
        return selectCardSlice(this.db, request.input);
      case "placed":
        return {
          data: data
            ? this.scores.preparedCharges(request.input.rows, data, request.input.source)
            : { work: [], samples: [], charges: {} },
          prices: this.prices,
          learning: this.scores.learned(),
        };
      case "usageSummary":
        return this.usage.summary(request.input.query, {
          now: request.input.now,
          names: RECORDED_USAGE_NAMES,
        });
      case "usageTasks":
        return this.usage.tasks(request.input.query, { now: request.input.now });
      case "usageTaskCosts":
        return this.usage.taskCosts(request.input.query, { now: request.input.now });
      case "usageWrapped":
        return usageWrapped(this.usage, request.input.query, {
          now: request.input.now,
          names: RECORDED_USAGE_NAMES,
        });
      case "costLimitRecent":
        return this.costLimits.recent(request.input.limitUsd, request.input.since);
      case "windowUsage":
        return this.usage.windowUsage(request.input);
      case "mergeQuestion":
        return this.mergeQuestion(request.input);
      case "savedWork":
        return savedWorkPage(this.db, request.input.after, request.input.limit);
      case "sessionTurns":
        return this.sessionTurns.read(request.input.path);
      case "warmTask":
        warmTaskRows(this.db, this.tasks, request.input.taskId);
        return { warmed: true };
      case "warmTable":
        return warmTableChunk(
          this.db,
          request.input.table,
          request.input.afterRowid,
          request.input.limit,
        );
    }
  }

  /** Through the stores the question itself reads with, so both touch the same pages. */
  private mergeQuestion({ tasks, runKey, kinds }: MergeQuestionInput): MergeQuestionAnswer {
    let rows = 0;
    for (const { taskId, targets } of tasks) {
      for (const target of targets) if (this.ledger.merge(taskId, target)) rows++;
      const started = this.events.newestWithObject(taskId, "note", runKey);
      rows += started.length;
      if (started.length === 0 && this.events.firstRunNote(taskId)) rows++;
      rows += this.events.listOfKinds(taskId, kinds).length;
      // The marks the question reads first, its index pages among them; their rows are counted above.
      this.events.transcriptMarks(taskId);
    }
    return { rows };
  }
}

/**
 * Reads one rowid-bounded slice of `table` (including its payload column when
 * indexed expressions decode JSON) so the OS page cache holds the table before
 * the main connection runs `CREATE INDEX` (INF-9443, INF-9464).
 */
function warmTableChunk(
  db: AppDatabase,
  table: WarmableTable,
  afterRowid: number,
  limit: number,
): { nextRowid: number | null } {
  const column = WARM_TABLE_COLUMNS[table];
  if (!column) return { nextRowid: null };
  // i18n-exempt: SQL, never shown to a person
  const sql =
    column === "rowid"
      ? `SELECT MAX(rowid) AS nextRowid FROM (
           SELECT rowid FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?
         )`
      : `SELECT MAX(rowid) AS nextRowid, SUM(length(${column})) AS warmed FROM (
           SELECT rowid, ${column} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?
         )`;
  const row = db.prepare(sql).get(afterRowid, limit) as { nextRowid: number | null } | undefined;
  return { nextRowid: row?.nextRowid ?? null };
}
