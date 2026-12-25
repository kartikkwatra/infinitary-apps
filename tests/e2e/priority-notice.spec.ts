import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { PRIORITY_NOTICE_LEAD } from "../../src/core/orchestrator/priorityNotice";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { sinceLastUser } from "./providerRequest";
import { readSavedData } from "./savedData";
import {
  askPriority,
  askTitle,
  PRIORITY_NOTICE_ANSWER,
  PRIORITY_NOTICE_TITLE,
  PRIORITY_NOTICE_WAIT,
  priorityNotice,
} from "./scenarios/priorityNotice";

/**
 * INF-17214's goal, end to end through the real app: a crewmate waiting on a
 * check-back is told once of each change of its task's priority, with the
 * old and new level, and keeps its wait; an edit that leaves the priority
 * alone tells it nothing. The models are the stand-in
 * (`scenarios/priorityNotice.ts`); the first mate's update_task, the inbox
 * and the crewmate's turn are the app's own.
 */

const NEW_TITLE = "Publish the July meter release";

let launched: LaunchedApp;
let userDataDir: string;

test.beforeAll(async () => {
  userDataDir = scratchDir("infinitary-priority-notice-");
  launched = await launchApp({ withMockProvider: true, scenarios: [priorityNotice], userDataDir });
});

test.afterAll(async () => {
  await launched.close();
});

const bodies = () => launched.mockProvider?.requestBodies() ?? [];

async function send(words: string): Promise<void> {
  await waitForFirstmateIdle(launched.page);
  const input = promptInput(launched.page);
  await input.click();
  await input.fill(words);
  await input.press("Enter");
}

/** The words of each crewmate request, oldest first, by what it was last told. */
const crewmateTold = () =>
  bodies()
    .filter((body) => !body.includes(FIRSTMATE_PERSONA) && body.includes(PRIORITY_NOTICE_TITLE))
    .map((body) => sinceLastUser(body).user);

/** Each notice the crewmate's model was sent, by the levels it names. */
const notices = () =>
  crewmateTold()
    .filter((words) => words.includes(PRIORITY_NOTICE_LEAD))
    .map((words) =>
      /priority changed from (.+?) to (.+?)\. /.exec(words)?.slice(1, 3).join(" -> "),
    );

async function taskNow(id?: string): Promise<TaskView | undefined> {
  const { tasks } = await launched.page.evaluate(() => window.infinitary.tasks.board());
  return tasks.find((task) => (id ? task.id === id : task.title === PRIORITY_NOTICE_TITLE));
}

/** What the saved record holds of the task's wait and of its reports. */
const saved = (taskId: string) =>
  readSavedData(userDataDir, (db) => {
    const row = db
      .prepare(
        `SELECT t.activity, t.gate_kind, t.gate_until, t.gate_reason, e.idle_since, e.turn_json
         FROM tasks t JOIN task_execution e ON e.task_id = t.id WHERE t.id = ?`,
      )
      .get(taskId) as
      | (Record<string, unknown> & { activity: string; turn_json: string | null })
      | undefined;
    if (!row) return undefined;
    const { activity, turn_json, ...wait } = row;
    const { checkBack } = JSON.parse(turn_json ?? "{}") as {
      checkBack?: { waitingFor?: string };
    };
    return { activity, wait: { ...wait, checkBack } };
  });

test("a waiting crewmate hears a raise and a lowering of its task's priority once each, keeps its wait, and hears nothing of other edits", async () => {
  const { page } = launched;
  await send(`${SPAWN_PROMPT_MARKER} ${PRIORITY_NOTICE_TITLE}`);
  await expect.poll(() => taskNow(), { timeout: 30_000 }).toBeDefined();
  const task = (await taskNow()) as TaskView;
  await expect
    .poll(() => saved(task.id), { timeout: 30_000 })
    .toMatchObject({ activity: "idle", wait: { checkBack: { waitingFor: PRIORITY_NOTICE_WAIT } } });
  const waiting = saved(task.id)?.wait;
  expect(waiting).toMatchObject({ gate_kind: "at-time" });

  // Before the raise: a new title, then the priority the task already has.
  const told = crewmateTold().length;
  await send(askTitle(task.key, NEW_TITLE));
  await expect.poll(async () => (await taskNow(task.id))?.title).toBe(NEW_TITLE);
  await send(askPriority(task.key, 2));
  await expect
    .poll(() => bodies().some((body) => body.includes(`${task.key} is unchanged.`)))
    .toBe(true);

  // The raise: one notice, and the crewmate's plain answer ends nothing.
  await send(askPriority(task.key, 0));
  await expect.poll(notices, { timeout: 30_000 }).toEqual(["normal (P2) -> urgent (P0)"]);
  await expect.poll(() => saved(task.id)).toEqual({ activity: "idle", wait: waiting });

  // The lowering: one more, from the level it was last told.
  await send(askPriority(task.key, 3));
  await expect
    .poll(notices, { timeout: 30_000 })
    .toEqual(["normal (P2) -> urgent (P0)", "urgent (P0) -> low (P3)"]);
  await expect.poll(() => saved(task.id)).toEqual({ activity: "idle", wait: waiting });

  // Only the two notices reached the crewmate, so neither other edit did.
  expect(crewmateTold()).toHaveLength(told + 2);
  // Its answers were no report: no first mate request carries them.
  await waitForFirstmateIdle(page);
  expect(
    bodies().filter(
      (body) => body.includes(FIRSTMATE_PERSONA) && body.includes(PRIORITY_NOTICE_ANSWER),
    ),
  ).toEqual([]);

  const evidence = test.info().outputPath("evidence");
  mkdirSync(evidence, { recursive: true });
  writeFileSync(
    join(evidence, "priority-notice-record.json"),
    JSON.stringify(
      {
        crewmateTold: crewmateTold().slice(told),
        waitBefore: waiting,
        waitAfter: saved(task.id)?.wait,
      },
      null,
      2,
    ),
  );
});
