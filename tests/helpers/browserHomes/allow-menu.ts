import { savedScope } from "@shared/placeFacts";
import type { IntegrationAsk } from "@shared/writeAsk";
import { forgeScope } from "../../../src/core/integrations/scopes";
import { integrationApprovalCard } from "../../../src/core/orchestrator/integrationApprovalCard";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

const TASK_ID = "task-label-old-issues";
const CARD = "integration-ask-label-issues";
const NARROWED = "integration-ask-label-issues-narrowed";

/** Each card's thread, which the window reads when the card shows. */
export const asked: HomeRead[] = [
  ["inf:cards:thread", [CARD]],
  ["inf:cards:thread", [NARROWED]],
];

/** What the allow-menu test's story reads back. */
type Input = { task: string; shortTitle: string; reason: string };

/**
 * A task's held change on GitHub as the host's own approval card, once
 * offering every yes such a change can take and once as the host raises it
 * where nothing may last beyond the task.
 */
export default function seed(userDataDir: string, input: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, { id: TASK_ID, title: input.task, status: "idle" });
    const write = {
      method: "POST",
      path: "/repos/octo/meterlab/issues/14/labels",
      body: JSON.stringify({ labels: ["stale"] }),
    };
    const ask: IntegrationAsk = {
      id: "label-issues",
      kind: "integration",
      integration: "github",
      connection: "c-github",
      place: "GitHub",
      action: "write",
      label: "Change something on GitHub",
      description:
        "POST, PATCH, PUT or DELETE one path through the captain's GitHub sign-in; body is JSON text.",
      effect: "changes",
      reason: input.reason,
      input: JSON.stringify(write),
      scope: savedScope(forgeScope("github")(write)),
      always: "place",
      why: { reason: "once" },
      at: Date.now(),
    };
    const task = { id: TASK_ID, title: input.task, shortTitle: input.shortTitle };
    const cards = new CardStore(db);
    cards.upsert(integrationApprovalCard(ask, task, { id: CARD }));
    cards.upsert(integrationApprovalCard({ ...ask, always: "none" }, task, { id: NARROWED }));
  } finally {
    db.close();
  }
}
