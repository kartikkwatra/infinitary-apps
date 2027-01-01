/**
 * The card service wired as the app wires it, for CardService's tests
 * (INF-2625's plan): a task service and card store over one database, with
 * every host hook recording what it heard. `make` builds a service over the
 * same record, so a second call is a restart.
 */
import type { Card, CardThread } from "@shared/cards";
import { onTestFinished, TestRunner } from "vitest";
import { taskResultResponse } from "../../src/core/orchestrator/answerTaskResponse";
import { CardService } from "../../src/core/orchestrator/cardService";
import type { CardServiceHost } from "../../src/core/orchestrator/cardStackTypes";
import { CardStore } from "../../src/core/storage/cardStore";
import type { AppDatabase } from "../../src/core/storage/db";
import { TaskService, type TaskServiceOptions } from "../../src/core/tasks/taskService";
import { freshDatabase } from "./database";

const madeIn = new WeakMap<object, WeakRef<CardService>[]>();

/**
 * A service's broadcast timer is real, and the files of one worker share a process: left running,
 * it fires inside the next file's test (`startReads.test.ts` read it as a stray read). A long test
 * makes a service per case, so its one hook holds them weakly, or it would keep every case's
 * database until the test ends. One hook per service would too, whatever it held: Vitest keeps an
 * Error with each, and V8 keeps the objects in an Error's stack until something reads it. A pending
 * timer keeps its own service, so a collected one has none left to stop.
 */
function disposeAtTestEnd(service: CardService): void {
  const test = TestRunner.getCurrentTest();
  const made = test && madeIn.get(test);
  if (made) {
    made.push(new WeakRef(service));
    return;
  }
  const first = [new WeakRef(service)];
  onTestFinished(() => {
    for (const held of first) held.deref()?.dispose();
  });
  if (test) madeIn.set(test, first);
}

export function setup(
  db: AppDatabase = freshDatabase(),
  now = () => 1000,
  repos?: TaskServiceOptions["repos"],
): {
  db: AppDatabase;
  tasks: TaskService;
  cardStore: CardStore;
  gates: string[];
  pushes: Card[][];
  threads: CardThread[];
  make: (
    settleFacts?: (taskId: string) => string | undefined,
    captainResponded?: CardServiceHost["captainResponded"],
    extra?: Partial<CardServiceHost>,
  ) => CardService;
} {
  const tasks = new TaskService({ db, repos, strict: true, now });
  const cardStore = new CardStore(db);
  const gates: string[] = [];
  const pushes: Card[][] = [];
  const threads: CardThread[] = [];
  const make = (
    settleFacts: (taskId: string) => string | undefined = () => undefined,
    captainResponded?: CardServiceHost["captainResponded"],
    extra: Partial<CardServiceHost> = {},
  ) => {
    const service = new CardService({
      now,
      tasks,
      cardStore,
      syncCaptainGate: (taskId) => gates.push(taskId),
      closeAnsweredTask: () => false,
      captainResponded,
      settleFacts,
      followupNotice: () => undefined,
      broadcastCrewCounts: () => {},
      broadcastEvent: () => {},
      broadcastCards: (cards) => pushes.push(cards),
      broadcastThread: (thread) => threads.push(thread),
      ...extra,
    });
    disposeAtTestEnd(service);
    return service;
  };
  return { db, tasks, cardStore, gates, pushes, threads, make };
}

/**
 * An answer task's close without the settle owners: the real
 * `taskResultResponse` decides it, as `DeclaredCloses.closeAnsweredTask`
 * does, and the task closes done as answered.
 */
export function closesAnswerTask(tasks: TaskService): CardServiceHost["closeAnsweredTask"] {
  return (card, resolved, by) => {
    const record = card.taskId ? tasks.get(card.taskId) : undefined;
    if (!card.taskId || !taskResultResponse(card, record, resolved, by)) return false;
    tasks.close(card.taskId, { status: "done", reason: "answered", actor: "captain" });
    return true;
  };
}
