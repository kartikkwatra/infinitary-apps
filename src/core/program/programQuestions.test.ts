import { expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { UsageStore } from "../storage/usageStore";
import { LEVELS_UNANSWERED, ProgramQuestions } from "./programQuestions";

/**
 * The usage ledger's request marks (docs/usage.md, "What a request was"): a
 * program question's Pi request that no accounting reader had a record for
 * reaches Observe alone, under the program's task.
 */
it("keeps a program question's request with no usage for Observe alone, outside accounting", async () => {
  const db = openInMemoryDatabase();
  const store = new UsageStore(db);
  const questions = new ProgramQuestions({
    turns: {
      turn: async () => ({
        text: '{"ok":true}',
        source: "xai/grok-cheap",
        observed: [
          {
            model: { provider: "xai", id: "grok-cheap" },
            usage: { request: { kind: "turn" } },
            observed: true,
          },
        ],
      }),
    },
    recordUsage: (input) => store.record({ ...input, at: Date.now() }),
  });
  const answer = await questions.answerJson(
    { purpose: "program", taskId: "task-9" },
    "Answer in JSON.",
    "Is it ready?",
    new AbortController().signal,
  );
  expect(answer).toEqual({ text: '{"ok":true}' });
  expect(db.prepare("SELECT COUNT(*) AS rows FROM usage_events").get()).toEqual({ rows: 0 });
  expect(
    store.requestsOf("task-9", 0)?.kinds.map(({ kind, records }) => ({ kind, records })),
  ).toEqual([{ kind: "turn", records: 1 }]);
});

// INF-20903, "work stops, and says why": the caller learns the person's levels
// are the reason only when no model answered and they are what holds it.
it.each([
  ["no-model", true, LEVELS_UNANSWERED],
  ["no-model", false, "no-model"],
  ["timeout", true, "timeout"],
])("answers %s with the levels waiting %s as %s", async (failed, waiting, said) => {
  const questions = new ProgramQuestions({
    turns: { turn: async () => ({ failed }) },
    levelsWait: () => waiting,
  });
  expect(
    await questions.answerJson(
      { purpose: "program", taskId: "task-9" },
      "Answer in JSON.",
      "Is it ready?",
      new AbortController().signal,
    ),
  ).toEqual({ failed: said });
});
