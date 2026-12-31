import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { SCRATCH_PROJECT_KEY } from "../../../src/core/storage/projectStore";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

export const TASK_ID = "conversation-task-keys";

/** The one task's key: the first a fresh home numbers, in the project of tasks no project holds. */
export const KEY = `${SCRATCH_PROJECT_KEY}-1`;

/** The reads the window makes for a key in the conversation's words and its summary. */
export const asked: HomeRead[] = [
  ["inf:tasks:keys", [[KEY]]],
  ["inf:tasks:detail", [TASK_ID]],
];

export const CARD_TITLE = "Pick the gauge window";

/** One idle task, which the conversation's reply names by its key, and a card. */
export default function seed(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    const task = seedTask(new TaskService({ db, strict: true }), {
      id: TASK_ID,
      title: "Read the harbour gauge",
      status: "queued",
      startPolicy: "on-request",
    });
    if (task.key !== KEY) throw new Error(`The seeded task took ${task.key}, not ${KEY}`);
    // A card on the stack, so a wide window stands the conversation as a column beside it.
    new CardStore(db).upsert({
      id: "conversation-task-keys-card",
      title: CARD_TITLE,
      author: "firstmate",
      meta: "firstmate",
      priority: 20,
      body: "<p>Which window suits the gauge?</p>",
      status: "ready",
      createdAt: Date.now(),
      actions: [{ id: "go", label: "Go", variant: "primary", default: true }],
    });
  } finally {
    db.close();
  }
}
