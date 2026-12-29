import { type HoldOverride, type OverridableHold, overridePasses } from "@shared/holds";
import type { CommittedPlacement } from "@shared/placement";
import type { WorkShape } from "@shared/routingPolicy";
import type { SpawnIntent } from "../orchestrator/intentBrief";
import { presentationRead } from "./presentationReads";
import type {
  PartCounts,
  PendingSettleIntent,
  TaskCoverageFields,
  TaskDelivery,
  TaskGate,
  TaskKind,
  TaskRecord,
  TaskRetentionFields,
  TaskStatus,
  TreeCounts,
} from "./taskRecordTypes";

export type * from "./taskRecordTypes";

import { isHostRaisedShape } from "./changeProjection";
import { ChangeStore } from "./changeStore";
import type { AppDatabase } from "./db";
import { indexedBy } from "./indexReadiness";
import { KeptTaskRecords } from "./keptTaskRecords";
import { type HeldRecords, ProjectedRecords } from "./projectedRecords";
import { retentionHolds } from "./retentionHolds";
import { prepared } from "./statements";
import {
  deliverySaveMoves,
  splitDelivery,
  TaskDeliveryStore,
  UNFILED_CHAIN,
} from "./taskDeliveryStore";
import {
  EXECUTION_COLUMNS,
  NO_EXECUTION,
  splitTurn,
  type TaskExecution,
  TaskExecutionStore,
} from "./taskExecutionStore";
import { EVERY_STATUS } from "./taskInvariants";
import { TaskMarkerStore } from "./taskMarkerStore";
import { TaskOwnedShapeStore } from "./taskOwnedShapeStore";
import { splitPolicies, TaskPolicyStore } from "./taskPolicyStore";
import { composed, fromRow, parseJson, type Row } from "./taskRecordRows";
import {
  REFERENCE_SHAPE_FIELDS,
  TASK_REFERENCE_KINDS,
  type TaskReference,
  TaskReferenceStore,
} from "./taskReferenceStore";
import { TaskSpecificationStore } from "./taskSpecificationStore";
import { TaskTagStore } from "./taskTagStore";
import { TaskTimeStore } from "./taskTimeStore";
import {
  childCounts,
  closedParentsWithLiveChildren,
  countMissingInvariants,
  earliestDonePartStart,
  firstChildActivityAfter,
  latestBlockerClose,
  OPEN_WORK_WHERE,
  programPartCounts,
  rankRow,
  statuses,
  treeCounts,
} from "./taskTreeQueries";

/**
 * The task record's row layer (task-system design section 4.1). A task is
 * a record, not a runtime handle: rows are created when intent exists and
 * are never deleted by success - settling closes them (captain decision
 * D2; the D-13 purge is the one destructive control). This store is raw
 * SQL over the row shape; every write in the app goes through
 * `src/core/tasks/taskService.ts`, which owns project resolution, keys,
 * transitions and the timeline event each change commits with.
 */

/**
 * The shape as the record stores it. The basis verdict is derived at every
 * read (`TaskService.graph.basisHolds`) and never stored: a stamp goes stale the
 * moment the basis answers. The relationships a shape is read with live in
 * `task_references` (INF-1296 piece 2), so they never reach the column.
 */
function shapeJson(shape: WorkShape | null | undefined): string | null {
  if (!shape) return null;
  const {
    basis_verified: _derived,
    basis: _basis,
    branch_from: _branch,
    escalate_from: _retry,
    ...recorded
  } = shape;
  return JSON.stringify(recorded);
}

/** The app update an `at-time` hold also ends on, as its column keeps it (`TaskGate.update`). */
function updateJson(gate: TaskGate | null | undefined): string | null {
  return gate?.update ? JSON.stringify(gate.update) : null;
}

/**
 * Oldest first: created, then key number (a missing one first). Sorted here,
 * never by an ORDER BY over these rows: SQLite's sorter copies every column
 * of every row, and once that copy outgrows its cache it writes it to a
 * temporary file, tens of megabytes per read of a long record, on the main
 * thread (INF-940).
 */
export function oldestFirst(records: TaskRecord[]): TaskRecord[] {
  return records.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
}

const PATCH_COLUMNS = {
  key: "key",
  seq: "seq",
  projectId: "project_id",
  parentId: "parent_id",
  title: "title",
  shortTitle: "short_title",
  goal: "goal",
  prompt: "prompt",
  repoId: "repo_id",
  repoDir: "repo_dir",
  worktreeDir: "worktree_dir",
  branch: "branch",
  sessionFile: "session_file",
  accountId: "account_id",
  deviceId: "device_id",
  status: "status",
  activity: "activity",
  closedReason: "closed_reason",
  priority: "priority",
  startPolicy: "start_policy",
  workspaceState: "workspace_state",
  outcome: "outcome",
  outcomeSummary: "outcome_summary",
  assignee: "assignee",
  model: "model",
  difficulty: "difficulty",
  idleSince: "idle_since",
  recoveryRung: "recovery_rung",
  recoveryCount: "recovery_count",
  recoveryAt: "recovery_at",
  updatedAt: "updated_at",
  startedAt: "started_at",
  closedAt: "closed_at",
  testPath: "test_path",
  captainOpenedAt: "captain_opened_at",
  verdict: "verdict",
  startNotice: "start_notice",
  pinnedAt: "pinned_at",
  backlogSince: "backlog_since",
  runsIn: "runs_in",
} as const;

type PatchField = keyof typeof PATCH_COLUMNS;

export type TaskPatch = Partial<Pick<TaskRecord, PatchField>> & {
  merges?: readonly import("./mergeReceipt").MergeEvent[];
  placement?: CommittedPlacement | null;
  intent?: SpawnIntent | null;
  /** The work shape (S3): written as JSON, like the other structured columns. */
  shape?: WorkShape | null;
  gate?: TaskGate | null;
  delivery?: TaskDelivery | null;
  pendingSettle?: PendingSettleIntent | null;
};

/** The patch fields that can move the change a task carries (INF-1868 piece 1). */
const CHANGE_PATCH_FIELDS: readonly (keyof TaskPatch)[] = [
  "delivery",
  "status",
  "closedReason",
  "closedAt",
  "branch",
  "repoId",
  "shape",
];

export type CoverageRow = Pick<
  Row,
  "id" | "key" | "title" | "status" | "closed_reason" | "created_at" | "started_at"
>;

function coverageOf(row: CoverageRow): TaskCoverageFields {
  return {
    id: row.id,
    key: row.key ?? "",
    title: row.title,
    status: row.status,
    closedReason: row.closed_reason,
    createdAt: row.created_at,
    startedAt: row.started_at,
  };
}

function childOrder(rows: Pick<Row, "id" | "created_at" | "seq">[]): string[] {
  return rows
    .sort((a, b) => a.created_at - b.created_at || (a.seq ?? 0) - (b.seq ?? 0))
    .map((row) => row.id);
}

/** These tasks' rows, from the `task_records` view or, on an older schema, `tasks`. */
export const recordsOfTasks = (table: "task_records" | "tasks") =>
  // i18n-exempt: SQL, never shown to a person
  `SELECT * FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`;

/** The live tasks and those closed since a time, unordered (`TaskStore.liveOrClosedSinceIds`). */
export const LIVE_OR_CLOSED_SINCE =
  // i18n-exempt: SQL, never shown to a person
  "SELECT id, created_at, seq FROM tasks WHERE status IN ('open', 'active') OR closed_at >= ?";

export class TaskStore {
  private taskColumns: Set<string> | undefined;
  /**
   * Each status list's task ids, oldest first, as `listByStatus` last read
   * them with the kept copy at `stamp`: a write that moves a task in or out
   * drops that task's kept record, which moves the stamp.
   */
  private readonly keptLists = new Map<string, { stamp: number; ids: string[] }>();
  /** Each answer `keptUntilWrite` kept, at the kept copy's stamp before it was read. */
  private readonly keptAnswers = new Map<string, { stamp: number; answer: unknown }>();
  private projection:
    | {
        records: ProjectedRecords;
        lists: Map<string, TaskRecord[]>;
        coverage: Map<string, TaskCoverageFields | undefined>;
        /** `hostRaised` of tasks read ahead (`primeHostRaised`). */
        raised: Map<string, boolean>;
        /** Each task's references (`TaskReferenceStore.list`). */
        references: Map<string, TaskReference[]>;
        /** The kept copy was found current once in this projection (`keeping`). */
        current?: boolean;
      }
    | undefined;

  /** A synchronous derived view composes each task once, including nested readers. */
  readProjection<T>(read: () => T, known: readonly TaskRecord[] | HeldRecords = []): T {
    const outer = this.projection;
    this.projection ??= {
      records: new ProjectedRecords(),
      lists: new Map(),
      coverage: new Map(),
      raised: new Map(),
      references: new Map(),
    };
    try {
      // The board's row-cache owner already has these current records.
      // Prefer a row this projection read itself when one is present.
      if ("get" in known) this.projection.records.hold(known);
      else
        for (const record of known)
          if (!this.projection.records.has(record.id))
            this.projection.records.set(record.id, record);
      return read();
    } finally {
      if (!outer) this.projection = undefined;
    }
  }

  /** Writes see their own current rows, and invalidate any surrounding projection even on rollback. */
  writeOutsideProjection<T>(write: () => T): T {
    const projection = this.projection;
    this.projection = undefined;
    try {
      return write();
    } finally {
      projection?.records.clear();
      projection?.lists.clear();
      projection?.coverage.clear();
      projection?.raised.clear();
      projection?.references.clear();
      if (projection) projection.current = false;
      this.projection = projection;
    }
  }
  /** Read here so a record's shape carries them; written only by TaskService. */
  readonly references: TaskReferenceStore;
  /** A task's running work (INF-1296 piece 3); a record reads it in its own fields. */
  readonly execution: TaskExecutionStore;
  /** A task's policy inputs (INF-1296 piece 3); a record's shape reads them. */
  readonly policies: TaskPolicyStore;
  /** A task's change evidence and permissions (INF-1296 piece 4); a record's delivery reads them. */
  readonly delivery: TaskDeliveryStore;
  /** The change a task carries (INF-1868 piece 1), projected from its record on every write that can move it. */
  readonly changes: ChangeStore;
  readonly specifications: TaskSpecificationStore;
  readonly shapes: TaskOwnedShapeStore;
  /** The tags a task carries (docs/task-tags.md); written only by TaskService. */
  readonly tags: TaskTagStore;
  /** The markers a task carries (docs/task-record.md, "A task's markers"); written only by TaskService. */
  readonly markers: TaskMarkerStore;
  /** Each finished task's time totals (docs/task-record.md); written only by TaskService. */
  readonly times: TaskTimeStore;

  /**
   * This connection's built records kept between reads (keptTaskRecords.ts).
   * Only a store built with `keep`, the task writer's, serves and fills it;
   * the writer drops what each committed change names.
   */
  private readonly kept: KeptTaskRecords;
  private readonly serves: boolean;
  /** Deep-freeze each record this store keeps (strict mode). */
  private readonly freeze: boolean;

  constructor(
    private readonly db: AppDatabase,
    options: { keep?: boolean; freeze?: boolean } = {},
  ) {
    this.kept = KeptTaskRecords.of(db);
    this.serves = options.keep ?? false;
    this.freeze = options.freeze ?? false;
    this.tags = new TaskTagStore(db);
    this.markers = new TaskMarkerStore(db);
    this.times = new TaskTimeStore(db);
    this.specifications = new TaskSpecificationStore(db);
    this.shapes = new TaskOwnedShapeStore(db);
    this.references = new TaskReferenceStore(db, () => this.projection?.references);
    this.execution = new TaskExecutionStore(db);
    this.policies = new TaskPolicyStore(db);
    this.delivery = new TaskDeliveryStore(db);
    this.changes = new ChangeStore(db);
  }

  /**
   * The kept copy when this store may serve and keep records now
   * (`KeptTaskRecords.current`), asked once per synchronous projection:
   * another process's commit between two of its statements is seen at the
   * next projection's check, as the projection already holds what it read.
   */
  private keeping(): KeptTaskRecords | undefined {
    if (!this.serves || this.db.inTransaction) return undefined;
    if (this.projection?.current) return this.kept;
    if (!this.kept.current()) return undefined;
    if (this.projection) this.projection.current = true;
    return this.kept;
  }

  private keep(record: TaskRecord): TaskRecord {
    return this.kept.keep(record, this.freeze);
  }

  /**
   * What `read` answers, kept under `key` until any task's write or another
   * connection's commit (`KeptTaskRecords.stamp`), and read afresh inside a
   * transaction. Only for an answer drawn from task records and
   * stays (`TaskExecutionStore.setStayState`), since no other change moves the stamp.
   */
  keptUntilWrite<T>(key: string, read: () => T): T {
    const kept = this.keeping();
    if (!kept) return read();
    const stamp = kept.stamp();
    const held = this.keptAnswers.get(key);
    if (held?.stamp === stamp) return held.answer as T;
    const answer = read();
    // At the stamp before the read: a commit seen during it leaves this answer already old.
    this.keptAnswers.set(key, { stamp, answer });
    return answer;
  }

  /** Drops these tasks' kept records: a committed write named them. */
  forget(ids: Iterable<string>): void {
    this.kept.forget(ids);
  }

  /** Drops every kept record: the record was reset or written past the task writer. */
  forgetAll(): void {
    this.kept.forgetAll();
  }

  /** Writes the change this task's record now describes, once its saved row says so. */
  private projectChange(id: string, events?: TaskPatch["merges"], importing = false): void {
    if (!this.changes.exists()) return;
    const saved = this.get(id);
    if (saved) this.changes.project(saved, events, importing);
  }

  /** Older migration fixtures still read the schema they were written against. */
  private readTable(): "task_records" | "tasks" {
    return this.specifications.exists() ? "task_records" : "tasks";
  }

  private record(row: Row): TaskRecord {
    const known = this.projection?.records.get(row.id);
    if (known) return known;
    const kept = this.keeping();
    const held = kept?.get(row.id);
    if (held) {
      this.projection?.records.set(row.id, held);
      return held;
    }
    const record = fromRow(row);
    const result = composed(
      record,
      record.shape ? this.references.list(record.id) : undefined,
      record.shape ? this.policies.get(record.id) : undefined,
      this.execution.exists() ? this.execution.get(record.id) : undefined,
      this.delivery.exists()
        ? {
            evidence: this.delivery.evidence(record.id),
            permissions: this.delivery.permissions(record.id),
          }
        : undefined,
    );
    const receipt = this.changes.receiptsFor([row.id]).get(row.id);
    if (receipt) result.changeReceipt = receipt;
    const shared = kept ? this.keep(result) : result;
    this.projection?.records.set(row.id, shared);
    return shared;
  }

  /**
   * These rows' records in the rows' order: the projection's or the kept
   * copy's where they hold one, the rest built together.
   */
  private read(rows: Row[]): TaskRecord[] {
    const kept = this.keeping();
    if (!kept) return this.build(rows);
    const held = new Map<string, TaskRecord>();
    for (const row of rows) {
      const record = this.projection?.records.get(row.id) ?? kept.get(row.id);
      if (record) held.set(row.id, record);
    }
    const built = this.build(
      rows.filter((row) => !held.has(row.id) && !this.projection?.records.has(row.id)),
      kept,
    );
    for (const record of built) held.set(record.id, record);
    return rows.flatMap((row) => held.get(row.id) ?? []);
  }

  /**
   * These ids' records in the ids' order, an unknown id read as nothing: the
   * projection's or the kept copy's where they hold one, the rest built in
   * one read of their rows.
   */
  private readIds(ids: readonly string[], kept: KeptTaskRecords): TaskRecord[] {
    const held = new Map<string, TaskRecord>();
    const missing: string[] = [];
    for (const id of ids) {
      const record = this.projection?.records.get(id) ?? kept.get(id);
      if (record) held.set(id, record);
      else missing.push(id);
    }
    if (missing.length > 0) {
      const rows = prepared(this.db, recordsOfTasks(this.readTable())).all(
        JSON.stringify(missing),
      ) as Row[];
      for (const record of this.build(rows, kept)) held.set(record.id, record);
    }
    return ids.flatMap((id) => held.get(id) ?? []);
  }

  private build(rows: Row[], kept?: KeptTaskRecords): TaskRecord[] {
    const records = rows.filter((row) => !this.projection?.records.has(row.id)).map(fromRow);
    const shaped = records.filter((record) => record.shape).map((record) => record.id);
    const references = this.references.listFor(shaped);
    const policies = this.policies.listFor(shaped);
    const executing = this.execution.exists();
    const execution = this.execution.listFor(executing ? records.map((record) => record.id) : []);
    const delivering = this.delivery.exists();
    const delivery = this.delivery.listFor(delivering ? records.map((record) => record.id) : []);
    const receipts = this.changes.receiptsFor(records.map((record) => record.id));
    const composedRecords = records.map((record) => {
      const result = composed(
        record,
        references.get(record.id),
        policies.get(record.id),
        executing ? (execution.get(record.id) ?? NO_EXECUTION) : undefined,
        delivering
          ? {
              evidence: delivery.evidence.get(record.id),
              permissions: delivery.permissions.get(record.id),
            }
          : undefined,
      );
      const receipt = receipts.get(record.id);
      if (receipt) result.changeReceipt = receipt;
      return kept ? this.keep(result) : result;
    });
    if (!this.projection) return composedRecords;
    for (const record of composedRecords) this.projection.records.set(record.id, record);
    return rows.flatMap((row) => {
      const record = this.projection?.records.get(row.id);
      return record ? [record] : [];
    });
  }

  /**
   * A shape write never changes a relationship (INF-1296 piece 2): those go
   * through TaskService's checked relationship operations. A shape that names
   * one other than the record's is a writer's mistake, refused before it
   * writes; one that leaves it out leaves the relationship standing.
   */
  private assertReferencesKept(id: string, shape: WorkShape | null | undefined): void {
    if (!shape) return;
    const stored = new Map(
      this.references.list(id).map((reference) => [reference.kind, reference.ref]),
    );
    for (const kind of TASK_REFERENCE_KINDS) {
      const named = shape[REFERENCE_SHAPE_FIELDS[kind]];
      if (typeof named !== "string" || !named.trim() || named === stored.get(kind)) continue;
      throw new Error(
        `${REFERENCE_SHAPE_FIELDS[kind]} is the task's ${kind} relationship; set it through TaskService, not the shape.`,
      );
    }
  }

  /** Column names as this database has them. Migration tests seed on an older schema. */
  private columns(): Set<string> {
    this.taskColumns ??= new Set(
      (this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map(
        (column) => column.name,
      ),
    );
    return this.taskColumns;
  }

  /**
   * Tasks left mid-turn by a previous process are interrupted, not silently
   * resurrected. Open rows are untouched: waiting survives a restart. A turn
   * on a computer that runs work went on without this process, so its row
   * is left as it was until that computer says where the turn is.
   */
  interruptLeftRunning(now: number): void {
    const here = this.execution.exists()
      ? " AND id NOT IN (SELECT task_id FROM task_execution WHERE device_id IS NOT NULL)"
      : this.columns().has("device_id")
        ? " AND device_id IS NULL"
        : "";
    this.db
      .prepare(
        `UPDATE tasks SET activity = 'interrupted', updated_at = ? WHERE status = 'active' AND activity IN ('running', 'starting')${here}`,
      )
      .run(now);
    this.forgetAll();
  }

  insert(record: TaskRecord): void {
    this.db.transaction(() => this.insertRows(record))();
  }

  private insertRows(record: TaskRecord): void {
    this.assertReferencesKept(record.id, record.shape);
    const filing = this.columns().has("test_path");
    // The running work and the policy inputs have rows of their own once
    // their tables exist (INF-1296 piece 3); before, the row holds them.
    const executing = this.execution.exists();
    const { shape, row: policies } = this.policies.exists()
      ? splitPolicies(record.shape)
      : { shape: record.shape, row: null };
    const { delivery, turn } = executing
      ? splitTurn(record.delivery)
      : { delivery: record.delivery, turn: null };
    const kept = executing ? NO_EXECUTION : record;
    // The change evidence and permissions have rows of their own once their
    // tables exist (INF-1296 piece 4); the column keeps the history.
    const delivering = this.delivery.exists();
    const history = delivering && delivery ? splitDelivery(delivery).history : delivery;
    if (this.specifications.exists()) {
      const values = {
        id: record.id,
        key: record.key,
        seq: record.seq,
        project_id: record.projectId,
        parent_id: record.parentId,
        kind: record.kind,
        title: record.title,
        repo_id: record.repoId,
        repo_dir: record.repoDir,
        worktree_dir: record.worktreeDir,
        branch: record.branch,
        difficulty: record.difficulty,
        gate_kind: record.gate?.kind ?? null,
        gate_ref: record.gate?.ref ?? null,
        gate_until: record.gate?.until ?? null,
        gate_reason: record.gate?.reason ?? null,
        status: record.status,
        activity: record.activity,
        closed_reason: record.closedReason,
        priority: record.priority,
        start_policy: record.startPolicy,
        workspace_state: record.workspaceState,
        outcome: record.outcome,
        outcome_summary: record.outcomeSummary,
        assignee: record.assignee,
        model: record.model,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        started_at: record.startedAt,
        closed_at: record.closedAt,
        test_path: record.testPath ?? null,
        captain_opened_at: record.captainOpenedAt ?? null,
        verdict: record.verdict ?? null,
        // The pin rides an imported task's line (INF-3127); a record from
        // before its column keeps the row unpinned.
        ...(this.columns().has("pinned_at") ? { pinned_at: record.pinnedAt ?? null } : {}),
        ...(this.columns().has("short_title") ? { short_title: record.shortTitle ?? null } : {}),
        ...(this.columns().has("gate_cause") ? { gate_cause: record.gate?.cause ?? null } : {}),
        ...(this.columns().has("gate_update_json")
          ? { gate_update_json: updateJson(record.gate) }
          : {}),
      };
      const fields = Object.keys(values);
      this.db
        .prepare(
          `INSERT INTO tasks (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`,
        )
        .run(...Object.values(values));
      this.specifications.revise(record.id, {
        goal: record.goal,
        prompt: record.prompt,
        intent: record.intent,
      });
      this.shapes.replace(record.id, shape ? JSON.parse(shapeJson(shape)!) : null);
      this.db
        .prepare("INSERT INTO task_record_history (task_id, delivery_json) VALUES (?, ?)")
        .run(record.id, history ? JSON.stringify(history) : null);
    } else {
      this.db
        .prepare(
          `INSERT INTO tasks (
           id, key, seq, project_id, parent_id, kind, title, goal, intent_json, prompt,
           repo_id, repo_dir, worktree_dir, branch, session_file, account_id, difficulty, shape_json,
           gate_kind, gate_ref, gate_until, gate_reason, status, activity, closed_reason,
           priority, start_policy, workspace_state, outcome, outcome_summary, delivery_json,
           pending_settle_json, assignee, model, created_at, updated_at, started_at, closed_at,
           idle_since, recovery_rung, recovery_count, recovery_at${filing ? ",\n           test_path, captain_opened_at, verdict" : ""}
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?${filing ? ",\n           ?, ?, ?" : ""}
         )`,
        )
        .run(
          record.id,
          record.key,
          record.seq,
          record.projectId,
          record.parentId,
          record.kind,
          record.title,
          record.goal,
          record.intent ? JSON.stringify(record.intent) : null,
          record.prompt,
          record.repoId,
          record.repoDir,
          record.worktreeDir,
          record.branch,
          kept.sessionFile,
          kept.accountId,
          record.difficulty,
          shapeJson(shape),
          record.gate?.kind ?? null,
          record.gate?.ref ?? null,
          record.gate?.until ?? null,
          record.gate?.reason ?? null,
          record.status,
          record.activity,
          record.closedReason,
          record.priority,
          record.startPolicy,
          record.workspaceState,
          record.outcome,
          record.outcomeSummary,
          history ? JSON.stringify(history) : null,
          !delivering && record.pendingSettle ? JSON.stringify(record.pendingSettle) : null,
          record.assignee,
          record.model,
          record.createdAt,
          record.updatedAt,
          record.startedAt,
          record.closedAt,
          kept.idleSince ?? null,
          kept.recoveryRung ?? 0,
          kept.recoveryCount ?? 0,
          kept.recoveryAt ?? null,
          ...(filing
            ? [record.testPath ?? null, record.captainOpenedAt ?? null, record.verdict ?? null]
            : []),
        );
    }
    if (policies) this.policies.set(record.id, policies);
    if (delivering) {
      this.delivery.setDelivery(record.id, delivery);
      if (record.pendingSettle) this.delivery.setPendingSettle(record.id, record.pendingSettle);
    }
    if (executing) {
      const running: Partial<TaskExecution> = {
        ...(record.sessionFile ? { sessionFile: record.sessionFile } : {}),
        ...(record.accountId ? { accountId: record.accountId } : {}),
        ...(record.idleSince != null ? { idleSince: record.idleSince } : {}),
        ...(record.recoveryRung ? { recoveryRung: record.recoveryRung } : {}),
        ...(record.recoveryCount ? { recoveryCount: record.recoveryCount } : {}),
        ...(record.recoveryAt != null ? { recoveryAt: record.recoveryAt } : {}),
        ...(record.placement
          ? { placement: record.placement, deviceId: record.placement.snapshot.computerId }
          : {}),
        ...(turn ? { turn } : {}),
      };
      this.execution.update(record.id, running);
    } else if (record.placement && this.columns().has("placement_json"))
      this.update(record.id, {
        placement: record.placement,
        deviceId: record.placement.snapshot.computerId,
      });
    this.projectChange(record.id, [], true);
  }

  openByTestPath(testPath: string): TaskRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM ${this.readTable()} WHERE test_path = ? AND status IN ('open', 'active') ORDER BY created_at, seq LIMIT 1`,
      )
      .get(testPath) as Row | undefined;
    return row ? this.record(row) : undefined;
  }

  /** Apply a patch; only the named fields change, the task's own records with its row. */
  update(id: string, patch: TaskPatch): void {
    this.db.transaction(() => this.updateRows(id, patch))();
  }

  private updateRows(id: string, patch: TaskPatch): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    // The running work goes to its own row once the table exists (INF-1296 piece 3).
    const executing = this.execution.exists();
    const running: Partial<TaskExecution> = {};
    for (const [field, column] of Object.entries(PATCH_COLUMNS) as [PatchField, string][]) {
      if (!(field in patch)) continue;
      if (this.specifications.exists() && (field === "goal" || field === "prompt")) continue;
      if (executing && field in EXECUTION_COLUMNS) {
        (running as Record<string, unknown>)[field] = patch[field] ?? null;
        continue;
      }
      sets.push(`${column} = ?`);
      values.push(patch[field] ?? null);
    }
    if (
      this.specifications.exists() &&
      ("goal" in patch || "prompt" in patch || "intent" in patch)
    ) {
      this.specifications.revise(id, {
        ...("goal" in patch ? { goal: patch.goal ?? null } : {}),
        ...("prompt" in patch ? { prompt: patch.prompt ?? "" } : {}),
        ...("intent" in patch ? { intent: patch.intent ?? null } : {}),
      });
    }
    if ("intent" in patch && !this.specifications.exists()) {
      sets.push("intent_json = ?");
      values.push(patch.intent ? JSON.stringify(patch.intent) : null);
    }
    if ("shape" in patch) {
      this.assertReferencesKept(id, patch.shape);
      // A shape names the policy inputs it is read with, so its write replaces them.
      const split = this.policies.exists()
        ? splitPolicies(patch.shape)
        : { shape: patch.shape ?? null, row: undefined };
      if (split.row !== undefined) this.policies.set(id, split.row);
      if (this.shapes.exists())
        this.shapes.replace(id, split.shape ? JSON.parse(shapeJson(split.shape)!) : null);
      else {
        sets.push("shape_json = ?");
        values.push(shapeJson(split.shape));
      }
    }
    if ("gate" in patch) {
      const gate = patch.gate ?? null;
      sets.push("gate_kind = ?", "gate_ref = ?", "gate_until = ?", "gate_reason = ?");
      values.push(gate?.kind ?? null, gate?.ref ?? null, gate?.until ?? null, gate?.reason ?? null);
      if (this.columns().has("gate_cause")) {
        sets.push("gate_cause = ?");
        values.push(gate?.cause ?? null);
      }
      if (this.columns().has("gate_update_json")) {
        sets.push("gate_update_json = ?");
        values.push(updateJson(gate));
      }
    }
    if ("delivery" in patch) {
      // A delivery names the current turn's declarations it is read with, so its write replaces them.
      // Each record is written again only when its saved value moves (INF-2220).
      const split = executing
        ? splitTurn(patch.delivery)
        : { delivery: patch.delivery ?? null, turn: undefined };
      if (split.turn !== undefined && this.turnMoves(id, split.turn)) running.turn = split.turn;
      // Its change evidence and permissions go to their own rows (INF-1296 piece 4).
      const history = this.delivery.exists()
        ? this.delivery.setDelivery(id, split.delivery)
        : split.delivery;
      const historyJson = history ? JSON.stringify(history) : null;
      if (this.specifications.exists()) {
        if (this.savedHistory(id) !== historyJson)
          prepared(
            this.db,
            `INSERT INTO task_record_history (task_id, delivery_json) VALUES (?, ?)
             ON CONFLICT(task_id) DO UPDATE SET delivery_json = excluded.delivery_json`,
          ).run(id, historyJson);
      } else {
        sets.push("delivery_json = ?");
        values.push(historyJson);
      }
    }
    if ("placement" in patch) {
      if (executing) running.placement = patch.placement ?? null;
      else {
        sets.push("placement_json = ?");
        values.push(patch.placement ? JSON.stringify(patch.placement) : null);
      }
    }
    if ("pendingSettle" in patch && this.delivery.exists()) {
      this.delivery.setPendingSettle(id, patch.pendingSettle ?? null);
    } else if ("pendingSettle" in patch) {
      sets.push("pending_settle_json = ?");
      values.push(patch.pendingSettle ? JSON.stringify(patch.pendingSettle) : null);
    }
    if (Object.keys(running).length > 0) this.execution.update(id, running);
    if (sets.length > 0) {
      values.push(id);
      this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    }
    // The change a task carries follows the facts that can move it (INF-1868 piece 1).
    if (CHANGE_PATCH_FIELDS.some((field) => field in patch)) this.projectChange(id, patch.merges);
  }

  /**
   * Whether saving this delivery would change any row it is saved in
   * (INF-2220): the turn's declarations, the history its column keeps, its
   * change evidence or its permissions. A write that moves none of them is
   * an exact no-op. A database from before those records is written whole,
   * as before.
   */
  deliveryMoves(id: string, delivery: TaskDelivery | null): boolean {
    if (!this.execution.exists() || !this.delivery.exists() || !this.specifications.exists())
      return true;
    const split = splitTurn(delivery);
    if (this.turnMoves(id, split.turn)) return true;
    const save = this.delivery.planDelivery(id, split.delivery);
    return (
      deliverySaveMoves(save) ||
      this.savedHistory(id) !== (save.history ? JSON.stringify(save.history) : null)
    );
  }

  /** Whether these declarations differ from the turn's saved ones, or the task has no execution row. */
  private turnMoves(id: string, turn: Record<string, unknown> | null): boolean {
    const saved = this.execution.turnJson(id);
    return saved === undefined || saved !== (turn ? JSON.stringify(turn) : null);
  }

  /** The history the delivery column keeps, exactly as saved; undefined with no history row. */
  private savedHistory(id: string): string | null | undefined {
    const row = prepared(
      this.db,
      "SELECT delivery_json FROM task_record_history WHERE task_id = ?",
    ).get(id) as { delivery_json: string | null } | undefined;
    return row ? row.delivery_json : undefined;
  }

  pendingPlacements(): TaskRecord[] {
    if (this.execution.exists()) return this.getMany(this.execution.pendingPlacementIds());
    return this.read(
      this.db
        .prepare(
          `SELECT * FROM ${this.readTable()} WHERE json_extract(placement_json, '$.reservation') = 'pending'`,
        )
        .all() as Row[],
    );
  }

  /** Existence does not compose specifications, delivery or execution records. */
  has(id: string): boolean {
    return prepared(this.db, "SELECT 1 FROM tasks WHERE id = ?").get(id) !== undefined;
  }

  get(id: string): TaskRecord | undefined {
    if (this.projection?.records.has(id)) return this.projection.records.get(id);
    const held = this.keeping()?.get(id);
    if (held) {
      this.projection?.records.set(id, held);
      return held;
    }
    const row = prepared(this.db, `SELECT * FROM ${this.readTable()} WHERE id = ?`).get(id) as
      | Row
      | undefined;
    const record = row ? this.record(row) : undefined;
    this.projection?.records.set(id, record);
    return record;
  }

  /**
   * Whether the host raised this task on another task's work
   * (`isHostRaisedShape`), from its shape column alone. The thread walk asks
   * it of each task with an origin, once per open message; composing the
   * whole record for it reads five more tables per task.
   */
  hostRaised(id: string): boolean {
    if (this.projection?.records.has(id))
      return isHostRaisedShape(this.projection.records.get(id)?.shape);
    const known = this.projection?.raised.get(id);
    if (known !== undefined) return known;
    // i18n-exempt: SQL, never shown to a person
    const row = prepared(this.db, `SELECT shape_json FROM ${this.readTable()} WHERE id = ?`).get(
      id,
    ) as Pick<Row, "shape_json"> | undefined;
    const raised = isHostRaisedShape(parseJson<WorkShape>(row?.shape_json ?? null));
    this.projection?.raised.set(id, raised);
    return raised;
  }

  /**
   * `hostRaised` of each of these tasks, read in one statement into the
   * current projection; outside a projection it reads nothing.
   */
  primeHostRaised(ids: readonly string[]): void {
    const projection = this.projection;
    if (!projection) return;
    const missing = ids.filter((id) => !projection.records.has(id) && !projection.raised.has(id));
    if (missing.length === 0) return;
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `SELECT id, shape_json FROM ${this.readTable()} WHERE id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(missing)) as Pick<Row, "id" | "shape_json">[];
    const shapes = new Map(rows.map((row) => [row.id, row.shape_json] as const));
    for (const id of missing)
      projection.raised.set(id, isHostRaisedShape(parseJson<WorkShape>(shapes.get(id) ?? null)));
  }

  /** Coverage needs only task-row facts, never shape, delivery or execution payloads. */
  coverageFields(id: string): TaskCoverageFields | undefined {
    if (this.projection?.records.has(id)) return this.projection.records.get(id);
    if (this.projection?.coverage.has(id)) return this.projection.coverage.get(id);
    const row = prepared(
      this.db,
      `SELECT id, key, title, status, closed_reason, created_at, started_at FROM tasks WHERE id = ?`,
    ).get(id) as CoverageRow | undefined;
    const fields = row ? coverageOf(row) : undefined;
    this.projection?.coverage.set(id, fields);
    return fields;
  }

  primeCoverageRow(row: CoverageRow): void {
    const projection = this.projection;
    if (projection && !projection.records.has(row.id) && !projection.coverage.has(row.id))
      projection.coverage.set(row.id, coverageOf(row));
  }

  /**
   * The coverage fields of each of these tasks, read in one statement into
   * the current projection, where `coverageFields` finds them; outside a
   * projection it reads nothing.
   */
  primeCoverageFields(ids: readonly string[]): void {
    const projection = this.projection;
    if (!projection) return;
    const missing = ids.filter((id) => !projection.records.has(id) && !projection.coverage.has(id));
    if (missing.length === 0) return;
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `SELECT id, key, title, status, closed_reason, created_at, started_at FROM tasks
       WHERE id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(missing)) as CoverageRow[];
    const byId = new Map(rows.map((row) => [row.id, coverageOf(row)] as const));
    for (const id of missing) projection.coverage.set(id, byId.get(id));
  }

  /** `childIds` of each of these parents in one read. */
  childIdsOf(parentIds: readonly string[]): Map<string, string[]> {
    const byParent = new Map<string, Pick<Row, "id" | "created_at" | "seq">[]>(
      parentIds.map((id) => [id, []]),
    );
    if (parentIds.length === 0) return new Map();
    // The rows come in the order `childIds` reads one parent's, so ties on
    // time and sequence sort the same.
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      "SELECT parent_id, id, created_at, seq FROM tasks WHERE parent_id IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    ).all(JSON.stringify(parentIds)) as (Pick<Row, "id" | "created_at" | "seq"> & {
      parent_id: string;
    })[];
    for (const row of rows) byParent.get(row.parent_id)?.push(row);
    return new Map([...byParent].map(([id, children]) => [id, childOrder(children)]));
  }

  /** Direct child identities in the same order as listChildren, without their payloads. */
  childIds(parentId: string): string[] {
    const rows = prepared(this.db, "SELECT id, created_at, seq FROM tasks WHERE parent_id = ?").all(
      parentId,
    ) as Pick<Row, "id" | "created_at" | "seq">[];
    return childOrder(rows);
  }

  /** A card's walk resolves every reference saved by key here, on each snapshot (INF-4464). */
  byKey(key: string): TaskRecord | undefined {
    const row = prepared(this.db, `SELECT * FROM ${this.readTable()} WHERE key = ?`).get(
      key.toUpperCase(),
    ) as Row | undefined;
    return row ? this.record(row) : undefined;
  }

  list(): TaskRecord[] {
    return oldestFirst(
      this.read(prepared(this.db, `SELECT * FROM ${this.readTable()}`).all() as Row[]),
    );
  }

  pendingQueueRemovals(): TaskRecord[] {
    return this.delivery.queueRemovalTaskIds().flatMap((id) => this.get(id) ?? []);
  }

  unresolvedMergeSends(): TaskRecord[] {
    return this.delivery.unresolvedSendTaskIds().flatMap((id) => this.get(id) ?? []);
  }

  liveIdsOn(deviceId: string): string[] {
    // Start with this computer even when other computers have many more live tasks.
    // i18n-exempt: Both schema versions supply SQL to SQLite, never text for a person.
    const sql = this.execution.exists()
      ? `SELECT t.id FROM task_execution x ${indexedBy(this.db, "task_execution_device")}
         CROSS JOIN tasks t ${indexedBy(this.db, "tasks_live_id")} ON t.id = x.task_id
         WHERE x.device_id = ? AND t.status IN ('open', 'active') ORDER BY t.created_at, t.seq`
      : `SELECT id FROM tasks WHERE device_id = ? AND status IN ('open', 'active') ORDER BY created_at, seq`;
    return prepared(this.db, sql).pluck().all(deviceId) as string[];
  }

  listByStatus(...statuses: TaskStatus[]): TaskRecord[] {
    if (statuses.length === 0) return [];
    const key = JSON.stringify(statuses);
    const known = this.projection?.lists.get(key);
    if (known) return known;
    const marks = statuses.map(() => "?").join(", ");
    const kept = this.keeping();
    const held = kept ? this.keptLists.get(key) : undefined;
    if (kept && held?.stamp === kept.stamp()) {
      const records = this.readIds(held.ids, kept);
      this.projection?.lists.set(key, records);
      return [...records];
    }
    const records = oldestFirst(
      kept
        ? this.readIds(
            // i18n-exempt: SQL, never shown to a person
            prepared(this.db, `SELECT id FROM tasks WHERE status IN (${marks})`)
              .pluck()
              .all(...statuses) as string[],
            kept,
          )
        : this.read(
            prepared(this.db, `SELECT * FROM ${this.readTable()} WHERE status IN (${marks})`).all(
              ...statuses,
            ) as Row[],
          ),
    );
    // Kept only from a read the kept copy served, at the stamp it stood at.
    if (kept)
      this.keptLists.set(key, { stamp: kept.stamp(), ids: records.map((record) => record.id) });
    this.projection?.lists.set(key, records);
    return records;
  }

  /**
   * The ids of the live set and of every row closed at or after `since`,
   * oldest first: what the board shows, without the closed rows before it
   * (a long record is mostly those). Only the ids, so the board reads the
   * rows themselves a page per turn (`rebuildParts`): on a long record's
   * week they are thousands of rows and tens of megabytes of saved words,
   * too much for one turn of the main thread.
   */
  liveOrClosedSinceIds(since: number): string[] {
    const rows = prepared(this.db, LIVE_OR_CLOSED_SINCE).all(since) as Pick<
      Row,
      "id" | "created_at" | "seq"
    >[];
    return rows
      .sort((a, b) => a.created_at - b.created_at || (a.seq ?? 0) - (b.seq ?? 0))
      .map((row) => row.id);
  }

  /** The pinned rows (INF-3127), whatever their state or age: the board lists every one. */
  listPinned(): TaskRecord[] {
    const rows = prepared(
      this.db,
      `SELECT * FROM ${this.readTable()} WHERE pinned_at IS NOT NULL`,
    ).all() as Row[];
    return oldestFirst(this.read(rows));
  }

  /**
   * Each closed row's retention fields whose close falls in `[from, upTo]`
   * (either bound left out reaches the end), sought through the index that
   * covers them (`tasks_status_reads`) without composing a record: a close's pass reads
   * only the closes since the last pass, never the whole record (INF-3032).
   */
  listClosedRetentionFields(from: number | null, upTo: number | null): TaskRetentionFields[] {
    const bounds = [
      ...(from === null ? [] : [["t.closed_at >= ?", from] as const]),
      ...(upTo === null ? [] : [["t.closed_at <= ?", upTo] as const]),
    ];
    const where = bounds.map(([clause]) => clause).join(" AND ") || "t.closed_at IS NOT NULL";
    // Read from the index that covers them, never the long rows (taskInvariants.ts).
    return this.retentionRows(`${where} AND ${EVERY_STATUS}`, ...bounds.map(([, value]) => value));
  }

  /** These tasks' retention fields, those that still exist, without composing a record. */
  retentionFields(ids: readonly string[]): TaskRetentionFields[] {
    if (ids.length === 0) return [];
    return this.retentionRows("t.id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
  }

  /**
   * The closed tasks on this computer whose working copy the record still
   * counts as present, sought through `tasks_workspace_present` without
   * composing a record or reading the rest of its history: a work
   * computer's contact asks at each roster read (INF-3040).
   */
  closedPresentOn(deviceId: string): string[] {
    const device = this.execution.exists()
      ? "(SELECT e.device_id FROM task_execution e WHERE e.task_id = t.id)"
      : "t.device_id";
    return prepared(
      this.db,
      `SELECT t.id FROM tasks t WHERE t.workspace_state = 'present'
         AND t.closed_at IS NOT NULL AND ${device} = ?`,
    )
      .pluck()
      .all(deviceId) as string[];
  }

  heldByLiveWork(): Set<string> {
    return new Set(this.retentionHolds().map(({ id }) => id));
  }

  /** Only the paths that protect these candidates, or all paths for a census. */
  retentionHolds(candidates?: readonly string[]): { id: string; holder: string | null }[] {
    return retentionHolds(this.db, this.specifications.exists(), candidates);
  }

  private retentionRows(where: string, ...params: unknown[]): TaskRetentionFields[] {
    // The computer lives on the execution row once that table exists.
    const device = this.execution.exists()
      ? "(SELECT e.device_id FROM task_execution e WHERE e.task_id = t.id)"
      : "t.device_id";
    const rows = prepared(
      this.db,
      `SELECT t.id, t.status, t.closed_at, ${device} AS device_id FROM tasks t WHERE ${where}`,
    ).all(...params) as Pick<Row, "id" | "status" | "closed_at" | "device_id">[];
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      closedAt: row.closed_at,
      deviceId: row.device_id ?? null,
    }));
  }

  /**
   * Every row holding a computer move, open or closed, oldest first, sought
   * through `task_placement_requests_computer_move` without reading the rows
   * that hold none: the ready sweep asks each minute, and a long record is
   * mostly closed rows (docs/testing.md, "The scale check").
   */
  listWithComputerMove(): TaskRecord[] {
    if (!this.shapes.exists()) return this.list().filter((record) => record.shape?.computer_move);
    const ids = prepared(
      this.db,
      "SELECT task_id FROM task_placement_requests WHERE json_type(value_json, '$.computer_move') = 'object'",
    )
      .pluck()
      .all() as string[];
    return this.getMany(ids);
  }

  /**
   * Closed plans whose plan card declared a chain that start_plan never
   * filed and whose first mate has not been told so (docs/task-graph.md, "An
   * approved plan's chain"): what the sweep's one reminder reads. It seeks
   * the unfiled chains through their own index (`UNFILED_CHAIN`), so it never
   * reads a finished task that holds none, and composes only the rows it finds.
   */
  listUnfiledPlans(): TaskRecord[] {
    if (!this.delivery.exists())
      return this.list().filter((record) => {
        const chain = record.delivery?.requiredActionOffer?.chain;
        return record.status === "done" && chain && !chain.filed && chain.remindedAt === undefined;
      });
    const ids = prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `SELECT p.task_id FROM task_permissions p ${indexedBy(this.db, "task_permissions_unfiled_chain")}
       JOIN tasks t ON t.id = p.task_id
       WHERE (${UNFILED_CHAIN}) = 1 AND t.status = 'done'`,
    )
      .pluck()
      .all() as string[];
    return this.getMany(ids);
  }

  /**
   * Which of these tasks closed done with a plan card that declared parts
   * (docs/task-graph.md, "A wait on a later plan"): tested in SQL on the
   * required-action offer, so a waiter's other closed waits are never
   * composed, as `TaskGraph.blocksIn` keeps them uncomposed. The CROSS JOIN
   * keeps the named ids leading: with no statistics SQLite otherwise reads
   * every finished task by status and looks each one up in the list.
   */
  donePlansWithParts(ids: readonly string[]): string[] {
    if (ids.length === 0) return [];
    if (!this.delivery.exists())
      return this.getAmong(ids, ["done"])
        .filter((record) => (record.delivery?.requiredActionOffer?.chain?.parts.length ?? 0) > 0)
        .map((record) => record.id);
    return prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `SELECT p.task_id FROM task_permissions p CROSS JOIN tasks t ON t.id = p.task_id
       WHERE p.task_id IN (SELECT value FROM json_each(?)) AND t.status = 'done'
         AND p.required_action_offer_json IS NOT NULL
         AND json_valid(p.required_action_offer_json)
         AND json_type(p.required_action_offer_json, '$.chain.parts') = 'array'
         AND json_array_length(p.required_action_offer_json, '$.chain.parts') > 0`,
    )
      .pluck()
      .all(JSON.stringify(ids)) as string[];
  }

  /**
   * The rows, open or closed and oldest first, whose required-action record
   * holds a requirement from this source task or for one of these shared
   * actions: what a merged close's required-action step matches against
   * (`activateRequiredActions`). It walks only the partial
   * `task_permissions_captain_action` index, the rows that hold such a
   * record, and composes only the matching ones, never every task (INF-4224
   * timed that read at 308-426 ms on a 7,847-task record).
   */
  listWithRequirementFrom(source: string, sharedIds: readonly string[]): TaskRecord[] {
    if (!this.delivery.exists())
      return this.list().filter((record) =>
        record.delivery?.captainAction?.requirements.some(
          (requirement) =>
            requirement.source === source ||
            (requirement.action.sharedId !== undefined &&
              sharedIds.includes(requirement.action.sharedId)),
        ),
      );
    const ids = prepared(
      this.db,
      `SELECT p.task_id FROM task_permissions p
       WHERE p.captain_action_json IS NOT NULL AND EXISTS (
         SELECT 1 FROM json_each(
           CASE WHEN json_valid(p.captain_action_json) THEN p.captain_action_json ELSE '{}' END,
           '$.requirements'
         ) r
         WHERE json_extract(r.value, '$.source') = ?
           OR json_extract(r.value, '$.action.sharedId') IN (SELECT value FROM json_each(?))
       )`,
    )
      .pluck()
      .all(source, JSON.stringify(sharedIds)) as string[];
    return this.getMany(ids);
  }

  /** Recorded overrides on this computer, without composing task records or their history.
   * Closed tasks remain eligible: their declared process groups can still be alive.
   * CROSS JOIN keeps the sparse override index first, not a walk of execution history.
   */
  passingOverridesForComputer(computerId: string, kind: OverridableHold): string[] {
    const rows = prepared(
      this.db,
      `SELECT p.task_id, p.override_json, d.head_sha
       FROM task_permissions p
       CROSS JOIN task_execution e ON e.task_id = p.task_id
       LEFT JOIN task_delivery_evidence d ON d.task_id = p.task_id
       WHERE p.override_json IS NOT NULL AND e.device_id = ?`,
    ).all(computerId) as { task_id: string; override_json: string; head_sha: string | null }[];
    return rows
      .filter((row) =>
        overridePasses(
          { override: parseJson<HoldOverride>(row.override_json) ?? undefined },
          kind,
          row.head_sha ?? undefined,
        ),
      )
      .map((row) => row.task_id);
  }

  /**
   * Where each crewmate turn runs now: one entry per active task starting or
   * running a turn, its device id, or null on this computer. Read without
   * composing a record, as staying awake reads it after every task write
   * (`startHomeAwake`).
   */
  workingDevices(): (string | null)[] {
    if (!this.execution.exists())
      return this.listByStatus("active")
        .filter((record) => record.activity === "starting" || record.activity === "running")
        .map((record) => record.deviceId ?? null);
    return prepared(
      this.db,
      // i18n-exempt: a query, not words
      `SELECT x.device_id FROM tasks t LEFT JOIN task_execution x ON x.task_id = t.id
       WHERE t.status = 'active' AND t.activity IN ('starting', 'running')`,
    )
      .pluck()
      .all() as (string | null)[];
  }

  /**
   * How many active rows each computer that runs work holds, by its device
   * id, read from `task_execution` without composing a record: Settings ->
   * Devices counts them again after each turn that wrote a task (`Computers`).
   * CROSS JOIN keeps the status index first, never a walk of execution rows.
   */
  countActiveByDevice(): Map<string, number> {
    const devices = this.execution.exists()
      ? (prepared(
          this.db,
          `SELECT x.device_id FROM tasks t CROSS JOIN task_execution x ON x.task_id = t.id
           WHERE t.status = 'active' AND x.device_id IS NOT NULL`,
        )
          .pluck()
          .all() as string[])
      : this.listByStatus("active").flatMap((record) => record.deviceId ?? []);
    const counts = new Map<string, number>();
    for (const device of devices) counts.set(device, (counts.get(device) ?? 0) + 1);
    return counts;
  }

  /**
   * How many active independent reviews each computer holds, by its id,
   * counted without composing task records: a review follows its builder
   * and never moves on its own (docs/devices.md, "Joined again").
   */
  countActiveReviewsByDevice(): Map<string, number> {
    // The shape's routing fields, kind among them, live in their own table once it exists.
    const kind = this.specifications.exists()
      ? // i18n-exempt: a SQL fragment, read by the database and never by a person
        "(SELECT r.value_json FROM task_routing_requests r WHERE r.task_id = t.id)"
      : "t.shape_json";
    const devices = this.execution.exists()
      ? (prepared(
          this.db,
          // i18n-exempt: a SQL statement, read by the database and never by a person
          `SELECT x.device_id FROM tasks t CROSS JOIN task_execution x ON x.task_id = t.id
           WHERE t.status = 'active' AND x.device_id IS NOT NULL
             AND json_extract(${kind}, '$.kind') = 'review'`,
        )
          .pluck()
          .all() as string[])
      : this.listByStatus("active").flatMap((record) =>
          record.shape?.kind === "review" ? (record.deviceId ?? []) : [],
        );
    const counts = new Map<string, number>();
    for (const device of devices) counts.set(device, (counts.get(device) ?? 0) + 1);
    return counts;
  }

  /** Whether any row holds this status, answered without reading or composing one. */
  hasStatus(status: TaskStatus): boolean {
    return (
      prepared(this.db, "SELECT 1 FROM tasks WHERE status = ? LIMIT 1").get(status) !== undefined
    );
  }

  /**
   * The id of the project's task other than `exceptId` that saved this
   * branch, a closed one included, answered without composing a row.
   */
  savedBranch(repoId: string | null, branch: string, exceptId: string): string | undefined {
    return prepared(
      this.db,
      "SELECT id FROM tasks WHERE branch = ? AND repo_id IS ? AND id <> ? LIMIT 1",
    )
      .pluck()
      .get(branch, repoId, exceptId) as string | undefined;
  }

  /** Whether any row is of this kind, answered without reading or composing one. */
  hasKind(kind: TaskKind): boolean {
    return prepared(this.db, "SELECT 1 FROM tasks WHERE kind = ? LIMIT 1").get(kind) !== undefined;
  }

  /**
   * Whether a row closed done that is not an `operation`, a `question`
   * counting only when a message of the captain's is attached to it,
   * answered without reading or composing one (`TaskService.hasFinishedTask`).
   */
  hasFinishedTask(): boolean {
    return (
      prepared(
        this.db,
        `SELECT 1 FROM tasks t
         WHERE t.status = 'done' AND t.kind <> 'operation'
           AND (t.kind <> 'question'
             OR EXISTS (SELECT 1 FROM captain_asks a WHERE a.task_id = t.id))
         LIMIT 1`,
      ).get() !== undefined
    );
  }

  /**
   * How many `work` rows a crewmate started closed done, counted up to
   * `upTo` without reading them (`TaskService.finishedCrewmates`).
   */
  countFinishedCrewmates(upTo: number): number {
    const row = prepared(
      this.db,
      `SELECT COUNT(*) AS n FROM (
         SELECT 1 FROM tasks
         WHERE kind = 'work' AND status = 'done' AND started_at IS NOT NULL
         LIMIT ?
       )`,
    ).get(upTo) as { n: number };
    return row.n;
  }

  count(status: TaskStatus, kind: TaskKind): number {
    const row = prepared(
      this.db,
      "SELECT COUNT(*) AS n FROM tasks WHERE status = ? AND kind = ?",
    ).get(status, kind) as { n: number };
    return row.n;
  }

  /** These rows, oldest first; an unknown id reads as nothing. */
  getMany(ids: readonly string[]): TaskRecord[] {
    if (ids.length === 0) return [];
    const kept = this.keeping();
    if (kept) return oldestFirst(this.readIds([...new Set(ids)], kept));
    const rows = prepared(this.db, recordsOfTasks(this.readTable())).all(
      JSON.stringify(ids),
    ) as Row[];
    return oldestFirst(this.read(rows));
  }

  /**
   * The rows whose keys are among these, sought through the key index and
   * upper-cased as `byKey` reads one, oldest first: the window's lookup of
   * the task keys it draws (`TaskProtocol.byKeys`).
   */
  getManyByKey(keys: readonly string[]): TaskRecord[] {
    if (keys.length === 0) return [];
    const rows = prepared(
      this.db,
      `SELECT * FROM ${this.readTable()} WHERE key IN (SELECT upper(value) FROM json_each(?))`,
    ).all(JSON.stringify(keys)) as Row[];
    return oldestFirst(this.read(rows));
  }

  /** Only active rows among these ids; graph readers keep their own edge order. */
  getActiveMany(ids: readonly string[]): TaskRecord[] {
    if (ids.length === 0) return [];
    const rows = prepared(
      this.db,
      `SELECT * FROM ${this.readTable()} WHERE id IN (SELECT value FROM json_each(?)) AND status = 'active'`,
    ).all(JSON.stringify(ids)) as Row[];
    return this.read(rows);
  }

  /**
   * The rows among these ids whose status is one of these, unordered; a row in
   * any other status is never composed (INF-2342). Inside a projection a row it
   * already holds answers by that row's status, as `get` would, and so do
   * the row facts it read (`primeCoverageFields`): a row they place in
   * another status, or a task they found missing, is not read again.
   */
  getAmong(ids: readonly string[], statuses: readonly TaskStatus[]): TaskRecord[] {
    const known = this.projection?.records;
    const fields = this.projection?.coverage;
    const kept = this.keeping();
    const holds = (id: string) => known?.has(id) || kept?.get(id) !== undefined;
    const among = (id: string) => {
      if (!fields?.has(id)) return true;
      const status = fields.get(id)?.status;
      return status !== undefined && statuses.includes(status);
    };
    const held = ids.filter(holds);
    const unread = ids.filter((id) => !holds(id) && among(id));
    const found = held.flatMap((id) => {
      const record = known?.has(id) ? known.get(id) : kept?.get(id);
      return record && statuses.includes(record.status) ? [record] : [];
    });
    if (unread.length === 0 || statuses.length === 0) return found;
    const rows = prepared(
      this.db,
      `SELECT * FROM ${this.readTable()} WHERE id IN (SELECT value FROM json_each(?)) AND status IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(unread), JSON.stringify(statuses)) as Row[];
    return [...found, ...this.read(rows)];
  }

  childCounts(parentIds: readonly string[]): Map<string, PartCounts> {
    return childCounts(this.db, parentIds);
  }

  treeCounts(parentIds: readonly string[]): Map<string, TreeCounts> {
    return treeCounts(this.db, parentIds);
  }

  programPartCounts(programId: string): { parts: number; open: number } {
    return programPartCounts(this.db, this.shapes.exists(), programId);
  }

  /**
   * The open tasks whose `merge_from` names this task by id or key, in any
   * parent: what a repository move checks so a task that combines it stays
   * beside it. It walks only `task_programs`, the rows that hold a program
   * or a combine, and composes only the matching ones.
   */
  listOpenCombining(id: string, key: string | null): TaskRecord[] {
    const names = key ? [id, key] : [id];
    if (!this.shapes.exists())
      return this.list().filter(
        (record) =>
          record.status === "open" &&
          (record.shape?.merge_from ?? []).some((ref) => names.includes(ref)),
      );
    const ids = prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `SELECT p.task_id FROM task_programs p JOIN tasks t ON t.id = p.task_id
       WHERE t.status = 'open' AND json_type(p.value_json, '$.merge_from') = 'array'
         AND EXISTS (SELECT 1 FROM json_each(p.value_json, '$.merge_from')
                     WHERE value IN (SELECT value FROM json_each(?)))`,
    )
      .pluck()
      .all(JSON.stringify(names)) as string[];
    return this.getMany(ids);
  }

  firstChildActivityAfter(parentId: string, since: number): number | undefined {
    return firstChildActivityAfter(this.db, this.readTable(), parentId, since);
  }

  closedParentsWithLiveChildren(): string[] {
    return closedParentsWithLiveChildren(this.db);
  }

  earliestDonePartStart(parentId: string): number | undefined {
    return earliestDonePartStart(this.db, this.readTable(), parentId);
  }

  latestBlockerClose(id: string): number | undefined {
    return latestBlockerClose(this.db, id);
  }

  /** Live children for review witnesses; closed children's payloads are not read. */
  listLiveChildren(parentId: string): TaskRecord[] {
    const key = `live-children:${parentId}`;
    const known = this.projection?.lists.get(key);
    if (known) return known;
    const kept = this.keeping();
    const records = oldestFirst(
      kept
        ? this.readIds(
            presentationRead(this.db, "tasks", parentId, "children", () =>
              prepared(
                this.db,
                // i18n-exempt: SQL, never shown to a person
                "SELECT id FROM tasks WHERE parent_id = ? AND status IN ('open', 'active')",
              )
                .pluck()
                .all(parentId),
            ) as string[],
            kept,
          )
        : this.read(
            prepared(
              this.db,
              `SELECT * FROM ${this.readTable()} WHERE parent_id = ? AND status IN ('open', 'active')`,
            ).all(parentId) as Row[],
          ),
    );
    this.projection?.lists.set(key, records);
    return records;
  }

  /**
   * Reads ahead, into the current projection, `listLiveChildren` of each of
   * these parents, in one read of their children's ids and one of the rows no
   * kept copy holds. Outside a projection it reads nothing.
   */
  primeLiveChildren(parentIds: readonly string[]): void {
    const projection = this.projection;
    if (!projection) return;
    const unread = parentIds.filter((id) => !projection.lists.has(`live-children:${id}`));
    if (unread.length === 0) return;
    const kept = this.keeping();
    const json = JSON.stringify(unread);
    const records = kept
      ? this.readIds(
          prepared(
            this.db,
            // i18n-exempt: SQL, never shown to a person
            "SELECT id FROM tasks WHERE parent_id IN (SELECT value FROM json_each(?)) AND status IN ('open', 'active')",
          )
            .pluck()
            .all(json) as string[],
          kept,
        )
      : this.read(
          prepared(
            this.db,
            // i18n-exempt: SQL, never shown to a person
            `SELECT * FROM ${this.readTable()} WHERE parent_id IN (SELECT value FROM json_each(?)) AND status IN ('open', 'active')`,
          ).all(json) as Row[],
        );
    const byParent = new Map<string, TaskRecord[]>(unread.map((id) => [id, []]));
    for (const record of records) if (record.parentId) byParent.get(record.parentId)?.push(record);
    for (const [id, children] of byParent)
      projection.lists.set(`live-children:${id}`, oldestFirst(children));
  }

  /**
   * Every task of a project, open and closed, oldest first: the rows that
   * join another project with its repositories (INF-5005). It seeks
   * `tasks_project_status`.
   */
  listInProject(projectId: string): TaskRecord[] {
    const rows = prepared(this.db, `SELECT * FROM ${this.readTable()} WHERE project_id = ?`).all(
      projectId,
    ) as Row[];
    return oldestFirst(this.read(rows));
  }

  listChildren(parentId: string): TaskRecord[] {
    const key = `children:${parentId}`;
    const known = this.projection?.lists.get(key);
    if (known) return known;
    const kept = this.keeping();
    const records = oldestFirst(
      kept
        ? this.readIds(
            // i18n-exempt: SQL, never shown to a person
            prepared(this.db, "SELECT id FROM tasks WHERE parent_id = ?")
              .pluck()
              .all(parentId) as string[],
            kept,
          )
        : this.read(
            prepared(this.db, `SELECT * FROM ${this.readTable()} WHERE parent_id = ?`).all(
              parentId,
            ) as Row[],
          ),
    );
    this.projection?.lists.set(key, records);
    return records;
  }

  /**
   * Every descendant, deepest last (a recursive walk down parent_id). The
   * CROSS JOIN keeps SQLite reading the tree first and seeking each record,
   * where it would otherwise walk every task to match the tree.
   */
  listDescendants(id: string): TaskRecord[] {
    const rows = prepared(
      this.db,
      `WITH RECURSIVE tree(id, depth) AS (
           SELECT id, 1 FROM tasks WHERE parent_id = ?
           UNION ALL
           SELECT t.id, tree.depth + 1 FROM tasks t JOIN tree ON t.parent_id = tree.id
           WHERE tree.depth < 64
         )
         SELECT records.* FROM tree CROSS JOIN ${this.readTable()} records ON records.id = tree.id
         ORDER BY tree.depth, records.created_at, records.seq`,
    ).all(id) as Row[];
    return this.read(rows);
  }

  /**
   * The ready query (task-system design section 7): open work, unheld,
   * dispatch-on-ready, with no `blocks` edge from a task that has not
   * closed successfully (done clears; open, active and dropped do not).
   * Priority first, then age.
   */
  listReady(): TaskRecord[] {
    return this.listOpenWork("ready");
  }

  /**
   * Open, unheld, when-ready work that still waits on a `blocks` edge from
   * work that is not `done`: the parts that may start at an earlier part's
   * approval (docs/task-graph.md, "A part that starts at approval").
   * `TaskGraph.listReady` keeps each one whose waits left that approval
   * answers.
   */
  listAwaitingApproval(): TaskRecord[] {
    return this.listOpenWork("awaiting-approval");
  }

  /**
   * Open, unheld work whose wait can never end: a `blocks` edge from a
   * dropped task. The ready sweep turns each into one decision card.
   */
  listDeadBlocked(): TaskRecord[] {
    return this.listOpenWork("dead-blocked");
  }

  /**
   * The open work `OPEN_WORK_WHERE` selects, priority first, then age, kept for
   * the projection: the ready sweep reads each of these lists several times.
   * With the kept copy it selects only ids from `tasks`, since a query
   * through the records view composes every candidate's shape and history
   * before it can sort or drop the row (docs/task-record.md, "The kept
   * copy").
   */
  private listOpenWork(key: keyof typeof OPEN_WORK_WHERE): TaskRecord[] {
    const known = this.projection?.lists.get(key);
    if (known) return known;
    const where = OPEN_WORK_WHERE[key];
    // i18n-exempt: SQL, never shown to a person
    const order = "ORDER BY t.priority, t.created_at, t.seq";
    const kept = this.keeping();
    const records = kept
      ? this.readIds(
          // i18n-exempt: SQL, never shown to a person
          prepared(this.db, `SELECT t.id FROM tasks t ${where} ${order}`).pluck().all() as string[],
          kept,
        )
      : this.read(
          prepared(
            this.db,
            // i18n-exempt: SQL, never shown to a person
            `SELECT t.* FROM ${this.readTable()} t ${where} ${order}`,
          ).all() as Row[],
        );
    this.projection?.lists.set(key, records);
    return records;
  }

  countMissingInvariants(): number {
    return countMissingInvariants(this.db);
  }

  statuses(): Map<string, TaskStatus> {
    return statuses(this.db);
  }

  rankRow(id: string): { priority: number; parentId: string | null } | undefined {
    const record = this.projection?.records.get(id) ?? (this.projection && this.keeping()?.get(id));
    return record ? { priority: record.priority, parentId: record.parentId } : rankRow(this.db, id);
  }

  /**
   * Every row whose working copy the record still counts as present, live
   * or closed, sought through `tasks_workspace_present`, oldest first:
   * the start's fleet hygiene reads these instead of every task.
   */
  withPresentWorkspace(): TaskRecord[] {
    return this.getMany(
      prepared(this.db, "SELECT id FROM tasks WHERE workspace_state = 'present'")
        .pluck()
        .all() as string[],
    );
  }

  /** The board sequence of the last committed mutation (0 on a fresh database). */
  boardSeq(): number {
    const row = this.db.prepare("SELECT seq FROM task_board WHERE id = 1").get() as
      | { seq: number }
      | undefined;
    return row?.seq ?? 0;
  }

  /** Move the board sequence on by one inside the committing write, and read it. */
  bumpBoardSeq(): number {
    const row = this.db
      .prepare("UPDATE task_board SET seq = seq + 1 WHERE id = 1 RETURNING seq")
      .get() as { seq: number } | undefined;
    if (!row) throw new Error("task_board row missing; migration 20 did not run.");
    return row.seq;
  }

  /** Hard delete: a spawn that never ran, or the D-13 purge. */
  delete(id: string): void {
    this.changes.deleteFor(id);
    this.delivery.deleteFor(id);
    this.execution.deleteFor(id);
    this.policies.deleteFor(id);
    this.tags.deleteFor(id);
    this.times.deleteFor(id);
    this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
  }

  deleteAll(): number {
    this.changes.deleteAll();
    this.delivery.deleteAll();
    this.execution.deleteAll();
    this.policies.deleteAll();
    this.tags.deleteAll();
    this.times.deleteAll();
    return this.db.prepare("DELETE FROM tasks").run().changes;
  }
}
