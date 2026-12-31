import { FIRSTMATE_SESSION_ID } from "@shared/firstmateSession";
import type { CrewMemoryEvent } from "@shared/load";
import type { ComputerResourcesView, ResourceObservation } from "@shared/resources";
import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import type { TypedWake } from "../orchestrator/wakes";
import { InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { attachComputerNotices } from "./computerNotices";

// #480, INF-11789's plan, part 2: when the kernel holds a task's programs at
// the crew's ceiling or stops one, the app tells that task's crewmate a typed
// fact and writes one Activity line; the crewmate decides what to do.
const observation: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "5e2d7a90-31c4-4b8f-a6e2-0c9d8b7f1a34",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 2, idleFraction: 0.12 },
  memory: {
    totalBytes: 3_031_814_144,
    freeBytes: 88_211_456,
    availableBytes: 301_993_984,
    memoryPressure: "warning",
  },
};
// What the lab VM's watch kept when a runaway ran into the ceiling (crewMemory.test.ts).
const held: CrewMemoryEvent = {
  id: "mfz3k1-1",
  taskId: "795ec4ec",
  kind: "held",
  program: "python3 hog.py 32",
  memoryBytes: 600_059_904,
  ceilingBytes: 1_421_201_408,
  agoMs: 4_000,
};

function home() {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const inbox = new InboxStore(db);
  const task = seedTask(tasks, { id: "795ec4ec", title: "Run the test suite", status: "running" });
  return { db, tasks, inbox, task };
}

function attach(h: ReturnType<typeof home>) {
  const steered: { taskId: string; wake: TypedWake }[] = [];
  let observe!: (view: ComputerResourcesView) => void;
  attachComputerNotices(
    {
      computerResources: { acknowledgeDisk: () => {} },
      computerResourceFeed: { snapshot: () => ({ computers: [] }) },
      attachPressure: (full) => {
        observe = full;
      },
    },
    {
      tasks: h.tasks,
      inbox: h.inbox,
      here: { list: async () => ({ stops: [], programs: [], runs: [], kept: [] }) },
      moves: {
        readMoveOptions: async () => ({ ok: false as const, text: "" }),
        eligibility: { moveWouldWaitFor: () => [] },
      },
      work: { ask: async () => undefined, inReach: () => false, takesCurrentWork: () => false },
      notify: () => null,
      steer: () => undefined,
      steerProgram: (taskId, wake) => steered.push({ taskId, wake }),
      steerOverAsk: () => undefined,
      broadcast: () => {},
    },
  );
  const view = (events: CrewMemoryEvent[], scheduler?: "off"): ComputerResourcesView => ({
    computers: [
      {
        computerId: "lab-vm",
        label: "Lab VM",
        reading: { status: "fresh", observation, ageMs: 0 },
        load: {
          status: "fresh",
          runs: [],
          ...(scheduler && { scheduler }),
          crew: { ceilingBytes: 1_421_201_408, events },
        },
      },
    ],
  });
  return {
    steered,
    observe: (events: CrewMemoryEvent[], scheduler?: "off") => observe(view(events, scheduler)),
  };
}

it("tells a task's crewmate once, and writes one Activity line, for each thing the kernel did", () => {
  const h = home();
  try {
    const first = attach(h);
    const firstMates: CrewMemoryEvent = { ...held, id: "mfz3k1-2", taskId: FIRSTMATE_SESSION_ID };
    first.observe([held, firstMates]);
    // The same reading again, as the feed sends every two seconds.
    first.observe([held, firstMates]);
    expect(first.steered).toEqual([
      {
        taskId: "795ec4ec",
        wake: {
          facts: {
            kind: "crew-memory",
            label: "Lab VM",
            event: "held",
            program: "python3 hog.py 32",
            memoryBytes: 600_059_904,
            ceilingBytes: 1_421_201_408,
          },
        },
      },
    ]);
    const stopped: CrewMemoryEvent = {
      id: "mfz3k1-3",
      taskId: "795ec4ec",
      kind: "stopped",
      memoryBytes: 424_550_400,
      ceilingBytes: 1_421_201_408,
      agoMs: 0,
    };
    first.observe([held, firstMates, stopped]);
    expect(first.steered.map(({ wake }) => wake.facts)).toMatchObject([
      { event: "held" },
      { event: "stopped", memoryBytes: 424_550_400 },
    ]);
    expect(first.steered[1]?.wake.facts).not.toHaveProperty("program");
    const lines = h.tasks
      .timeline("795ec4ec")
      .filter((entry) => entry.kind === "note")
      .map((entry) => entry.text);
    expect(lines).toEqual([
      "Slowed python3 hog.py 32: memory limit reached",
      "Computer stopped a program: out of memory",
    ]);
    // After a restart the same reading tells nothing again.
    const again = attach(h);
    again.observe([held, firstMates, stopped]);
    expect(again.steered).toEqual([]);
  } finally {
    h.db.close();
  }
});

it("tells nothing to a task that is not open or active", () => {
  const h = home();
  try {
    const done = seedTask(h.tasks, { id: "0d0e0f10", title: "Dropped work", status: "cancelled" });
    const { steered, observe } = attach(h);
    observe([{ ...held, taskId: done.id }]);
    expect(steered).toEqual([]);
  } finally {
    h.db.close();
  }
});

// #480, INF-11789's plan, part 3: on a Windows PC the system refuses a task
// program more memory at the ceiling instead of slowing it.
it("tells a task's crewmate that Windows refused its program, in the refusal's own words", () => {
  const h = home();
  try {
    const { steered, observe } = attach(h);
    // What the reproduction PC's watch keeps when the hog crosses its 10,307,082,649-byte ceiling (windowsCrew.test.ts).
    observe([
      {
        id: "mj9x2c-1",
        taskId: "795ec4ec",
        kind: "held",
        refused: true,
        program: "powershell.exe -File hog.ps1",
        memoryBytes: 10_281_000_000,
        ceilingBytes: 10_307_082_649,
        agoMs: 0,
      },
    ]);
    expect(steered.map(({ wake }) => wake.facts)).toEqual([
      {
        kind: "crew-memory",
        label: "Lab VM",
        event: "held",
        refused: true,
        program: "powershell.exe -File hog.ps1",
        memoryBytes: 10_281_000_000,
        ceilingBytes: 10_307_082_649,
      },
    ]);
    const lines = h.tasks
      .timeline("795ec4ec")
      .filter((entry) => entry.kind === "note")
      .map((entry) => entry.text);
    expect(lines).toEqual([
      "Refused more memory to powershell.exe -File hog.ps1: memory limit reached",
    ]);
  } finally {
    h.db.close();
  }
});

// #3556: the crewmate reads what its refused run had committed, and is told to declare more in the
// heavy-run line only where that line is on, since with it off a declaration holds nothing back.
it.each([
  { scheduler: undefined, lineOff: undefined },
  { scheduler: "off" as const, lineOff: true },
])(
  "tells what a refused run had committed, with the line's scheduler $scheduler",
  ({ scheduler, lineOff }) => {
    const h = home();
    try {
      const { steered, observe } = attach(h);
      observe(
        [
          {
            id: "mj9x2c-1",
            taskId: "795ec4ec",
            kind: "held",
            refused: true,
            memoryBytes: 5_462_000_000,
            committedPeakBytes: 5_458_886_656,
            ceilingBytes: 13_739_488_051,
            agoMs: 0,
          },
        ],
        scheduler,
      );
      const [told] = steered.map(({ wake }) => wake.facts);
      expect(told).toMatchObject({ committedPeakBytes: 5_458_886_656 });
      expect((told as { lineOff?: true }).lineOff).toBe(lineOff);
    } finally {
      h.db.close();
    }
  },
);
