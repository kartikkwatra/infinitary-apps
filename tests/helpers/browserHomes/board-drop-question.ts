import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

/** The effects of dropping the task, which the board reads before it asks. */
export const asked: HomeRead[] = [["inf:tasks:detail", ["dropped"]]];

/** A Backlog longer than its page: `dropped`, unstarted, with `waiting` waiting on it. */
export default function seed(
  userDataDir: string,
  { dropped, waiting }: { dropped: string; waiting: string[] },
): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, {
      id: "dropped",
      title: dropped,
      status: "queued",
      startPolicy: "on-request",
    });
    waiting.forEach((title, at) => {
      const id = `waiting-${at}`;
      seedTask(tasks, { id, title, status: "queued", startPolicy: "on-request" });
      tasks.graph.link("dropped", id, "blocks", "firstmate");
    });
  } finally {
    db.close();
  }
}
