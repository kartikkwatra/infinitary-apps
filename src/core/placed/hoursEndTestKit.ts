import type { DecisionAnswer, DecisionQuestion, DecisionState } from "@shared/decisions";
import type { Said } from "@shared/i18n/said";
import type { HoursWatch } from "@shared/placement";
import type { TaskRecord } from "../storage/taskRecords";
import { quarterHourOf } from "./computerChoice";
import { HoursEnd, type HoursEndComputer, type HoursEndHost } from "./hoursEnd";

/**
 * A stand-in for the crew around the hours-end sweep: tasks as the record
 * keeps them, the person's computers, and a decision model the test
 * scripts. A move it is asked for lands at once on the computer asked, the
 * way the move path's commit moves the record and keeps its watch without
 * a pause (`commitComputerMove`), unless `moves` is wait: then it stays
 * waiting as the record's `computer_move`, as one behind the move path's
 * own safe pause does.
 */
export const MINI: HoursEndComputer = {
  computerId: "875ece86-3e09-4c54-a108-15fafad9b31b",
  // i18n-exempt: a test computer's name
  name: "Kun's Mac mini",
  here: false,
  using: false,
};
export const MACBOOK: HoursEndComputer = {
  computerId: null,
  // i18n-exempt: a test computer's name
  name: "Kun's MacBook Pro",
  here: true,
  using: true,
};

export type TaskFacts = { automatic: boolean; kept: boolean; movable: boolean; safePause: boolean };

export type Answerer = (
  facts: Record<string, string>,
  questions: Record<string, DecisionQuestion>,
) => Record<string, string>;

export type Seen =
  | { kind: "call"; on: string | null; quarter: number; tasks: string[]; ids: string[] }
  | {
      kind: "move";
      taskId: string;
      to: string | null;
      quarter: number;
      at: Where;
      why: { direction?: string; workHours?: true };
    }
  | { kind: "pause"; taskId: string; quarter: number; at: Where; text: string; said: Said }
  | { kind: "resume"; taskId: string; quarter: number; at: Where; text?: string; said?: Said }
  | { kind: "deliver"; taskId: string; quarter: number };

/** What a task stood on when the sweep moved, paused or resumed it. */
export type Where = TaskFacts & { on: string | null; moving: boolean };

export function hoursTask(id: string, title: string, on: string | null): TaskRecord {
  return {
    id,
    key: id.toUpperCase(),
    title,
    prompt: title,
    kind: "work",
    status: "active",
    repoId: "ledger",
    sessionFile: `/sessions/${id}.jsonl`,
    branch: `inf/${id}`,
    deviceId: on,
    shape: { hours_watch: { watched: true } },
  } as unknown as TaskRecord;
}

export function hoursHost(input: {
  tasks: TaskRecord[];
  directions: string[];
  answer: Answerer;
  facts: (taskId: string) => TaskFacts;
  now: () => number;
  /** A move asked lands at once, or waits behind the move path's own safe pause for the rest of the run. */
  moves?: "land" | "wait";
  readsHours?: boolean;
  /** Whether a computer's rehearsal of the move takes the task now; absent, every one does. */
  takes?: HoursEndHost["takes"];
  /** Each computer's own work hours; absent, every one takes work at any time. */
  hoursOf?: HoursEndHost["hoursOf"];
}): { sweep: HoursEnd; seen: Seen[] } {
  const seen: Seen[] = [];
  const records = new Map(input.tasks.map((task) => [task.id, task]));
  const quarter = () => quarterHourOf(input.now());
  const where = (taskId: string): Where => {
    const record = records.get(taskId) as TaskRecord;
    return {
      ...input.facts(taskId),
      on: record.deviceId ?? null,
      moving: record.shape?.computer_move !== undefined,
    };
  };
  const host: HoursEndHost = {
    now: input.now,
    zone: () => "America/Los_Angeles",
    models: {
      allowsUse: () => true,
      decide: async (_caller, state: DecisionState, questions) => {
        const runsOn = String(state.facts?.runs_on ?? "");
        const on = runsOn.startsWith(MINI.name) ? MINI.computerId : MACBOOK.computerId;
        seen.push({
          kind: "call",
          on,
          quarter: quarter(),
          tasks: Object.entries(state.facts ?? {})
            .filter(([key]) => key.startsWith("task_"))
            .map(([, value]) => String(value).split("\n")[0]?.replace("title: ", "") ?? ""),
          ids: [...records.values()]
            .filter((record) =>
              Object.values(state.facts ?? {}).some((value) =>
                String(value).startsWith(`title: ${record.title}\n`),
              ),
            )
            .map((record) => record.id),
        });
        const values = input.answer(state.facts as Record<string, string>, questions);
        return Object.fromEntries(
          Object.entries(values).map(([key, value]): [string, DecisionAnswer] => [
            key,
            {
              value,
              outcome: value === "unsure" ? "abstained" : "answered",
              version: "he1-x",
              source: "anthropic-claude/claude-haiku-5-5",
            },
          ]),
        );
      },
    },
    readsHours: () => input.readsHours ?? true,
    hoursOf: input.hoursOf ?? (() => undefined),
    active: () => [...records.values()],
    directions: () => input.directions,
    describe: (record) => ({ goal: record.prompt, delivers: "change", project: "ledger" }),
    computers: () => [MACBOOK, MINI],
    inReach: () => true,
    automatic: (record) => input.facts(record.id).automatic,
    movable: (record) => input.facts(record.id).movable,
    kept: (record) => input.facts(record.id).kept,
    safePause: (taskId) => input.facts(taskId).safePause,
    takes: input.takes ?? (async () => true),
    move: async (record, to, why) => {
      seen.push({
        kind: "move",
        taskId: record.id,
        to,
        quarter: quarter(),
        at: where(record.id),
        why,
      });
      const now = records.get(record.id) as TaskRecord;
      if (input.moves === "wait") {
        records.set(record.id, {
          ...now,
          shape: {
            ...now.shape,
            computer_move: { to: to ?? "this-mac", phase: "waiting" },
          } as TaskRecord["shape"],
        });
        return;
      }
      const { paused: _gone, ...watch } = now.shape?.hours_watch ?? {};
      records.set(record.id, {
        ...now,
        deviceId: to,
        shape: { ...now.shape, hours_watch: watch } as TaskRecord["shape"],
      });
    },
    setWatch: (taskId, watch: HoursWatch | null, line) => {
      const now = records.get(taskId) as TaskRecord;
      const was = now.shape?.hours_watch?.paused;
      if (watch?.paused && !was && line)
        seen.push({
          kind: "pause",
          taskId,
          quarter: quarter(),
          at: where(taskId),
          text: line.text,
          said: line.said,
        });
      if (!watch?.paused && was)
        seen.push({
          kind: "resume",
          taskId,
          quarter: quarter(),
          at: where(taskId),
          ...(line ? { text: line.text, said: line.said } : {}),
        });
      const shape = { ...now.shape };
      if (watch) shape.hours_watch = watch;
      else delete shape.hours_watch;
      records.set(taskId, { ...now, shape: shape as TaskRecord["shape"] });
    },
    deliver: (taskId) => {
      seen.push({ kind: "deliver", taskId, quarter: quarter() });
    },
    nameOf: (computerId) => (computerId === MINI.computerId ? MINI.name : MACBOOK.name),
  };
  return { sweep: new HoursEnd(host), seen };
}
