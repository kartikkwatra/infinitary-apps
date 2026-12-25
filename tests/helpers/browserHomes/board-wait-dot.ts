import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";

/** What the board-wait-dot test's story reads back: each task's title. */
type Input = { origin: string; asked: string; filed: string };

/**
 * Two tasks waiting in Backlog for the captain's Start: one the captain
 * asked for, which reads the plain start wait, and one a crewmate filed
 * while working on the origin, which reads the crew filing's wait.
 */
export default function seed(userDataDir: string, { origin, asked, filed }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, { id: "origin", title: origin, status: "queued" });
    seedTask(tasks, { id: "asked", title: asked, status: "queued", startPolicy: "on-request" });
    tasks.fileFollowup({
      id: "filed",
      originId: "origin",
      title: filed,
      goal: filed,
      why: "The export stops when the disk fills up.",
      prompt: "",
    });
  } finally {
    db.close();
  }
}
