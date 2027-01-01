import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type CrewGroups, type CrewProgram, resetCrewGroups, startCrewGroups } from "../crewGroups";
import { CrewMemory, HELD_QUIET_MS, oomdStoppedUnits } from "./crewMemory";
import { startCrewWatch } from "./crewWatch";
import slowing from "./fixtures/crewSlowing.json";

// #480, INF-11789's plan, part 2: when a task's group counts the kernel stopping
// a program, or the crew is held at its ceiling, the app tells that task's
// crewmate. Every file below was read from a disposable Ubuntu 24.04 VM
// (systemd 255) while a task program ran into the crew's ceiling.
const CREW =
  "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/infinitary.slice/infinitary-crew.slice";
const groups: CrewGroups = {
  kind: "on",
  crewFolder: CREW,
  systemdRun: "/usr/bin/systemd-run",
  runtimeDir: "/run/user/1000",
  oomPolicy: true,
  totalBytes: 3_031_814_144,
  reserveBytes: 1_610_612_736,
  ceilingBytes: 1_421_201_408,
  highBytes: 1_279_081_267,
  swapMaxBytes: 177_650_176,
};
const events = (high: number, kills = 0, max = 0) =>
  `low 0\nhigh ${high}\nmax ${max}\noom ${kills}\noom_kill ${kills}\noom_group_kill 0\nsock_throttled 0\n`;
const pressure = (avg10: string, total: number) =>
  `some avg10=${avg10} avg60=10.30 avg300=2.25 total=${total}\nfull avg10=${avg10} avg60=10.30 avg300=2.25 total=${total}\n`;

function watch(programs: CrewProgram[], oomd: string[] = []) {
  const files = new Map<string, string>();
  const clock = { now: 1_000_000 };
  const kept: unknown[] = [];
  const asked: string[][] = [];
  const memory = new CrewMemory({
    files: {
      read: (path) => files.get(path),
      folders: (path) =>
        path === CREW
          ? [
              ...new Set(
                [...files.keys()].map((file) => file.slice(CREW.length + 1).split("/")[0]),
              ),
            ].filter((name): name is string => name?.endsWith(".slice") === true)
          : [],
    },
    now: () => clock.now,
    run: "lab",
    programs: () => programs,
    forget: () => {},
    groups: () => groups,
    refresh: () => {},
    oomdStopped: async (units) => {
      asked.push(units);
      return units.filter((unit) => oomd.includes(unit));
    },
    onEvent: (event) => kept.push(event),
  });
  return { memory, files, clock, kept, asked };
}

describe("the crew's memory watch", () => {
  it("tells a task held at the ceiling once for the stretch it is held", async () => {
    const hog: CrewProgram = {
      owner: "fxheld",
      program: "python3 hog.py 32",
      unit: "infinitary-task-fxheld-a1b2c3d4",
      started: 0,
    };
    const { memory, files, clock, kept } = watch([hog]);
    const task = `${CREW}/infinitary-crew-fxheld.slice`;
    const scope = `${task}/infinitary-crew-fxheld-relief.slice/infinitary-task-fxheld-a1b2c3d4.scope`;
    // The runaway's first look: nothing held yet.
    files.set(`${CREW}/memory.events`, events(0));
    files.set(`${task}/memory.events`, events(0));
    files.set(`${task}/memory.pressure`, pressure("0.00", 0));
    files.set(`${task}/memory.current`, "126418944\n");
    files.set(`${scope}/memory.events`, events(0));
    files.set(`${scope}/memory.current`, "126156800\n");
    await memory.look();
    expect(kept).toEqual([]);
    // Twelve seconds in: the crew slice counted 5,074 high events and the task stalled 7.9 s.
    clock.now += 5_000;
    files.set(`${CREW}/memory.events`, events(5074));
    files.set(`${task}/memory.pressure`, pressure("44.18", 7_902_793));
    files.set(`${task}/memory.current`, "600059904\n");
    files.set(`${scope}/memory.current`, "599797760\n");
    await memory.look();
    expect(kept).toEqual([
      {
        id: "lab-1",
        taskId: "fxheld",
        kind: "held",
        program: "python3 hog.py 32",
        memoryBytes: 600_059_904,
        ceilingBytes: 1_421_201_408,
        agoMs: 0,
      },
    ]);
    // Still held five seconds later: the same stretch, nothing new.
    clock.now += 5_000;
    files.set(`${CREW}/memory.events`, events(6858));
    files.set(`${task}/memory.pressure`, pressure("49.52", 11_241_488));
    await memory.look();
    expect(kept).toHaveLength(1);
    // Held again after a quiet stretch longer than HELD_QUIET_MS: news again.
    clock.now += HELD_QUIET_MS + 5_000;
    await memory.look();
    clock.now += 5_000;
    files.set(`${CREW}/memory.events`, events(7917));
    files.set(`${task}/memory.pressure`, pressure("49.52", 12_441_488));
    await memory.look();
    expect(kept).toHaveLength(2);
    expect(memory.reading()).toMatchObject({
      ceilingBytes: 1_421_201_408,
      events: [{ id: "lab-1" }, { id: "lab-2", agoMs: 0 }],
    });
  });

  it("names the program whose scope ended when its task's slice counts a stop", async () => {
    const holder: CrewProgram = {
      owner: "fxstop",
      program: "python3 hold.py 400",
      unit: "infinitary-task-fxstop-9a8b7c6d",
      started: 0,
    };
    const sleeper: CrewProgram = {
      owner: "fxstop",
      program: "sleep 600",
      unit: "infinitary-task-fxstop-1f2e3d4c",
      started: 0,
    };
    const { memory, files, clock, kept, asked } = watch([holder, sleeper]);
    const task = `${CREW}/infinitary-crew-fxstop.slice`;
    const held = `${task}/infinitary-crew-fxstop-relief.slice/infinitary-task-fxstop-9a8b7c6d.scope`;
    const sleeping = `${task}/infinitary-crew-fxstop-relief.slice/infinitary-task-fxstop-1f2e3d4c.scope`;
    files.set(`${CREW}/memory.events`, events(0));
    files.set(`${task}/memory.events`, events(0));
    files.set(`${task}/memory.pressure`, pressure("0.00", 0));
    files.set(`${task}/memory.current`, "425512960\n");
    files.set(`${held}/memory.events`, events(0));
    files.set(`${held}/memory.current`, "424550400\n");
    files.set(`${sleeping}/memory.events`, events(0));
    files.set(`${sleeping}/memory.current`, "172032\n");
    await memory.look();
    // The kernel stopped the holder: its scope is gone and the slice counted the stop.
    clock.now += 5_000;
    files.delete(`${held}/memory.events`);
    files.delete(`${held}/memory.current`);
    files.set(`${CREW}/memory.events`, events(10054, 2, 37));
    files.set(`${task}/memory.events`, events(10054, 2, 37));
    files.set(`${task}/memory.current`, "172032\n");
    await memory.look();
    expect(kept).toEqual([
      {
        id: "lab-1",
        taskId: "fxstop",
        kind: "stopped",
        program: "python3 hold.py 400",
        memoryBytes: 424_550_400,
        ceilingBytes: 1_421_201_408,
        agoMs: 0,
      },
    ]);
    // The journal was asked about the ended scope, and named no systemd-oomd stop.
    expect(asked).toEqual([["infinitary-task-fxstop-9a8b7c6d.scope"]]);
  });

  it("tells the task whose program systemd-oomd stopped, which no memory.events counts", async () => {
    const hog: CrewProgram = {
      owner: "fxheld",
      program: "python3 hog.py 32",
      unit: "infinitary-task-fxheld-a1b2c3d4",
      started: 0,
    };
    const ended: CrewProgram = { ...hog, unit: "infinitary-task-fxheld-0b1c2d3e", program: "make" };
    const { memory, files, clock, kept } = watch(
      [hog, ended],
      ["infinitary-task-fxheld-a1b2c3d4.scope"],
    );
    const task = `${CREW}/infinitary-crew-fxheld.slice`;
    const relief = `${task}/infinitary-crew-fxheld-relief.slice`;
    files.set(`${CREW}/memory.events`, events(1484));
    files.set(`${task}/memory.events`, events(0));
    files.set(`${task}/memory.current`, "600059904\n");
    for (const program of [hog, ended]) {
      files.set(`${relief}/${program.unit}.scope/memory.events`, events(0));
      files.set(`${relief}/${program.unit}.scope/memory.current`, "599797760\n");
    }
    await memory.look();
    clock.now += 5_000;
    for (const program of [hog, ended]) {
      files.delete(`${relief}/${program.unit}.scope/memory.events`);
      files.delete(`${relief}/${program.unit}.scope/memory.current`);
    }
    files.set(`${task}/memory.current`, "20480\n");
    await memory.look();
    // The program that ended by itself is not told as stopped.
    expect(kept).toEqual([
      {
        id: "lab-1",
        taskId: "fxheld",
        kind: "stopped",
        program: "python3 hog.py 32",
        memoryBytes: 599_797_760,
        ceilingBytes: 1_421_201_408,
        agoMs: 0,
      },
    ]);
  });

  // The review's finding: the person's systemd keeps an emptied task slice and
  // its oom_kill count until they log out, so after the app restarts a stop
  // from before must not reach the task's freshly started programs.
  it("tells no stop an emptied slice counted before the app restarted", async () => {
    const programs: CrewProgram[] = [];
    const { memory, files, clock, kept } = watch(programs);
    const task = `${CREW}/infinitary-crew-fxagain.slice`;
    // The app's first look after a restart: the slice is empty and counts one earlier stop.
    files.set(`${CREW}/memory.events`, events(0));
    files.set(`${task}/memory.events`, events(0, 1));
    files.set(`${task}/memory.pressure`, pressure("0.00", 0));
    files.set(`${task}/memory.current`, "0\n");
    await memory.look();
    // The task starts its coding client again.
    const client: CrewProgram = {
      owner: "fxagain",
      program: "Claude Code",
      unit: "infinitary-task-fxagain-0d1e2f3a",
      started: clock.now,
    };
    programs.push(client);
    const scope = `${task}/infinitary-crew-fxagain-relief.slice/infinitary-task-fxagain-0d1e2f3a.scope`;
    files.set(`${scope}/memory.events`, events(0));
    files.set(`${scope}/memory.current`, "312475648\n");
    files.set(`${task}/memory.current`, "312475648\n");
    clock.now += 5_000;
    await memory.look();
    expect(kept).toEqual([]);
    // A stop in this run is still news.
    files.set(`${task}/memory.events`, events(0, 2));
    files.set(`${scope}/memory.events`, events(0, 1));
    clock.now += 5_000;
    await memory.look();
    expect(kept).toEqual([
      expect.objectContaining({ taskId: "fxagain", kind: "stopped", program: "Claude Code" }),
    ]);
  });

  it("tells no earlier stop when the task's client started before the watch's first look", async () => {
    const client: CrewProgram = {
      owner: "fxfirst",
      program: "Claude Code",
      unit: "infinitary-task-fxfirst-4b5c6d7e",
      started: 1_000_000,
    };
    const { memory, files, clock, kept } = watch([client]);
    const task = `${CREW}/infinitary-crew-fxfirst.slice`;
    const scope = `${task}/infinitary-crew-fxfirst-relief.slice/infinitary-task-fxfirst-4b5c6d7e.scope`;
    // The slice counts one stop from before the restart; the client is new.
    files.set(`${CREW}/memory.events`, events(0));
    files.set(`${task}/memory.events`, events(0, 1));
    files.set(`${task}/memory.pressure`, pressure("0.00", 0));
    files.set(`${task}/memory.current`, "312475648\n");
    files.set(`${scope}/memory.events`, events(0));
    files.set(`${scope}/memory.current`, "312475648\n");
    await memory.look();
    clock.now += 5_000;
    await memory.look();
    expect(kept).toEqual([]);
  });

  it("reads the units systemd-oomd stopped from the person's journal", () => {
    // `journalctl --user --output=json MESSAGE_ID=…` from the VM, fields trimmed.
    const journal = [
      '{"MESSAGE":"infinitary-task-fxheld-a1b2c3d4.scope: systemd-oomd killed 1 process(es) in this unit.","USER_UNIT":"infinitary-task-fxheld-a1b2c3d4.scope","_PID":"901","_COMM":"systemd","MESSAGE_ID":"d989611b15e44c9dbf31e3c81256e4ed","SYSLOG_IDENTIFIER":"systemd"}',
      '{"MESSAGE":"Started infinitary-task-fxheld-a1b2c3d4.scope - /usr/bin/python3 hog.py 32.","USER_UNIT":"infinitary-task-fxheld-a1b2c3d4.scope","MESSAGE_ID":"39f53479d3a045ac8e11786248231fbf"}',
      '{"MESSAGE":"infinitary-task-fxst',
    ].join("\n");
    expect(oomdStoppedUnits(journal)).toEqual(["infinitary-task-fxheld-a1b2c3d4.scope"]);
  });
});

// A crew past its slowing point with swap full stayed slowed for over an hour: every task's model
// client stuck, no program stopped. Another time a test outside the heavy-run line did it, filling
// in-memory files. Each reading below is a real kernel's (Linux 6.12, systemd 257), five seconds
// apart, from a crew held to 256 MiB, this watch running on it but where a name says nothing was
// lifted: one task's run, and beside it a program mapping 16 MiB of code (60 MiB if wide) and holding
// 40 MiB of its own. `columns` names a row's numbers, bytes but for the times and counts; a dash is
// a number that reading did not have.
describe("a crew the kernel only slows", () => {
  const RUN = "infinitary-crew-heavyrun.slice";
  type Held = Record<"anon" | "shmem" | "swap" | "current", number> &
    Partial<Record<"file" | "slab" | "refaults" | "max", number>>;
  type Reading = Held &
    Record<"seconds" | "high" | "max" | "fullStallUs", number> & { run: Held; other: Held };
  const recorded = (name: Exclude<keyof typeof slowing, "columns">) =>
    slowing[name].map((row) => {
      const cells = row.split(" ");
      const part = (prefix: string) =>
        Object.fromEntries(
          slowing.columns
            .split(" ")
            .flatMap((column, at) =>
              column.startsWith(prefix) && cells[at] !== "-"
                ? [[column.slice(prefix.length), Number(cells[at])]]
                : [],
            ),
        );
      return { ...part(""), run: part("run."), other: part("other.") } as Reading;
    });
  async function replay(
    readings: readonly Reading[],
    options: {
      lifted?: boolean;
      pressureOn?: boolean;
      activeCap?: number;
      /** A limit a person set on the run's task slice by hand. */
      personsCap?: number;
      /** When a program that an earlier version started first runs in the run's task. */
      earlierFrom?: number;
      /** What the crew may swap, where that is not the 32 MiB of the recordings. */
      swapMaxBytes?: number;
      local?: boolean;
      scenario?: "late task cap" | "crowded" | "only the earlier version's programs";
    } = {},
  ) {
    const { pressureOn = true, activeCap, personsCap, local = true, scenario } = options;
    const { earlierFrom = Number.POSITIVE_INFINITY, swapMaxBytes = 33_554_432 } = options;
    let lifted = options.lifted ?? false;
    const done: unknown[] = [];
    const files = new Map<string, string>();
    let seconds = 0;
    const memory = new CrewMemory({
      files: {
        read: (path) => files.get(path),
        folders: (path) => {
          if (path === CREW)
            return [
              RUN,
              "infinitary-crew-othertask.slice",
              ...(scenario === "crowded" ? ["infinitary-crew-thirdtask.slice"] : []),
            ];
          const relief = path.replace(/^.*\/(.*)\.slice$/, "$1-relief.slice");
          const earlier = path === `${CREW}/${RUN}` && seconds >= earlierFrom;
          return [relief, ...(earlier ? ["infinitary-task-heavyrun-5e1f0a7c.scope"] : [])];
        },
      },
      now: () => seconds * 1000,
      programs: () => [],
      groups: () => ({
        ...groups,
        ceilingBytes: 268_435_456,
        highBytes: 241_591_910,
        swapMaxBytes,
      }),
      refresh: () => {},
      easing: {
        lift: async (slice, taskMaxBytes) => {
          done.push({ seconds, limits: slice, to: taskMaxBytes });
          if (scenario !== "late task cap" || done.length > 1) lifted = true;
        },
        end: async (slices) => {
          done.push({ seconds, restore: slices });
          lifted = false;
        },
      },
    });
    for (const reading of readings) {
      seconds = reading.seconds;
      files.set(`${CREW}/memory.events`, events(reading.high, 0, reading.max));
      files.set(
        `${CREW}/memory.events.local`,
        local ? events(reading.high, 0, reading.max) : events(0),
      );
      files.set(`${CREW}/memory.max`, "268435456");
      files.set(`${CREW}/memory.high`, lifted ? "268435456" : "241590272");
      if (pressureOn) files.set(`${CREW}/memory.pressure`, pressure("0.00", reading.fullStallUs));
      for (const [folder, held] of [
        [CREW, reading],
        [`${CREW}/${RUN}`, reading.run],
        [`${CREW}/infinitary-crew-othertask.slice`, reading.other],
      ] as const) {
        const cache = "file" in held ? `file ${held.file}\nslab_reclaimable ${held.slab}\n` : "";
        const churn = "refaults" in held ? `workingset_refault_file ${held.refaults}\n` : "";
        files.set(
          `${folder}/memory.stat`,
          `anon ${held.anon}\nshmem ${held.shmem}\n${cache}${churn}`,
        );
        files.set(`${folder}/memory.current`, `${held.current}\n`);
        files.set(`${folder}/memory.swap.current`, `${held.swap}\n`);
      }
      for (const task of ["heavyrun", "othertask", "thirdtask"]) {
        const slice = `${CREW}/infinitary-crew-${task}.slice`;
        files.set(`${slice}/memory.max`, "max\n");
        files.set(`${slice}/infinitary-crew-${task}-relief.slice/memory.max`, "max\n");
      }
      // Every limit in the recordings is the app's own.
      const relief = `${CREW}/${RUN}/infinitary-crew-heavyrun-relief.slice/memory.max`;
      files.set(relief, `${activeCap ?? reading.run.max ?? "max"}\n`);
      if (scenario === "only the earlier version's programs") files.delete(relief);
      files.set(`${CREW}/${RUN}/memory.max`, `${personsCap ?? "max"}\n`);
      if (scenario === "crowded") {
        // Task charges from a three-task hold when the watch picked a victim. Replay
        // that ranking under sustained pressure with the largest already at the floor.
        for (const [name, anon, swap, current] of [
          [RUN, 183_431_168, 368_640, 184_008_704],
          ["infinitary-crew-othertask.slice", 32_452_608, 10_825_728, 32_948_224],
          ["infinitary-crew-thirdtask.slice", 23_130_112, 19_083_264, 23_941_120],
        ] as const) {
          files.set(`${CREW}/${name}/memory.stat`, `anon ${anon}\n`);
          files.set(`${CREW}/${name}/memory.current`, String(current));
          files.set(`${CREW}/${name}/memory.swap.current`, String(swap));
        }
      }
      await memory.look();
    }
    return done;
  }

  // The others get 13,421,773 bytes, half of the ceiling's last tenth, and the run what is left:
  // 268,435,456 less them, the crew's 263,933,952 or 252,547,072 and the run's own part of that.
  it.each([
    { fills: "in-memory files" as const, to: 212_644_659 },
    { fills: "own memory" as const, to: 216_838_963 },
  ])(
    "limits the task that holds the most $fills after 30 seconds stalled, and undoes it once there is room",
    async ({ fills, to }) => {
      expect(await replay(recorded(fills))).toEqual([
        { seconds: 37.5, limits: RUN, to },
        // The kernel has stopped the run; the other task's program runs on.
        { seconds: 42.5, restore: [RUN] },
        // The recording still shows the limit a look later, so restoration repeats.
        { seconds: 47.5, restore: [RUN] },
      ]);
    },
  );

  // On Debian all work was stalled for 14% of 30 seconds and at most 11% of swap was free from the
  // second slowed look on. The run ended by itself six seconds later: a limit helps nobody (#3131).
  it.each(["a short peak", "a short peak on Debian 13"] as const)(
    "leaves a run alone whose memory peak ends by itself (%s)",
    async (peak) => {
      expect(await replay(recorded(peak))).toEqual([]);
    },
  );

  // A kernel told not to swap (swappiness 0) can freeze a crew with swap left. Half of it is free
  // here, but all work was stalled for 54% of the 30 seconds, so slowing has failed all the same.
  it("ends a freeze with a strong stall although swap is left", async () => {
    const readings = recorded("own memory").filter((r) => r.seconds <= 37.5);
    expect(await replay(readings, { swapMaxBytes: 67_108_864 })).toEqual([
      { seconds: 37.5, limits: RUN, to: 216_838_963 },
    ]);
  });

  // A run holding 222 MiB left a neighbour rereading code even after the lift. Its own stall
  // and the crew's both stayed below 10% over the first 30 seconds. At the ceiling swap freed
  // up, but the neighbour still managed only one or two rounds instead of eleven per sample.
  it.each([true, false])(
    "gives the neighbour room even with low stalls (pressure accounting: %s)",
    async (pressureOn) => {
      expect(
        await replay(recorded("holding memory beside a wide program"), { pressureOn }),
      ).toEqual([
        { seconds: 37.5, limits: RUN, to: 244_794_163 },
        { seconds: 67.5, limits: RUN, to: 220_037_939 },
      ]);
    },
  );

  // Replay an unrelieved freeze at a lifted ceiling to check the task's share there.
  // At 42.5 seconds 2,920,448 bytes are left under the ceiling: 10,501,325 short of the others' part.
  it("takes more from the task that holds the most where a lifted crew is still stalled", async () => {
    expect(await replay(recorded("in-memory files, nothing lifted"), { lifted: true })).toEqual([
      { seconds: 42.5, limits: RUN, to: 223_141_888 - 10_501_325 },
    ]);
  });

  // The same continued pressure with a cap already applied must take another share from it,
  // even if the task has paged out and the crew appears to have room to raise that cap.
  it.each(["activeCap", "personsCap"])(
    "tightens an existing cap by the neighbours' share on a second relief (%s)",
    async (whose) => {
      const cap = recorded("in-memory files").find((reading) => reading.run.max !== undefined)?.run
        .max;
      if (!cap) throw new Error("Expected a recorded task limit");
      expect(
        await replay(recorded("in-memory files, nothing lifted"), { lifted: true, [whose]: cap }),
      ).toEqual([{ seconds: 42.5, limits: RUN, to: cap - 13_421_773 }]);
    },
  );

  it("resumes a failed slowing when the requested task cap first appears a look later", async () => {
    const readings = recorded("holding memory beside a wide program").filter(
      (r) => r.seconds <= 42.5,
    );
    expect(await replay(readings, { scenario: "late task cap" })).toEqual([
      { seconds: 37.5, limits: RUN, to: 244_794_163 },
      { seconds: 42.5, limits: RUN, to: 244_572_160 },
    ]);
  });

  it("skips the floor-capped holder and limits the next largest task in a crowded crew", async () => {
    expect(
      await replay(recorded("in-memory files, nothing lifted"), {
        lifted: true,
        activeCap: 1_048_576,
        scenario: "crowded",
      }),
    ).toEqual([
      { seconds: 42.5, limits: "infinitary-crew-othertask.slice", to: 32_948_224 - 10_501_325 },
    ]);
  });

  it("does not count events at a child limit as pressure at the crew limit", async () => {
    expect(
      await replay(
        recorded("own memory").filter((r) => r.seconds <= 37.5),
        { local: false },
      ),
    ).toEqual([]);
  });

  it("does not diagnose a freeze from near-full swap and low cache alone", async () => {
    // Without pressure accounting or a refault reading the recorded occupancy is not proof.
    expect(
      await replay(
        recorded("own memory").filter((r) => r.seconds <= 37.5),
        { pressureOn: false },
      ),
    ).toEqual([]);
  });

  // #3173: a person can limit a task by hand, and the app may take off only its own limit.
  it("leaves a limit a person set on a task alone while nothing is slowed", async () => {
    const calm = recorded("in-memory files").slice(0, 1);
    expect(await replay(calm, { personsCap: 16 * 1024 ** 3 })).toEqual([]);
  });

  // The relief limits only the task that fills the memory, never another in its place, and a
  // lift beside a program its limit does not hold would let the kernel stop any task.
  it.each([
    { runs: "alone", scenario: "only the earlier version's programs" as const },
    { runs: "beside one this version started", scenario: undefined },
  ])(
    "limits no task where the largest has a program an earlier version started, $runs",
    async ({ scenario }) => {
      const readings = recorded("own memory").filter((r) => r.seconds <= 37.5);
      expect(await replay(readings, { earlierFrom: 0, scenario })).toEqual([]);
    },
  );

  it("lifts nothing for a late task cap that does not hold the whole task", async () => {
    const readings = recorded("holding memory beside a wide program").filter(
      (r) => r.seconds <= 42.5,
    );
    expect(await replay(readings, { scenario: "late task cap", earlierFrom: 42.5 })).toEqual([
      { seconds: 37.5, limits: RUN, to: 244_794_163 },
      { seconds: 42.5, restore: [RUN] },
    ]);
  });

  it("takes off a limit an app that quit during the relief left on a task", async () => {
    const after = recorded("in-memory files").filter((reading) => reading.seconds === 47.5);
    expect(await replay(after)).toEqual([{ seconds: 47.5, restore: [RUN] }]);
  });
});

describe("the crew's memory watch for one run", () => {
  // `startCrewWatch` starts the crew's groups against the computer the tests
  // run on, which on a Linux runner would set its own crew slice's ceiling.
  // Started first with a Mac's answer, they stay off; the reset keeps that
  // answer from a later file in the same worker.
  beforeAll(async () => {
    resetCrewGroups();
    await startCrewGroups({
      platform: "darwin",
      uid: 501,
      env: {},
      read: () => undefined,
      exists: () => false,
      run: async () => ({ ok: false, out: "" }),
    });
  });
  afterAll(() => resetCrewGroups());

  // INF-15013: the run that starts a watch stops it as it ends, so the watch's
  // timer never outlives that run.
  it("looks every five seconds until its run stops it, and never after", () => {
    vi.useFakeTimers();
    const looks = vi.spyOn(CrewMemory.prototype, "look");
    try {
      // The crew job's file is read on Windows alone.
      const watch = startCrewWatch({ crewFile: "load/crew-jobs.json" });
      vi.advanceTimersByTime(10_000);
      expect(looks).toHaveBeenCalledTimes(2);
      watch.stop();
      vi.advanceTimersByTime(15_000);
      expect(looks).toHaveBeenCalledTimes(2);
    } finally {
      looks.mockRestore();
      vi.useRealTimers();
    }
  });
});
