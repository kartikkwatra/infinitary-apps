import { readerTimeline } from "../orchestrator/readerData";
import type { TaskRecord } from "../storage/taskRecords";
import { atOnce, type Parts } from "../turnParts";
import { servedAskLines } from "./readerAskLines";
import { servedChoiceLines } from "./readerChoiceLines";
import { servedLinkLines } from "./readerLinkLines";
import type { TaskService } from "./taskService";
import type { TaskTimeline, TimelineSourceRead } from "./taskTimeline";

/** What an agent's read of a task's timeline takes from its owner. */
export type AgentTimelineReader = Pick<
  TaskTimeline,
  "sources" | "sourceParts" | "ahead" | "moment" | "replyUnder" | "card"
>;

/**
 * A task's timeline as an agent reads it, the `tasks` read's `timeline`
 * field: every source whole, the words an unsafe data reader wrote between
 * their marks.
 */
export function agentTimeline(
  tasks: TaskService,
  record: TaskRecord,
  timeline: AgentTimelineReader,
): TimelineSourceRead[] {
  return atOnce(served(tasks, record, timeline.sources(record.id), timeline));
}

/** The same timeline, resting between its parts; read it as of one `TaskTimeline.moment`. */
export function* agentTimelineParts(
  tasks: TaskService,
  record: TaskRecord,
  timeline: AgentTimelineReader,
): Parts<TimelineSourceRead[]> {
  const sources = yield* timeline.sourceParts(record.id);
  yield;
  return yield* served(tasks, record, sources, timeline);
}

/** Each source on its own: who wrote another task's title is a walk over that task's origins. */
function* served(
  tasks: TaskService,
  record: TaskRecord,
  sources: readonly TimelineSourceRead[],
  timeline: AgentTimelineReader,
): Parts<TimelineSourceRead[]> {
  const read: TimelineSourceRead[] = [];
  for (const source of sources) {
    const linked = servedLinkLines(record.id, [source], tasks);
    const lines = servedAskLines(servedChoiceLines(linked, tasks, timeline), tasks, timeline);
    read.push(...(record.shape?.unsafe_data_reader ? readerTimeline(record.id, lines) : lines));
    yield;
  }
  return read;
}
