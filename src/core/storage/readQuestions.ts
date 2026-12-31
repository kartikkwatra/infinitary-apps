import type { AppDatabase } from "./db";
import { prepared } from "./statements";

/** Whose question a turn read, and the card it was typed under. */
export type ReadQuestion = {
  from: "captain" | "firstmate";
  under?: { id: string; title: string };
};

const PREFIX = "question-read:";

/**
 * The questions a task's crewmate read and still works on past the turn that read them (outside
 * #3305), in the inbox's `inbox_once` table, since the ack deletes their rows
 * (docs/saved-data/read-questions.md). Reached as `inbox.readQuestions`.
 */
export class ReadQuestions {
  constructor(
    private readonly db: AppDatabase,
    private readonly changed: () => void,
  ) {}

  /** `at` is when the question was read. */
  note(taskId: string, question: ReadQuestion, at: number): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never displayed
      "INSERT INTO inbox_once (ref, once_key, at) VALUES (?, ?, ?) ON CONFLICT(ref, once_key) DO UPDATE SET at = max(at, excluded.at)",
    ).run(taskId, PREFIX + JSON.stringify(question), at);
    this.changed();
  }

  /** Newest first. */
  of(taskId: string): { question: ReadQuestion; at: number }[] {
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never displayed
      "SELECT once_key, at FROM inbox_once WHERE ref = ? AND substr(once_key, 1, ?) = ? ORDER BY at DESC, once_key",
    ).all(taskId, PREFIX.length, PREFIX) as { once_key: string; at: number }[];
    return rows.map((row) => ({
      question: JSON.parse(row.once_key.slice(PREFIX.length)) as ReadQuestion,
      at: row.at,
    }));
  }

  clear(taskId: string): void {
    const { changes } = prepared(
      this.db,
      // i18n-exempt: SQL, never displayed
      "DELETE FROM inbox_once WHERE ref = ? AND substr(once_key, 1, ?) = ?",
    ).run(taskId, PREFIX.length, PREFIX);
    if (changes > 0) this.changed();
  }
}
