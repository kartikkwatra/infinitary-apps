/**
 * Many conversations opening again at once, each on a turn of the main
 * thread of its own (INF-17249: on a record with 46 finished jobs a start
 * held the thread 3 s in one turn, and a computer with 28 running tasks
 * coming back held it 1.6 s). Each case drives a real CrewSupervisor, and
 * the second a real PlacedSessions over a stand-in for the connection, with
 * every answer landing in one turn, as frames that waited while the thread
 * was busy do.
 */
import { PROTOCOL_VERSION } from "@shared/ipc";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computerSelectors } from "../../../tests/helpers/accountSelectors";
import { fakeCrewmate, reboot, setup } from "../../../tests/helpers/crewHarness";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { servePlacedToCrew } from "../placed/homePlacedCrew";
import { PlacedSessions } from "../placed/placedSessions";
import { WorkDevices } from "../placed/workDevices";
import type { SessionSpec } from "../session/session";
import { JobStore } from "../storage/jobStore";
import { seedTask } from "../tasks/seedTask";
import type { CrewSupervisor } from "./crewSupervisor";

const THERE = "work-computer";
const MODEL = { provider: "openai-codex", id: "gpt-5.5" };
const TASKS = ["task-one", "task-two", "task-three", "task-four"];

let stopCounting = () => {};
afterEach(() => stopCounting());

/** What happened to each task, and in which turn of the event loop. */
function journal() {
  let turn = 0;
  let counting = true;
  const next = () => {
    turn += 1;
    if (counting) setImmediate(next);
  };
  setImmediate(next);
  stopCounting = () => {
    counting = false;
  };
  const entries: { what: string; task: string; turn: number }[] = [];
  const of = (what: string) => entries.filter((entry) => entry.what === what);
  return {
    note: (what: string, task: string) => void entries.push({ what, task, turn }),
    tasks: (what: string) => of(what).map((entry) => entry.task),
    turns: (what: string) => of(what).map((entry) => entry.turn),
    at: (what: string, task: string) =>
      entries.findIndex((entry) => entry.what === what && entry.task === task),
  };
}

/** Answers that wait until every task's ask is in, then land in one turn. */
function together() {
  const waiting: (() => void)[] = [];
  return {
    answer: () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
      }),
    land: async (count: number) => {
      await vi.waitFor(() => expect(waiting).toHaveLength(count));
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

const eachOnItsOwnTurn = (turns: readonly number[]) => {
  expect(turns).toHaveLength(TASKS.length);
  expect(new Set(turns).size, `turns ${turns.join(", ")}`).toBe(TASKS.length);
};

describe("a start that finds many finished jobs", () => {
  it("opens and wakes each job's crewmate on a turn of its own, in the order the jobs began, each told once", async () => {
    const h = setup(fakeCrewmate());
    const jobs = new JobStore(h.db);
    for (const [index, id] of TASKS.entries()) {
      seedTask(h.tasks, {
        id,
        title: `Run suite ${index + 1}`,
        status: "idle",
        sessionFile: `/sessions/${id}.jsonl`,
        worktreeDir: `/worktrees/${id}`,
      });
      jobs.keep({
        id: `job-${id}`,
        ownerId: id,
        command: "pnpm test",
        startedAt: 1_000 + index,
        stoppedAt: 60_000,
      });
    }
    const { note, tasks, turns } = journal();
    const opens = together();
    const prompts: string[] = [];
    const fresh = reboot(h, async (spec: SessionSpec) => {
      const task = spec.owner;
      note("open", task);
      await opens.answer();
      const crewmate = fakeCrewmate({
        owner: task,
        resume: { backend: "pi", sessionFile: `/sessions/${task}.jsonl` },
      });
      const { prompt } = crewmate;
      crewmate.prompt = (text, images, order) => {
        note("prompt", task);
        prompts.push(text);
        return prompt(text, images, order);
      };
      return crewmate;
    });

    fresh.jobEnds.recover();
    await opens.land(TASKS.length);
    await vi.waitFor(() => expect(prompts).toHaveLength(TASKS.length));

    eachOnItsOwnTurn(turns("open"));
    eachOnItsOwnTurn(turns("prompt"));
    expect(tasks("prompt")).toEqual(TASKS);
    expect(prompts).toEqual(
      TASKS.map((id) =>
        expect.stringContaining(`[job] background job job-${id} did not finish: "pnpm test"`),
      ),
    );
    await fresh.disposeAll();
    await h.supervisor.disposeAll();
  });
});

/** A computer that runs work holding every task's conversation, over a stand-in connection. */
function workComputerWorld() {
  const h = setup(fakeCrewmate());
  for (const [index, id] of TASKS.entries())
    seedTask(h.tasks, {
      id,
      title: `Sort shelf ${index + 1}`,
      status: "idle",
      deviceId: THERE,
      sessionFile: `/there/${id}.jsonl`,
      model: MODEL,
    });
  const events = journal();
  const opens = together();
  /** Whether that computer holds the conversations open: not once it restarted. */
  let holds = true;
  let hear: (contact: { deviceId: string; contact: "in-reach" | "gone" }) => void = () => {};
  const devices = new WorkDevices();
  devices.attach({
    ask: async (_deviceId, channel, args) => {
      if (channel === "inf:session:roster")
        return {
          tasksDir: "/there/tasks",
          worktreesDir: "/there/worktrees",
          browsers: false,
          taskCommands: true,
          tasks: TASKS.map((task) => ({
            task,
            open: holds,
            closed: false,
            seq: 0,
            workingCopy: true,
          })),
        };
      // Each contact's first ask, before the roster.
      if (channel === "inf:session:release-update") return { stopped: [], withdrawn: [] };
      const { task } = (args as { task: string }[])[0] ?? { task: "" };
      if (channel === "inf:session:open") {
        await opens.answer();
        return {
          state: {
            sessionId: `there-${task}`,
            backend: "pi",
            model: MODEL,
            controlProfile: PI_CONTROL_PROFILE,
            streaming: false,
            resume: `/there/${task}.jsonl`,
          },
        };
      }
      if (channel === "inf:session:prompt") events.note("prompt", task);
      return new Promise(() => {});
    },
    onWorkDevice: (heard) => {
      hear = heard;
      return () => {};
    },
    onViewDevice: () => () => {},
    onWorkVersion: (heard) => {
      heard(THERE, {
        contract: PROTOCOL_VERSION,
        takesWork: true,
        changes: [...CONTRACT_CHANGES.names],
      } as Parameters<typeof heard>[1]);
      return () => {};
    },
  });
  const accountSelectors = computerSelectors(() => null);
  const placed = new PlacedSessions({
    selectors: () => accountSelectors,
    tasks: h.tasks,
    paths: h.paths,
    devices,
    profiles: { pi: PI_CONTROL_PROFILE },
    deviceName: () => "Work computer",
    projectName: () => undefined,
    broadcastEvent: () => {},
    now: () => Date.now(),
    log: () => {},
  });
  const supervisor: CrewSupervisor = reboot(h, async () => fakeCrewmate(), {
    machines: placed,
    tasks: h.tasks,
    inbox: h.inbox,
  });
  const reopened = supervisor.placedReopened.bind(supervisor);
  supervisor.placedReopened = (task) => {
    events.note("reopened", task);
    reopened(task);
  };
  servePlacedToCrew({
    placed,
    supervisor,
    workDevices: devices as never,
    ticker: { register: () => () => {} } as never,
    leftovers: { decideKept: async () => undefined } as never,
  });
  return {
    h,
    supervisor,
    placed,
    events,
    opens,
    contact: (contact: "in-reach" | "gone") => hear({ deviceId: THERE, contact }),
    /** That computer in reach, every task's conversation open and at rest. */
    connected: async () => {
      hear({ deviceId: THERE, contact: "in-reach" });
      // A task's folder there is known once what that computer holds is read.
      await placed.settled();
      const adopted = Promise.all(TASKS.map((task) => supervisor.adoptPlaced(task)));
      await opens.land(TASKS.length);
      await adopted;
    },
    restart: () => {
      holds = false;
    },
  };
}

describe("a computer coming back with many tasks", () => {
  it("hands on each lane's words on a turn of its own when it held every conversation open", async () => {
    const world = workComputerWorld();
    const { h, supervisor, events } = world;
    await world.connected();

    world.contact("gone");
    for (const task of TASKS) await supervisor.steer.steerCrewmate(task, `Now shelf ${task}`);
    expect(events.tasks("prompt")).toEqual([]);
    world.contact("in-reach");
    await vi.waitFor(() => expect(events.tasks("prompt")).toHaveLength(TASKS.length));

    eachOnItsOwnTurn(events.turns("prompt"));
    expect(events.tasks("prompt").toSorted()).toEqual(TASKS.toSorted());
    await supervisor.disposeAll();
    await h.supervisor.disposeAll();
  });

  it("takes each conversation it reopened and hands on each lane's words on a turn of its own, an event sent behind a reopen's answer after it", async () => {
    const world = workComputerWorld();
    const { h, supervisor, placed, events, opens } = world;
    await world.connected();

    world.contact("gone");
    world.restart();
    for (const task of TASKS) await supervisor.steer.steerCrewmate(task, `Now shelf ${task}`);
    expect(events.tasks("prompt")).toEqual([]);
    world.contact("in-reach");
    await opens.land(TASKS.length);
    // The next read of the connection, with most of the answers still to be taken.
    await new Promise((resolve) => setImmediate(resolve));
    const taken = Promise.all(
      TASKS.map(async (task) => {
        await placed.answer(THERE, "inf:work:events", {
          task,
          events: [
            {
              seq: 1,
              at: Date.now(),
              event: { type: "assistant_delta", taskId: task, text: "Back" },
            },
          ],
        });
        events.note("event taken", task);
      }),
    );
    await vi.waitFor(() => expect(events.tasks("prompt")).toHaveLength(TASKS.length));
    await taken;

    eachOnItsOwnTurn(events.turns("reopened"));
    eachOnItsOwnTurn(events.turns("prompt"));
    expect(events.tasks("prompt").toSorted()).toEqual(TASKS.toSorted());
    for (const task of TASKS)
      expect(events.at("event taken", task)).toBeGreaterThan(events.at("reopened", task));
    await supervisor.disposeAll();
    await h.supervisor.disposeAll();
  });
});
