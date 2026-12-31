/**
 * A crewmate whose provider refuses to summarize its conversation (outside
 * issues #2815 and #3701). The approved goal: "that conversation ends and the
 * first mate or crewmate goes on in a fresh one, told once", the person is
 * told that it could not be summarized in place of the note about the
 * conversation limit, and the model is not marked as refused for it. A real
 * CrewSupervisor through the crew harness (tests/helpers/crewHarness.ts).
 */
import { expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { TaskRecord } from "../storage/taskRecords";
import { legacyStateOf } from "../tasks/seedTask";
import { taskFeedLine } from "../tasks/taskFeed";

fakeCrewTimersEachTest();

const ENDED =
  "The provider refused to summarize this conversation, so it ends here and the request was not sent. Summarization failed: ";
/** The session's words for it, the provider's from the report's reproduction inside them. */
const REFUSED = `${ENDED}400 {"type":"error","error":{"type":"invalid_request_error","message":"Not enough free memory to read this prompt."}}`;
/** The same where the provider's words are ones a refused sign-in has too, as OpenRouter documents a flagged input. */
const FLAGGED = `${ENDED}403: {"error":{"code":403,"message":"Your input was flagged"}}`;

async function summaryRefused(
  crewmate: FakeCrewmate,
  taskId: string,
  error = REFUSED,
): Promise<void> {
  crewmate.emit({
    type: "turn_failed",
    taskId,
    error,
    contextOverflow: true,
    summaryRefused: true,
  });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await tick();
}

async function working() {
  const first = fakeCrewmate();
  const fresh = fakeCrewmate({
    sessionId: "s2",
    resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
  });
  const third = fakeCrewmate({
    sessionId: "s3",
    resume: { backend: "pi", sessionFile: "/tmp/s3.jsonl" },
  });
  const h = setup(first, { crewmates: [fresh, third] });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Read the big logs",
    intent: intentOf("read every log part and report"),
  });
  await vi.waitFor(() => expect(first.promptCalls).toHaveLength(1));
  /** Every feed line since the work started: the supervisor's own, and the task's record's. */
  const lines = () => {
    const record = h.tasks.get(taskId) as TaskRecord;
    return [
      ...h.events.flatMap((event) => (event.type === "firstmate_note" ? [event.text] : [])),
      ...h.tasks
        .timeline(taskId)
        .flatMap((event) =>
          event.kind === "dispatched" ? [] : (taskFeedLine(record, event)?.text ?? []),
        ),
    ];
  };
  return { ...h, taskId, first, fresh, third, lines };
}

it("goes on in a fresh conversation, told once that the last could not be summarized", async () => {
  const t = await working();
  await summaryRefused(t.first, t.taskId);
  await vi.waitFor(() => expect(t.fresh.promptCalls).toHaveLength(1));

  const opened = t.sessionSpecs[1]?.shape;
  expect(opened?.turns === "rolling" && opened.record.resume).toBeUndefined();
  expect(t.lines()).toEqual([
    'The conversation of "Read the big logs" could not be summarized, so the task goes on in a new conversation.',
  ]);
  // The new conversation reads the true cause, with its brief.
  expect(t.fresh.promptCalls[0]).toContain(
    "the provider refused to summarize your earlier conversation, so you continue in a new one.",
  );
  expect(t.fresh.promptCalls[0]).not.toContain("context limit");
  expect(t.fresh.promptCalls[0]).toContain("Goal: read every log part and report");
  // The task's record says it too.
  expect(t.tasks.timeline(t.taskId).map((event) => event.text)).toContain(
    "its conversation could not be summarized, so it continues in a new one; the earlier one is kept",
  );
  // Not the model's refusal, nor its outage, and nobody is woken for it.
  expect(t.inbox.holds.stuck(t.taskId)).toBeUndefined();
  expect(t.inbox.holds.outage(t.taskId).failures).toBe(0);
  expect(t.ops.filter((line) => line.includes(REFUSED))).toEqual([]);
  expect(legacyStateOf(t.tasks.get(t.taskId))).toBe("running");
});

it("reads no refused sign-in in the provider's words for a refused summary", async () => {
  const t = await working();
  await summaryRefused(t.first, t.taskId, FLAGGED);
  await vi.waitFor(() => expect(t.fresh.promptCalls).toHaveLength(1));
  expect(t.lines()).toEqual([
    'The conversation of "Read the big logs" could not be summarized, so the task goes on in a new conversation.',
  ]);
  await summaryRefused(t.fresh, t.taskId, FLAGGED);
  expect(t.lines()).toHaveLength(2);
  expect(t.lines().at(-1)).toBe(
    "Problem: the provider refused to summarize the conversation, so it stopped - a message or Nudge starts a new one",
  );
  expect(t.cards()).toEqual([]);
});

it("stops when the fresh conversation cannot be summarized either, says why, and opens another at its next wake", async () => {
  const t = await working();
  await summaryRefused(t.first, t.taskId);
  await vi.waitFor(() => expect(t.fresh.promptCalls).toHaveLength(1));
  await summaryRefused(t.fresh, t.taskId);

  expect(t.lines()).toHaveLength(2);
  expect(t.lines().at(-1)).toBe(
    "Problem: the provider refused to summarize the conversation, so it stopped - a message or Nudge starts a new one",
  );
  const told = t.ops.filter((line) => line.includes(REFUSED));
  expect(told).toHaveLength(1);
  expect(told[0]).toContain(
    "The provider refuses to summarize its conversation, so it has to be replaced",
  );
  expect(told[0]).not.toContain("over the model's context limit");
  expect(t.inbox.holds.stuck(t.taskId)).toBeUndefined();
  expect(t.sessionSpecs).toHaveLength(2);

  await t.supervisor.steer.steerCrewmate(t.taskId, "carry on with the second part");
  await vi.waitFor(() => expect(t.third.promptCalls).toHaveLength(1));
  expect(t.third.promptCalls[0]).toContain("the provider refused to summarize your earlier");
  expect(t.third.promptCalls[0]).toContain("carry on with the second part");
});
