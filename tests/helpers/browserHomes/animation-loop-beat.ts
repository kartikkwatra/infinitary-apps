import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";

/** `crew` idle crewmates on this computer, each with the workspace boot expects of a real one. */
export default function seed(userDataDir: string, { crew }: { crew: number }): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    for (let i = 0; i < crew; i++) {
      const worktreeDir = join(userDataDir, "crew", String(i));
      mkdirSync(worktreeDir, { recursive: true });
      seedTask(tasks, {
        id: `beat-crew-${i}`,
        title: `Beat crew ${i}`,
        status: "idle",
        worktreeDir,
        outcome: "Fixture crew is waiting for the captain.",
      });
    }
  } finally {
    db.close();
  }
}
