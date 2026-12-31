import type { AlreadyAllowed, CaptainAllowance, ServedAllowance } from "@shared/captainAllowances";
import { type HoldOverride, STANDING_WORDS_FROM, standingOverride } from "@shared/holds";
import type { ValidationAllowance } from "@shared/liveValidation";
import type { IntegrationAllowance } from "@shared/writeAsk";
import type { StandingDirections } from "../knowledge/directions";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "./taskService";

type AllowedReaderTasks = Pick<TaskService, "get" | "byKey"> & {
  graph: Pick<TaskService["graph"], "escalatedFrom">;
  capture: Pick<TaskService["capture"], "handedOver">;
};

/**
 * The tasks whose work this one does again (INF-3170 piece 2, the
 * captain's pick "That task, its reviewer, a stronger-model retry and a
 * takeover of its work", and "Count branch takeovers" for a filing that
 * continues another task's branch): the task itself and every task whose
 * work it was handed (`TaskCapture.handedOver`: a `replaced-by` link into
 * it, the attempt it retries, the branch it continues) or that an older
 * stronger-model move names, through any number of earlier tasks. A follow-up a
 * merge filed is new work and is not in it. Its reviewer reads the builder's
 * list (`Reviews.reviewFacts`).
 */
export function sameWorkLineage(tasks: AllowedReaderTasks, record: TaskRecord): TaskRecord[] {
  return lineage(tasks, record, false);
}

/**
 * The tasks whose yeses this one is served (`alreadyAllowed`): its
 * `sameWorkLineage`, and the plan whose approval filed it as a part, with
 * that plan's own lineage (INF-15656's finding 2, the captain's pick "Also
 * the parts its approved plan files"). Only a part the approved plan's
 * filing recorded counts (`chain.filed`), so a plan saved and deferred or
 * abandoned, a build that only names the plan as its basis and a follow-up
 * a part files carry nothing. A yes the captain gives on a part stays on
 * that part: it never reaches the plan or the plan's other parts.
 */
export function allowedLineage(tasks: AllowedReaderTasks, record: TaskRecord): TaskRecord[] {
  return lineage(tasks, record, true);
}

/** The approved plan whose filing recorded this task as one of its parts. */
function filingPlan(tasks: AllowedReaderTasks, record: TaskRecord): TaskRecord | undefined {
  const ref = record.shape?.basis;
  const plan = ref ? (tasks.get(ref) ?? tasks.byKey(ref)) : undefined;
  const filed = plan?.delivery?.requiredActionOffer?.chain?.filed;
  return filed?.parts.some((part) => filed.tasks[part.id] === record.id) ? plan : undefined;
}

function lineage(tasks: AllowedReaderTasks, record: TaskRecord, planParts: boolean): TaskRecord[] {
  const seen = new Set<string>();
  const found: TaskRecord[] = [];
  const pending: TaskRecord[] = [record];
  for (let task = pending.shift(); task; task = pending.shift()) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    found.push(task);
    const refs = [...tasks.capture.handedOver(task.id), ...tasks.graph.escalatedFrom(task.id)];
    for (const ref of refs) {
      const earlier = ref ? (tasks.get(ref) ?? tasks.byKey(ref)) : undefined;
      if (earlier && !seen.has(earlier.id)) pending.push(earlier);
    }
    const plan = planParts ? filingPlan(tasks, task) : undefined;
    if (plan && !seen.has(plan.id)) pending.push(plan);
  }
  return found;
}

/**
 * What a turn on this task is served as already allowed: the captain's
 * override standing on the task itself at this version, and every yes the
 * app recorded on the task, on a task whose work it does again or on the
 * approved plan that filed it (`allowedLineage`), oldest first. The app
 * reads none of the words; the crewmate judges whether an ask falls inside
 * one.
 */
export function alreadyAllowed(
  tasks: AllowedReaderTasks,
  record: TaskRecord,
  head = record.delivery?.headSha,
): AlreadyAllowed {
  const override = standingOverride(record.delivery, head);
  const sameWork = new Set(sameWorkLineage(tasks, record).map((task) => task.id));
  const allowances: ServedAllowance[] = allowedLineage(tasks, record)
    .flatMap((task) =>
      (task.delivery?.captainAllowances ?? []).map((entry) =>
        task.id === record.id
          ? entry
          : {
              ...entry,
              from: {
                key: task.key || task.id,
                title: task.title,
                ...(sameWork.has(task.id) ? {} : { plan: true as const }),
              },
            },
      ),
    )
    .sort((a, b) => a.at - b.at);
  return {
    ...(override
      ? { override: { words: override.words, holds: override.holds, until: override.until } }
      : {}),
    allowances,
  };
}

/**
 * The override standing on the nearest task this one is part of (INF-1939
 * friction 5), with that task: a fact its crewmate is served labeled as
 * inherited, never as its own ask, and never one that passes a hold here.
 */
export function inheritedOverride(
  tasks: Pick<AllowedReaderTasks, "get">,
  record: TaskRecord,
): { from: { key: string; title: string }; override: HoldOverride } | undefined {
  const seen = new Set<string>([record.id]);
  for (
    let parent = record.parentId ? tasks.get(record.parentId) : undefined;
    parent && !seen.has(parent.id);
    parent = parent.parentId ? tasks.get(parent.parentId) : undefined
  ) {
    seen.add(parent.id);
    const override = standingOverride(parent.delivery, parent.delivery?.headSha);
    if (override) return { from: { key: parent.key || parent.id, title: parent.title }, override };
  }
  return undefined;
}

/**
 * Every consent source a validation request may rest
 * on (INF-4446): each kept yes by its card, the captain's standing
 * override by `standing` while it stands at `head`, the version under
 * validation, given when it was recorded, and each direction the task's
 * crew reads - its project's and every everywhere one, a task with no
 * project included (#395, the captain's pick "a yes in every project, like
 * a project direction", and on its review "count a heard one as yes") - whose
 * current revision was heard from the captain (docs/knowledge.md, "Heard
 * from the captain"). One the first mate saved on its own judgment, or
 * from before heard marks were kept, is no yes until the captain is heard.
 * A direction, and an override resting on one, carries when its words were
 * given, or when it was saved where the record kept no such time.
 */
export function keptYeses(
  tasks: AllowedReaderTasks,
  record: TaskRecord,
  head = record.delivery?.headSha,
  directions?: Pick<StandingDirections, "standing">,
): (ValidationAllowance & Pick<CaptainAllowance, "words">)[] {
  const override = standingOverride(record.delivery, head);
  const crewDirections =
    directions?.standing({ kind: "crewmate", taskId: record.id, repoId: record.repoId ?? "" }) ??
    [];
  const cited = override?.direction;
  const restsOn = cited
    ? crewDirections.find((row) => row.id === cited.id && row.revision === cited.revision)
    : undefined;
  return [
    ...crewDirections
      .filter((row) => row.origin === "captain-turn" && row.heard)
      .map((row) => ({
        card: `d:${row.id}`,
        words: row.text,
        at: row.updatedAt,
        heardAt: row.heardAt ?? row.updatedAt,
        revision: row.revision,
      })),
    ...alreadyAllowed(tasks, record, head).allowances,
    ...(override
      ? [
          {
            card: STANDING_WORDS_FROM,
            words: override.words,
            at: override.at,
            ...(cited ? { heardAt: restsOn?.heardAt ?? restsOn?.updatedAt ?? override.at } : {}),
          },
        ]
      : []),
  ];
}

/**
 * A task's Allow for the rest of this task yeses, and those of every task
 * whose work it does again (`sameWorkLineage`, INF-8232 part 3): none once
 * the task itself closed. An earlier task closed with its yeses kept on its
 * record, so a retry or takeover of its work reads them.
 */
export function sameWorkAllowances(
  tasks: AllowedReaderTasks,
  taskId: string,
): IntegrationAllowance[] {
  const record = tasks.get(taskId);
  if (!record || TaskService.isClosed(record)) return [];
  const seen = new Set<string>();
  return sameWorkLineage(tasks, record).flatMap((task) =>
    (task.delivery?.integrationAllowances ?? []).filter((allowance) => {
      const key = `${allowance.card}\n${allowance.ask ?? ""}\n${allowance.connection}\n${allowance.action}\n${allowance.scope}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  );
}
