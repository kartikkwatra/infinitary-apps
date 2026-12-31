import type { MemoryStopped } from "@shared/memoryStopped";
import { expect, it, vi } from "vitest";
import type { MacMemory } from "./macMemory";
import { MemoryGuard } from "./memoryGuard";
import type { Program } from "./memoryRule";

/**
 * What the guard does around its rule (INF-24056's approved plan): it lists no
 * program at normal pressure, and a number whose program changed between the
 * listing and the stop is never signalled. Real programs and stops are
 * memoryGuard.integration.test.ts's.
 */

const GIB = 1024 ** 3;
const COMMAND: Program = {
  pid: 4242,
  parent: 10,
  group: 4242,
  birth: "1798666560.250000",
  ended: false,
  bytes: 38 * GIB,
  name: "esbuild",
};

function guard(critical: boolean, now: ReturnType<MacMemory["program"]>) {
  const programs = vi.fn(() => [COMMAND]);
  const killed: number[] = [];
  const told: MemoryStopped[] = [];
  let clock = 0;
  const memory = new MemoryGuard({
    memory: {
      reading: () => ({
        critical,
        normal: !critical,
        freeDiskBytes: 200 * GIB,
        swapUsedBytes: 0,
      }),
      programs,
      program: () => now,
    },
    place: { app: 10, installedBytes: 64 * GIB, machine: () => false },
    stops: { untold: [], add: (stop) => told.push(stop), told: () => {}, catchUp: () => {} },
    kill: (target) => killed.push(target),
    tell: () => {},
    clock: () => clock,
    now: () => 1_798_666_560_000,
    log: () => {},
  });
  const { pid, birth } = COMMAND;
  memory.changed({ put: [["root 4242", { kind: "command", owner: "795ec4ec", pid, birth }]] });
  for (let look = 0; look < 60; look += 1) {
    clock += 1_000;
    memory.look();
  }
  memory.stop();
  return { programs, killed, told };
}

it("lists no program in a minute of normal pressure", () => {
  const { programs, killed } = guard(false, COMMAND);
  expect(programs).not.toHaveBeenCalled();
  expect(killed).toEqual([]);
});

it("stops the group whose program is still the one it listed, and says so", () => {
  const { killed, told } = guard(true, COMMAND);
  expect(killed[0]).toBe(-4242);
  expect(told[0]).toMatchObject({ owner: "795ec4ec", heldBytes: 38 * GIB });
});

it.each([
  ["ended", null],
  ["was replaced by a later program", { ...COMMAND, birth: "1798669999.500000" }],
  ["moved to another group", { ...COMMAND, group: 4300 }],
])("signals and says nothing when its program %s since the listing", (_what, now) => {
  const { killed, told } = guard(true, now);
  expect(killed).toEqual([]);
  expect(told).toEqual([]);
});
