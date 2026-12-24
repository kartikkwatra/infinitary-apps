import { describe, expect, it } from "vitest";
import type { Held } from "./loadRunCalls";
import type { ProcessReading } from "./processResources";
import { RunPrograms, type ServedBy } from "./runPrograms";
import { publishedPorts } from "./runServers";

/**
 * INA-38's goal: a heavy run has the programs it starts outside its process
 * group and the warm daemons it works through. Rows are a table's own shape:
 * A's build client (110) starts a Gradle daemon (200) in a group of its own,
 * which forks a test worker (201); B is another task's run beside it.
 */

const row = (pid: number, parent: number, group: number, bornMs = 5_000): ProcessReading => ({
  pid,
  parent,
  group,
  started: `linux:${pid}`,
  bornMs,
  residentBytes: 1,
});
const run = (id: string, pid: number): Held => ({
  id,
  taskId: id,
  demand: { cpu: 1, memoryBytes: 1 },
  pid,
  started: `linux:${pid}`,
  state: "running",
  admitted: 1_000,
});
const A = run("a", 100);
const B = run("b", 300);
const shell = row(50, 1, 50);
const clientA = [row(100, 50, 100), row(110, 100, 100)];
const clientB = [row(300, 50, 300), row(310, 300, 300)];

function programs(served: () => ServedBy[] = () => []) {
  let at = 0;
  let looks = 0;
  const known = new RunPrograms(async () => {
    looks++;
    return served();
  });
  return {
    looks: () => looks,
    containerRuns: () => known.takeContainerRuns(),
    /** One reading, and the look at connections it starts. */
    read: async (rows: ProcessReading[], held: Held[]) => {
      at += 2_000;
      const runs = known.read(rows, held, at);
      await new Promise((resolve) => setImmediate(resolve));
      return runs;
    },
  };
}

describe("a heavy run's programs", () => {
  it("keeps what the run started once it leaves the group and loses its parent", async () => {
    const f = programs();
    const first = await f.read([shell, ...clientA, row(200, 110, 200), row(201, 200, 200)], [A]);
    expect([first.get(200), first.get(201), first.get(50)]).toEqual([["a"], ["a"], undefined]);
    // The client that started the daemon has exited, and the daemon forks another worker.
    const alone = [shell, row(100, 50, 100), row(200, 1, 200), row(202, 200, 200)];
    const later = await f.read(alone, [A]);
    expect([later.get(200), later.get(202)]).toEqual([["a"], ["a"]]);
    // Its run has left the line: the memory is no run's, and known not to be new.
    expect((await f.read(alone, [])).get(200)).toEqual([]);
    // Another program under the same number is not the daemon.
    const reused = { ...row(200, 1, 200), started: "linux:999" };
    expect((await f.read([shell, reused], [A])).get(200)).toBeUndefined();
  });

  it("gives a daemon two runs share to both, the line counting it for the first", async () => {
    const f = programs(() => [{ client: 310, server: 200 }]);
    const rows = [shell, ...clientA, row(200, 110, 200), row(201, 200, 200), ...clientB];
    await f.read(rows, [A, B]);
    const both = await f.read(rows, [A, B]);
    expect([both.get(200), both.get(201)]).toEqual([
      ["a", "b"],
      ["a", "b"],
    ]);
    expect((await f.read(rows, [B])).get(200)).toEqual(["b"]);
  });

  it("does not follow a shared daemon back into another build's", async () => {
    // Daemon 200 is A's and 400 is B's; both work through Kotlin daemon 500, which calls back.
    const f = programs(() => [
      { client: 400, server: 500 },
      { client: 500, server: 200 },
      { client: 500, server: 400 },
    ]);
    const rows = [
      ...[shell, ...clientA, row(200, 110, 200), row(500, 200, 500)],
      ...[...clientB, row(400, 310, 400)],
    ];
    for (const _ of [1, 2, 3]) await f.read(rows, [A, B]);
    const runs = await f.read(rows, [A, B]);
    expect([runs.get(200), runs.get(400), runs.get(500)]).toEqual([["a"], ["b"], ["a", "b"]]);
  });

  it("counts a container begun after the run, never an older one or the run's own crewmate", async () => {
    const f = programs(() => [
      { client: 110, server: 600, container: [600, 601] },
      { client: 110, server: 601, container: [600, 601] },
      { client: 110, server: 700, container: [700, 701] },
      { client: 110, server: 50 },
    ]);
    const rows = [
      ...[shell, ...clientA, row(600, 9, 600, 2_000), row(601, 600, 600, 2_100)],
      // An older container's newest program began during the run.
      ...[row(700, 9, 700, 500), row(701, 700, 700, 2_000)],
    ];
    await f.read(rows, [A]);
    const runs = await f.read(rows, [A]);
    expect([600, 601, 700, 701, 50].map((pid) => runs.get(pid))).toEqual([
      ["a"],
      ["a"],
      undefined,
      undefined,
      undefined,
    ]);
    // INA-64: a command a container served is kept on this computer.
    expect(f.containerRuns()).toEqual(["a"]);
    expect(f.containerRuns()).toEqual([]);
  });

  it("looks at each of a run's first readings, then every ten seconds, and never with no run", async () => {
    const f = programs();
    await f.read([shell], []);
    expect(f.looks()).toBe(0);
    for (let reading = 0; reading < 14; reading++) await f.read([shell, ...clientA], [A]);
    expect(f.looks()).toBe(6);
  });
});

it("reads the ports docker lists as published on this computer", () => {
  const id = "ab".repeat(32);
  expect(
    publishedPorts(
      `${id}\t127.0.0.1:8880->8880/tcp, 10200/tcp\nother\t0.0.0.0:3000-3001->3000-3001/tcp, [::]:3000-3001->3000-3001/tcp\nplain\t\n`,
    ),
  ).toEqual(
    new Map([
      [8880, id],
      [3000, "other"],
      [3001, "other"],
    ]),
  );
});
