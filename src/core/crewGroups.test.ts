import { afterEach, describe, expect, it } from "vitest";
import {
  type CrewHost,
  crewCeiling,
  crewCeilingBytes,
  crewGroups,
  crewLifted,
  crewLineBytes,
  crewPrograms,
  endLift,
  inTaskGroup,
  liftCrew,
  ownerWord,
  refreshCrewCeiling,
  resetCrewGroups,
  startCrewGroups,
} from "./crewGroups";

// #480, INF-11789's plan, part 2: on Linux, task programs start in a group of
// their own inside one crew slice held at a ceiling (the captain's "Hold them at
// a ceiling; stop one only if holding fails").
const GIB = 1024 ** 3;
const MANAGER = "/user.slice/user-1000.slice/user@1000.service";

const unit = (pressure: string, limit: number) =>
  `ManagedOOMMemoryPressure=${pressure}\nManagedOOMMemoryPressureLimit=${limit}\n`;
const UNWATCHED = [0, 0, 0, 0].map((limit) => unit("auto", limit)).join("\n");

// Read from a disposable Ubuntu 24.04 VM (systemd 255) with 3 GB of memory.
function ubuntuVm(
  changes: {
    files?: Record<string, string | undefined>;
    refuse?: string[];
    /** What `systemctl show` says systemd-oomd watches around the person's session. */
    oomd?: string;
  } = {},
) {
  const files: Record<string, string | undefined> = {
    "/proc/meminfo":
      "MemTotal:        2960756 kB\nMemFree:          1873420 kB\nSwapTotal:       4194300 kB\n",
    "/proc/self/cgroup": `0::${MANAGER}/app.slice/infinitary.service\n`,
    [`/sys/fs/cgroup${MANAGER}/cgroup.subtree_control`]: "cpu memory pids\n",
    "/sys/fs/cgroup/user.slice/memory.max": "max\n",
    "/sys/fs/cgroup/user.slice/user-1000.slice/memory.max": "max\n",
    [`/sys/fs/cgroup${MANAGER}/memory.max`]: "max\n",
    ...changes.files,
  };
  const calls: string[][] = [];
  const host: CrewHost = {
    platform: "linux",
    uid: 1000,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", XDG_RUNTIME_DIR: "/run/user/1000" },
    read: (path) => files[path],
    exists: (path) => path === "/usr/bin/systemd-run" && !changes.refuse?.includes("systemd-run"),
    run: async (file, args) => {
      calls.push([file, ...args]);
      const refused = (word: string) => changes.refuse?.includes(word) ?? false;
      if (args.some((arg) => arg.startsWith("--property=ManagedOOM")))
        return { ok: true, out: changes.oomd ?? UNWATCHED };
      if (args.includes("show"))
        return refused("show") ? { ok: false, out: "" } : { ok: true, out: `${MANAGER}\n` };
      if (args.includes("set-property")) return { ok: !refused("set-property"), out: "" };
      // systemd before 253 refuses OOMPolicy on a scope.
      if (args.includes("--property=OOMPolicy=continue") && refused("OOMPolicy"))
        return { ok: false, out: "" };
      return { ok: !refused("probe"), out: "" };
    },
  };
  return { host, files, calls };
}

afterEach(() => resetCrewGroups());

describe("the crew's ceiling", () => {
  it("keeps the larger of 1.5 GiB, a fifth of memory, or the app's memory and 1 GiB", () => {
    // The VM's 2,960,756 kB less the 1.5 GiB floor.
    expect(crewCeiling(2_960_756 * 1024, 0, 4 * GIB)).toEqual({
      totalBytes: 3_031_814_144,
      reserveBytes: 1_610_612_736,
      ceilingBytes: 1_421_201_408,
      highBytes: 1_279_081_267,
      swapMaxBytes: 473_733_802,
    });
    // A 16 GiB laptop keeps a fifth, 3.2 GiB.
    expect(crewCeiling(16 * GIB).ceilingBytes).toBe(13_743_895_347);
    // An app that has reached 3 GiB keeps 4 GiB.
    expect(crewCeiling(16 * GIB, 3 * GIB).ceilingBytes).toBe(12 * GIB);
    // An app at 12 GiB keeps no more than half: the crew is held, never stopped whole.
    expect(crewCeiling(16 * GIB, 12 * GIB).ceilingBytes).toBe(8 * GIB);
    // A computer with less than the floor gives the crew nothing.
    expect(crewCeiling(1 * GIB).ceilingBytes).toBe(0);
  });

  // The captain's approval of the load line plan, "crew programs may use 8.1 GB
  // of swap" (a third of the ceiling, never past half of the swap).
  it("gives the crew 8.1 GB of swap on a 32 GB computer, never past half of any computer's swap", () => {
    // A 32 GB laptop with a 15.1 GiB zram device, its /proc/meminfo in kB.
    const laptop = crewCeiling(31_673_448 * 1024, 0, 15_836_668 * 1024);
    // Half of its swap, under the third of its ceiling.
    expect(laptop.swapMaxBytes).toBe(8_108_374_016);
    // With as much swap as memory, a third of the ceiling is the smaller.
    expect(crewCeiling(8 * GIB, 0, 8 * GIB).swapMaxBytes).toBe(2_290_649_224);
    expect(crewCeiling(16 * GIB, 0, 16 * GIB).swapMaxBytes).toBe(4_581_298_449);
    // 8 GiB of swap beside 64 GiB of memory: half of the swap, not the 17 GiB share.
    expect(crewCeiling(64 * GIB, 0, 8 * GIB).swapMaxBytes).toBe(4 * GIB);
    expect(crewCeiling(16 * GIB).swapMaxBytes).toBe(0);
  });

  // Formal verification, bounded check: every memory size in 128 MiB steps up to
  // 64 GiB, against every app size in 256 MiB steps up to 8 GiB. The rule: the
  // crew's ceiling plus the reserve never passes the computer's memory, the
  // reserve is at least 1.5 GiB, a fifth of memory and the app's memory with
  // 1 GiB beside it until that reaches half of memory, so a growing app never
  // takes the crew below half of a computer past 3 GiB, and the slowing point
  // and swap sit at or under the ceiling.
  it("never lets the ceiling and the reserve add up past the computer's memory", () => {
    let cases = 0;
    for (let total = 0; total <= 64 * GIB; total += GIB / 8) {
      for (let peak = 0; peak <= 8 * GIB; peak += GIB / 4) {
        cases += 1;
        const at = `${total} bytes, app peak ${peak}`;
        const found = crewCeiling(total, peak, total);
        expect(found.reserveBytes, at).toBeGreaterThanOrEqual(1.5 * GIB);
        expect(found.reserveBytes, at).toBeGreaterThanOrEqual(total / 5);
        expect(found.reserveBytes, at).toBeGreaterThanOrEqual(Math.min(peak + GIB, total / 2));
        if (total >= 3 * GIB) expect(found.ceilingBytes, at).toBeGreaterThanOrEqual(total / 2 - 1);
        expect(found.ceilingBytes, at).toBeGreaterThanOrEqual(0);
        expect(found.ceilingBytes + found.reserveBytes, at).toBeLessThanOrEqual(
          Math.max(total, found.reserveBytes),
        );
        // Nothing beyond the reserve is held back: the crew gets the rest, to the byte.
        if (total > found.reserveBytes)
          expect(found.ceilingBytes + found.reserveBytes, at).toBeGreaterThan(total - 1);
        expect(found.highBytes, at).toBeLessThanOrEqual(found.ceilingBytes);
        expect(found.swapMaxBytes, at).toBeLessThanOrEqual(found.ceilingBytes);
      }
    }
    expect(cases).toBe(513 * 33);
  });
});

describe("starting the groups", () => {
  it("sets the crew slice and proves a scope starts where the person's systemd delegates memory", async () => {
    const { host, calls } = ubuntuVm();
    const found = await startCrewGroups(host);
    expect(found).toMatchObject({
      kind: "on",
      crewFolder: `/sys/fs/cgroup${MANAGER}/infinitary.slice/infinitary-crew.slice`,
      systemdRun: "/usr/bin/systemd-run",
      runtimeDir: "/run/user/1000",
      ceilingBytes: 1_421_201_408,
    });
    expect(calls).toEqual([
      ["systemctl", "--user", "show", "--property=ControlGroup", "--value"],
      [
        "systemctl",
        "--user",
        "set-property",
        "--runtime",
        "infinitary-crew.slice",
        "CPUWeight=20",
        "MemoryHigh=1279081267",
        "MemoryMax=1421201408",
        "MemorySwapMax=473733802",
      ],
      ["systemctl", "--user", "set-property", "--runtime", "infinitary.slice", "CPUWeight=20"],
      [
        "/usr/bin/systemd-run",
        "--user",
        "--scope",
        "--quiet",
        "--collect",
        "--slice=infinitary-crew.slice",
        "--unit=infinitary-probe",
        "--property=OOMPolicy=continue",
        "--",
        "true",
      ],
      [
        "systemctl",
        "show",
        "--property=ManagedOOMMemoryPressure,ManagedOOMMemoryPressureLimit",
        "--",
        "-.slice",
        "user.slice",
        "user-1000.slice",
        "user@1000.service",
      ],
    ]);
    expect(crewCeilingBytes()).toBe(1_421_201_408);
    // The heavy-run line gives out only up to where the kernel starts slowing the crew.
    expect(crewLineBytes()).toBe(1_279_081_267);
  });

  // #759: with Ubuntu's stock settings systemd-oomd watched the person's session
  // alone, and in 3 of 8 lab runs picked the app over the runaway in the crew.
  it("has systemd-oomd act on the crew alone, before the limit it holds the session to", async () => {
    const watchedAt = async (oomd: string) => {
      resetCrewGroups();
      const { host, calls } = ubuntuVm({ oomd });
      expect(await startCrewGroups(host)).toMatchObject({ kind: "on" });
      return calls.filter((call) => call.some((word) => word.startsWith("ManagedOOM")));
    };
    const crewAt = (percent: number) => [
      [
        "systemctl",
        "--user",
        "set-property",
        "--runtime",
        "infinitary-crew.slice",
        "ManagedOOMMemoryPressure=kill",
        `ManagedOOMMemoryPressureLimit=${percent}%`,
      ],
    ];
    const rest = [unit("auto", 0), unit("auto", 0), unit("auto", 0)];
    // Ubuntu 24.04's own answer: 50% on user@1000.service, as a share of 2^32.
    expect(await watchedAt([...rest, unit("kill", 2_147_483_648)].join("\n"))).toEqual(crewAt(25));
    // Watched with no limit of its own: systemd-oomd's 60%.
    expect(await watchedAt([...rest, unit("kill", 0)].join("\n"))).toEqual(crewAt(30));
    // The lowest of two counts: 80% on the session, 50% on the slice above it.
    expect(
      await watchedAt(
        [unit("auto", 0), unit("kill", 2_147_483_648), unit("kill", 3_435_973_837)].join("\n"),
      ),
    ).toEqual(crewAt(25));
    // Nothing watched: the app does not ask systemd-oomd to watch the crew.
    expect(await watchedAt(UNWATCHED)).toEqual([]);
  });

  // Formal verification, bounded check. The rule: wherever systemd-oomd watches
  // the session or a group above it, the crew's own limit is at most half of every
  // one of those, and where it watches none of them the crew is not watched either.
  // Half, since a limit that was only lower lost the race in 2 of 18 lab runs
  // (docs/helper/memory-guard.md).
  // Every choice of watched units, each in turn at every whole percent from 2 to
  // 100 with the others at 100; an unwatched unit's 1% must not count.
  it("always gives the crew at most half the limit of anything watched around it", async () => {
    let cases = 0;
    for (let watched = 0; watched < 16; watched += 1) {
      for (let at = 0; at < 4; at += 1) {
        for (let percent = 2; percent <= 100; percent += 1) {
          cases += 1;
          resetCrewGroups();
          const units = [0, 1, 2, 3].map((index) =>
            watched & (1 << index)
              ? // Rounded as systemd rounds a percentage it is given.
                unit("kill", Math.round(((index === at ? percent : 100) * (2 ** 32 - 1)) / 100))
              : unit("auto", 42_949_672),
          );
          const { host, calls } = ubuntuVm({ oomd: units.join("\n") });
          await startCrewGroups(host);
          const set = calls.flat().find((word) => /^ManagedOOMMemoryPressureLimit=/.test(word));
          const where = `units ${watched.toString(2)}, unit ${at} at ${percent}%`;
          if (watched === 0) {
            expect(set, where).toBeUndefined();
            continue;
          }
          const lowest = watched & (1 << at) ? percent : 100;
          const crew = Number(set?.match(/=(\d+)%$/)?.[1]);
          expect(crew, where).toBeGreaterThanOrEqual(1);
          expect(crew, where).toBeLessThanOrEqual(lowest / 2);
        }
      }
    }
    expect(cases).toBe(16 * 4 * 99);
  });

  it("sizes the ceiling from a container's limit above the person's systemd", async () => {
    const { host } = ubuntuVm({
      files: { "/sys/fs/cgroup/user.slice/user-1000.slice/memory.max": `${2 * GIB}\n` },
    });
    expect(await startCrewGroups(host)).toMatchObject({ kind: "on", ceilingBytes: 0.5 * GIB });
  });

  it("leaves every launch as part 1 starts it where a step is missing, naming the step", async () => {
    const off = async (setup: ReturnType<typeof ubuntuVm>, platform: NodeJS.Platform = "linux") => {
      resetCrewGroups();
      return startCrewGroups({ ...setup.host, platform });
    };
    expect(await off(ubuntuVm(), "darwin")).toEqual({ kind: "off", why: "not-linux" });
    expect(await off(ubuntuVm({ refuse: ["show"] }))).toEqual({
      kind: "off",
      why: "no-user-systemd",
    });
    expect(
      await off(
        ubuntuVm({ files: { [`/sys/fs/cgroup${MANAGER}/cgroup.subtree_control`]: "cpu pids\n" } }),
      ),
    ).toEqual({ kind: "off", why: "memory-not-delegated" });
    expect(await off(ubuntuVm({ refuse: ["systemd-run"] }))).toEqual({
      kind: "off",
      why: "no-systemd-run",
    });
    expect(await off(ubuntuVm({ refuse: ["set-property"] }))).toEqual({
      kind: "off",
      why: "slice-refused",
    });
    expect(await off(ubuntuVm({ refuse: ["probe"] }))).toEqual({
      kind: "off",
      why: "scope-refused",
    });
    expect(crewCeilingBytes()).toBeUndefined();
    expect(inTaskGroup("795ec4ec", "pnpm test", "/bin/sh", ["-c", "pnpm test"])).toBeUndefined();
  });

  it("lowers the ceiling as the app's own memory grows, never for page cache, and never raises it", async () => {
    const appStat = `/sys/fs/cgroup${MANAGER}/app.slice/infinitary.service/memory.stat`;
    const stat = (anon: number, file: number) => `anon ${anon}\nfile ${file}\nkernel 52428800\n`;
    const { host, files, calls } = ubuntuVm({
      files: {
        "/proc/meminfo": `MemTotal:       ${16 * 1024 * 1024} kB\n`,
        [appStat]: stat(GIB, 0),
      },
    });
    await startCrewGroups(host);
    expect(crewCeilingBytes()).toBe(13_743_895_347);
    // 6 GiB of page cache from git work in the app's group leaves the ceiling as it is.
    files[appStat] = stat(GIB, 6 * GIB);
    const before = calls.length;
    expect(await refreshCrewCeiling(host)).toBe(13_743_895_347);
    expect(calls.length).toBe(before);
    // 2.5 GiB of the app's own memory with 1 GiB beside it passes the fifth's 3.2 GiB.
    files[appStat] = stat(2.5 * GIB, 6 * GIB);
    expect(await refreshCrewCeiling(host)).toBe(12.5 * GIB);
    expect(calls.at(-1)).toContain(`MemoryMax=${12.5 * GIB}`);
    const sets = calls.length;
    files[appStat] = stat(GIB, 0);
    expect(await refreshCrewCeiling(host)).toBe(12.5 * GIB);
    expect(calls.length).toBe(sets);
  });

  // The review's finding: systemd takes OOMPolicy on a scope only from 253, so
  // Ubuntu 22.04 (249) and Debian 12 (252) refuse the first probe.
  it("starts scopes without OOMPolicy where systemd refuses it on a scope", async () => {
    const { host, calls } = ubuntuVm({ refuse: ["OOMPolicy"] });
    expect(await startCrewGroups(host)).toMatchObject({ kind: "on", oomPolicy: false });
    expect(calls.findLast((call) => call[0] === "/usr/bin/systemd-run")).toEqual([
      "/usr/bin/systemd-run",
      "--user",
      "--scope",
      "--quiet",
      "--collect",
      "--slice=infinitary-crew.slice",
      "--unit=infinitary-probe",
      "--",
      "true",
    ]);
    const started = inTaskGroup("795ec4ec", "pnpm test", "/bin/sh", ["-c", "pnpm test"]);
    expect(started?.args).not.toContain("--property=OOMPolicy=continue");
    expect(started?.args.slice(-4)).toEqual(["--", "/bin/sh", "-c", "pnpm test"]);
  });
});

// A crew past its slowing point with swap full stayed slowed for over an hour, every task stuck and
// no program stopped. The recorded "Hold them at a ceiling; stop one only if holding fails" stands: the
// relief is the crew's last tenth, and a limit on the one task that holds the most.
describe("ending a slowing that failed", () => {
  const HEAVY = "infinitary-crew-795ec4ec.slice";
  const RELIEF = "infinitary-crew-795ec4ec-relief.slice";
  const set = (slice: string, ...properties: string[]) => [
    "systemctl",
    "--user",
    "set-property",
    "--runtime",
    slice,
    ...properties,
  ];
  const crewSlowedFrom = (bytes: number) => set("infinitary-crew.slice", `MemoryHigh=${bytes}`);
  const crew = `/sys/fs/cgroup${MANAGER}/infinitary.slice/infinitary-crew.slice`;
  const folders: Record<string, string> = {
    "infinitary-crew.slice": crew,
    [HEAVY]: `${crew}/${HEAVY}`,
    [RELIEF]: `${crew}/${HEAVY}/${RELIEF}`,
  };
  const appStat = `/sys/fs/cgroup${MANAGER}/app.slice/infinitary.service/memory.stat`;
  async function started(
    answers: { refuse?: string; late?: string } = {},
    files: Record<string, string> = {},
  ) {
    const unlimited = [HEAVY, RELIEF].map((slice) => [`${folders[slice]}/memory.max`, "max"]);
    const vm = ubuntuVm({ files: { ...Object.fromEntries(unlimited), ...files } });
    const run = vm.host.run;
    let pending: (() => void) | undefined;
    let starting = true;
    vm.host.run = async (file, args, env) => {
      const answer = await run(file, args, env);
      if (!args.includes("set-property")) return answer;
      if (!starting && answers.refuse && args.includes(answers.refuse))
        return { ok: false, out: "" };
      const folder = folders[args.find((arg) => arg.endsWith(".slice")) ?? ""];
      if (!folder) return answer;
      const apply = () => {
        for (const arg of args) {
          const [key, value] = arg.split("=");
          if (key === "MemoryHigh") vm.files[`${folder}/memory.high`] = value;
          if (key === "MemoryMax")
            vm.files[`${folder}/memory.max`] = value === "infinity" ? "max" : value;
        }
      };
      if (!starting && answers.late && args.includes(answers.late)) {
        pending = apply;
        return { ok: false, out: "" };
      }
      apply();
      return answer;
    };
    await startCrewGroups(vm.host);
    starting = false;
    vm.calls.length = 0;
    return {
      ...vm,
      applyLate: () => {
        if (!pending) throw new Error("Expected a timed-out set-property");
        pending();
        pending = undefined;
      },
    };
  }

  it("limits the heaviest task before it lets the crew up to its ceiling, then puts both back", async () => {
    const { host, calls } = await started();
    await liftCrew(HEAVY, 900_000_000, host);
    // The other order would let that task take the room meant for the rest.
    expect(calls).toEqual([set(RELIEF, "MemoryMax=900000000"), crewSlowedFrom(1_421_201_408)]);
    // What the line gives out stays under the slowing point meanwhile.
    expect(crewLineBytes()).toBe(1_279_081_267);
    calls.length = 0;
    await endLift([HEAVY], host);
    // The other order would let the kernel choose across every task's programs.
    expect(calls).toEqual([crewSlowedFrom(1_279_081_267), set(RELIEF, "MemoryMax=infinity")]);
  });

  // #3173: a person can limit a task by hand, and the app may take off only its own limit.
  it("leaves a person's limit on the heaviest task as they set it, one changed meanwhile included", async () => {
    const { host, files } = await started();
    const persons = `${folders[HEAVY]}/memory.max`;
    files[persons] = "1073741824";
    await liftCrew(HEAVY, 900_000_000, host);
    expect(files[persons]).toBe("1073741824");
    files[persons] = "536870912";
    await liftCrew(HEAVY, 800_000_000, host);
    await endLift([HEAVY], host);
    expect(files[persons]).toBe("536870912");
    expect(files[`${folders[RELIEF]}/memory.max`]).toBe("max");
  });

  // A limit that cannot be read is not the same as none: a blind write could raise the app's own.
  it.each([undefined, "", "unreadable"])(
    "changes nothing where the kernel does not say what limit the app has there (%s)",
    async (shown) => {
      const { host, files, calls } = await started();
      files[`${folders[RELIEF]}/memory.max`] = shown;
      await liftCrew(HEAVY, 900_000_000, host);
      expect(calls).toEqual([]);
    },
  );

  it("keeps slowing the whole crew where the heaviest task's limit is refused", async () => {
    const { host, calls } = await started({ refuse: RELIEF });
    await liftCrew(HEAVY, 900_000_000, host);
    expect(calls).toEqual([set(RELIEF, "MemoryMax=900000000")]);
  });

  it("resumes after a late task cap without issuing the timed-out write again", async () => {
    const { host, calls, applyLate } = await started({ late: RELIEF });
    await liftCrew(HEAVY, 900_000_000, host);
    expect(calls).toEqual([set(RELIEF, "MemoryMax=900000000")]);
    applyLate();
    await liftCrew(HEAVY, 900_000_000, host);
    expect(calls).toEqual([set(RELIEF, "MemoryMax=900000000"), crewSlowedFrom(1_421_201_408)]);
  });

  it("keeps the heaviest task's limit until the crew is slowed again", async () => {
    const { host, calls } = await started({ refuse: "infinitary-crew.slice" });
    await endLift([HEAVY], host);
    expect(calls).toEqual([crewSlowedFrom(1_279_081_267)]);
  });

  // systemctl gets ten seconds, and a computer short on memory is where it takes longer.
  it.each([
    { lift: "answered in time", answers: {} },
    { lift: "applied past the command's time limit", answers: { late: "MemoryHigh=13743895347" } },
  ])(
    "keeps a crew lifted when its ceiling comes down for a growing app meanwhile, its lift $lift",
    async ({ answers }) => {
      const { host, files, calls, applyLate } = await started(answers, {
        "/proc/meminfo": `MemTotal:       ${16 * 1024 * 1024} kB\n`,
      });
      files[appStat] = `anon ${2.5 * GIB}\n`;
      if ("late" in answers) {
        await liftCrew(HEAVY, 8 * GIB, host);
        applyLate();
        await refreshCrewCeiling(host);
      } else {
        // Together, as one look of the watch asks for both.
        await Promise.all([liftCrew(HEAVY, 8 * GIB, host), refreshCrewCeiling(host)]);
      }
      // 16 GiB less the app's 2.5 GiB and 1 GiB beside it, with the slowing point at the ceiling.
      expect(calls.at(-1)).toEqual(
        expect.arrayContaining([`MemoryHigh=${12.5 * GIB}`, `MemoryMax=${12.5 * GIB}`]),
      );
    },
  );

  // A late refresh can put the new hard ceiling below the old slowing point.
  it("uses a lower ceiling applied after timeout for admission, relief and restoration", async () => {
    const { host, calls, files, applyLate } = await started(
      { late: `MemoryMax=${10 * GIB}` },
      {
        "/proc/meminfo": `MemTotal:       ${16 * 1024 * 1024} kB\nSwapTotal:      ${4 * 1024 * 1024} kB\n`,
      },
    );
    await liftCrew(HEAVY, 8 * GIB, host);
    files[appStat] = `anon ${5 * GIB}\n`;
    await refreshCrewCeiling(host);
    expect(crewCeilingBytes()).toBe(13_743_895_347);
    applyLate();
    expect(crewLineBytes()).toBe(9 * GIB);
    const groups = crewGroups();
    if (groups.kind !== "on") throw new Error("Expected the crew slice");
    expect(groups.ceilingBytes).toBe(10 * GIB);
    // Half of the computer's swap, which is under a third of the lower ceiling.
    expect(groups.swapMaxBytes).toBe(2 * GIB);
    expect(crewLifted(groups, host.read)).toBe(true);
    calls.length = 0;
    await liftCrew(HEAVY, 7 * GIB, host);
    await endLift([HEAVY], host);
    expect(calls).toEqual([
      set(RELIEF, `MemoryMax=${7 * GIB}`),
      crewSlowedFrom(10 * GIB),
      crewSlowedFrom(9 * GIB),
      set(RELIEF, "MemoryMax=infinity"),
    ]);
  });
});

describe("a task's programs in its group", () => {
  it("starts a program through systemd-run in a scope of its task's slice", async () => {
    await startCrewGroups(ubuntuVm().host);
    const started = inTaskGroup("795ec4ec", "pnpm test", "/bin/sh", ["-c", "pnpm test"]);
    const unit = started?.args.find((arg) => arg.startsWith("--unit="))?.slice("--unit=".length);
    expect(unit).toMatch(/^infinitary-task-795ec4ec-[0-9a-f]{8}$/);
    expect(started).toEqual({
      args: [
        "/usr/bin/systemd-run",
        "--user",
        "--scope",
        "--quiet",
        "--collect",
        "--slice=infinitary-crew-795ec4ec-relief.slice",
        `--unit=${unit}`,
        "--property=OOMPolicy=continue",
        "--",
        "/bin/sh",
        "-c",
        "pnpm test",
      ],
      runtimeDir: "/run/user/1000",
    });
    expect(crewPrograms().find((program) => program.unit === unit)).toMatchObject({
      owner: "795ec4ec",
      program: "pnpm test",
    });
    expect(crewGroups().kind).toBe("on");
  });

  it("names an owner a dash would nest by a digest of it", () => {
    // A dash in a slice name makes a level of nesting.
    expect(ownerWord("firstmate")).toBe("firstmate");
    const word = ownerWord("task-795e");
    expect(word).toMatch(/^x[0-9a-f]{8}$/);
    expect(ownerWord("task-795e")).toBe(word);
    expect(ownerWord("task-795f")).not.toBe(word);
  });
});
