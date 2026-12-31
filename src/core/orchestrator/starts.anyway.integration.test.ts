/**
 * Who may start a task that waits for room anyway (INF-18586, from outside
 * issue #929; docs/routing.md, "Starting a task that waits for room"), as a
 * bounded check on a real CrewSupervisor through the crew harness:
 *
 *   A start passes the room wait only on the captain's Start now while the
 *   task waits for a computer it could start on, for that one start, or once
 *   the captain's words are saved as the `room-wait` override, for every
 *   start after. The captain's first Start, the first mate's start, its start
 *   because a message of the captain's asked (a relayed start) and the ready
 *   sweep never pass it.
 *
 * Every order of up to three of these six moves, on a task in the backlog
 * and on a queued one, while the wait names a computer Start now would take
 * and while it names none. Placement answers every start with that wait, so
 * no permission is hidden by a start that went through; what each move told
 * it is what the check reads. The words are seeded there; the last test
 * records them through update_task and starts through real placement.
 */
import { execFileSync } from "node:child_process";
import * as m from "@shared/i18n/messages.generated";
import { AUTOMATIC_COMPUTER, type PlacementWait } from "@shared/placement";
import { expect, it, vi } from "vitest";
import { CRITICAL, world } from "../../../tests/helpers/automaticPlacementWorld";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { createTaskTools } from "../pi/taskTools";
import { piToolsOf } from "../pi/toolSpec";
import type { AutomaticPlacement } from "../placed/automaticPlacement";
import type { ComputerResourceFeed } from "../placed/computerResourceFeed";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { type FirstmateTaskToolsHost, firstmateTaskTools } from "./firstmateTaskTools";
import { NO_AUTHORITY } from "./turnSources";

fakeCrewTimersEachTest();

const MOVES = [
  "captain's Start",
  "first mate's start",
  "relayed start",
  "ready sweep",
  "Start now",
  "words",
];
type Move = (typeof MOVES)[number];
const ORDERS: Move[][] = [1, 2, 3].flatMap((length) =>
  Array.from({ length }).reduce<Move[][]>(
    (orders) => orders.flatMap((order) => MOVES.map((move) => [...order, move])),
    [[]],
  ),
);
/** A wait for memory as placement saves it, with the computer Start now would take and without. */
const ROOM: PlacementWait = {
  kind: "room",
  words: "Waiting for a computer with enough spare memory. Existing work stays where it started.",
  said: { m: "placeSpareMemoryWait" },
};
const WAITS: Record<string, PlacementWait> = {
  "a computer refused for room alone": {
    ...ROOM,
    start_now: { computer: "Kun's Mac mini", short: "warning" },
  },
  "every computer refused for more than room": ROOM,
};

/** The ledger project on a host, its tasks started on Automatic. */
async function automaticLedger(repos: ReturnType<typeof setup>["repos"]) {
  const dir = scratchDir("infinitary-start-anyway-");
  execFileSync("git", ["-C", dir, "init", "--initial-branch=main"]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/o/ledger.git"]);
  const { repo } = await repos.setup({ kind: "adopt", path: dir, name: "ledger" });
  repos.setRunsOn(repo.id, AUTOMATIC_COMPUTER);
  return repo;
}

it("passes the room wait only on the captain's Start now or saved words, in every order", async () => {
  let answer = ROOM;
  const asked: { task: string; anyway: boolean }[] = [];
  const { supervisor, repos, tasks, inbox } = setup(fakeCrewmate(), {
    automatic: {
      choose: async (record, _repo, _prompt, _shape, options) => {
        asked.push({ task: record.id, anyway: options?.anyway === true });
        return { wait: answer };
      },
    },
  });
  // A first mate that cannot answer: every start goes straight to placement.
  supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
    firstmateCannotAnswer: () => "your first mate is paused",
    retryConverse: vi.fn(),
  });
  const repo = await automaticLedger(repos);

  const wrong: string[] = [];
  const passed = { "Start now": 0, words: 0, waited: 0, refused: 0 };
  let cases = 0;
  for (const [waits, wait] of Object.entries(WAITS))
    for (const policy of ["on-request", "when-ready"] as const)
      for (const order of ORDERS) {
        cases += 1;
        answer = wait;
        const id = `case-${cases}`;
        seedTask(tasks, {
          id,
          title: "Fix the ledger footer",
          repoId: repo.id,
          status: "queued",
          startPolicy: policy,
        });
        let words = false;
        let compared = false;
        for (const [step, move] of order.entries()) {
          const before = asked.length;
          let refusal: string | undefined;
          if (move === "captain's Start") supervisor.hostOps.runTaskOp(id, "start-task");
          else if (move === "first mate's start") await supervisor.starts.startQueuedNow(id);
          else if (move === "relayed start")
            await supervisor.starts.startQueuedNow(id, { captainAsked: true });
          else if (move === "Start now") refusal = supervisor.hostOps.runTaskOp(id, "start-anyway");
          else if (move === "words") {
            words = true;
            seedDelivery(tasks, id, {
              override: {
                words: "Start it anyway",
                holds: ["room-wait"],
                until: "task",
                at: Date.now(),
              },
            });
          } else {
            vi.setSystemTime(Date.now() + 60_000);
            await supervisor.watch.sweepGates(Date.now());
          }
          await tick();
          const starts = asked.slice(before).filter(({ task }) => task === id);
          const offered = compared && wait.start_now !== undefined;
          const may = words || (move === "Start now" && offered);
          const at = `${waits} / ${policy} / ${order.slice(0, step + 1).join(", ")}`;
          for (const { anyway } of starts)
            if (anyway !== may) wrong.push(`${at}: anyway ${anyway}`);
          if (move === "Start now") {
            if (offered !== starts.length > 0) wrong.push(`${at}: ${starts.length} starts`);
            if (refusal !== (offered ? undefined : m.taskMoveNoRoomWait()))
              wrong.push(`${at}: answered ${refusal}`);
          }
          if (starts.length) {
            compared = true;
            passed[!may ? "waited" : words ? "words" : "Start now"] += 1;
          } else if (refusal) passed.refused += 1;
        }
        tasks.close(id, { status: "dropped", reason: "cancelled", actor: "host", text: "done" });
      }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(1032);
  // Each kind of move is reached, so no order passes by starting nothing.
  expect(Math.min(...Object.values(passed))).toBeGreaterThan(20);
  await supervisor.disposeAll();
}, 120_000);

// Intent: INF-18586's goal, a soft hold "passed by the override citing the captain's words";
// an override names its holds, so one of another hold passes no room wait.
it.each([
  ["room-wait", "starts"],
  ["load-line", "waits"],
] as const)("a waiting task whose %s hold the captain's words pass %s", async (hold, outcome) => {
  const said = "Start it anyway, whatever the memory says.";
  let placement: AutomaticPlacement | undefined;
  const { supervisor, repos, tasks, inbox } = setup(fakeCrewmate(), {
    automatic: {
      choose: async (...asked) => placement?.choose(...asked),
      startRan: (id) => placement?.startRan(id),
    },
  });
  const repo = await automaticLedger(repos);
  const short = world(undefined, {
    tasks,
    repo: () => repos.get(repo.id),
    resources: {
      onSample: () => () => {},
      readCurrent: async () => {},
      snapshot: () => ({ computers: [{ computerId: null, reading: CRITICAL }] }),
      sampledAt: () => undefined,
    } as unknown as ComputerResourceFeed,
  });
  placement = short.placement;
  const task = seedTask(tasks, {
    id: "footer",
    title: "Fix the ledger footer",
    repoId: repo.id,
    status: "queued",
    startPolicy: "when-ready",
  });
  const updateTask = piToolsOf(
    createTaskTools(
      firstmateTaskTools({
        options: { supervisor, tasks, inbox },
        turn: { replyFacts: {}, origin: "captain-turn" },
        authority: () => ({ ...NO_AUTHORITY, origin: "captain-turn", asked: [said] }),
        asks: { attach: () => {}, current: () => undefined, startOrigin: () => undefined },
        noteDelivery: () => {},
      } as unknown as FirstmateTaskToolsHost),
    ),
  ).find((entry) => entry.name === "update_task") as unknown as {
    execute(id: string, params: unknown): Promise<{ content: { text: string }[] }>;
  };
  const start = async () => {
    await updateTask.execute("start", { task: task.id, start_now: true });
    await vi.waitFor(() => expect(tasks.starts.startAttemptOf(task.id)).toBeFalsy());
  };
  const waits = () =>
    expect(tasks.get(task.id)).toMatchObject({
      status: "open",
      placement: null,
      shape: { placement_wait: { start_now: { short: "critical" } } },
    });
  try {
    await start();
    waits();

    await updateTask.execute("words", {
      task: task.id,
      override: { holds: [hold], until: "task" },
    });
    expect(tasks.get(task.id)?.delivery?.override).toMatchObject({ words: said, holds: [hold] });
    await start();
    if (outcome === "starts")
      expect(tasks.get(task.id)?.placement?.snapshot).toMatchObject({
        computerId: null,
        anyway: true,
      });
    else waits();
  } finally {
    short.dispose();
    await supervisor.disposeAll();
  }
});
