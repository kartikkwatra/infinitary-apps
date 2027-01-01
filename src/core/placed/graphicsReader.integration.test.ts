import { chmodSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { GRAPHICS_SILENT_MS, GraphicsReader } from "./graphicsReader";
import { graphicsProgram } from "./macGraphics";
import { ResourceSampler } from "./resourceSampler";

// INF-19706: "A fault while reading a Mac's graphics chip use costs that reading only, and never
// stops Infinitary". Alpha 280's main process ended inside CFArrayGetCount (INF-19698), which no
// JavaScript catches; the stand-in ends its own process the same way, by a signal, in the middle of
// a read, or hangs there. SIGKILL rather than SIGSEGV, so macOS raises no crash alert on the Mac that runs this.
const WINDOW_SERVER = 199;
const STAND_IN = `#!/bin/sh
while read -r asked; do
  if [ -e "$0.fault" ]; then
    fault=$(cat "$0.fault")
    rm "$0.fault"
    while [ "$fault" = hangs ]; do :; done
    [ "$fault" = garbles ] && echo '{"busy":'
    [ "$fault" = ends ] && kill -KILL $$
  fi
  echo '{"busy":0.21,"times":[[${WINDOW_SERVER},803802.99]]}'
done
`;
const readers: GraphicsReader[] = [];
afterEach(() => {
  for (const reader of readers.splice(0)) reader.dispose();
});

/** The program's own lines from a script, which runs on every system the project tests on. */
function standIn(): string {
  const program = join(scratchDir("infinitary-graphics-"), "reader");
  writeFileSync(program, STAND_IN);
  chmodSync(program, 0o755);
  return program;
}

it("keeps the process list, without graphics figures, when the reader's process ends mid-read, and has them again at the next reading", async () => {
  const program = standIn();
  const started: HostChildProcess[] = [];
  const programs = graphicsProgram(program);
  const spawner: HostChildSpawner = {
    spawn: () => {
      const child = programs.spawn();
      started.push(child);
      return child;
    },
  };
  const graphics = new GraphicsReader(spawner);
  readers.push(graphics);
  // Up and answering before the first reading, as in an app that has run for a while.
  await vi.waitFor(async () => expect((await graphics.read()).busy).toBe(0.21));

  const listed: (number | undefined)[][] = [];
  let passes = 0;
  const sampler = new ResourceSampler({
    memory: () => ({ totalBytes: 64 * 1024 ** 3, freeBytes: 30 * 1024 ** 3 }),
    cpus,
    graphics,
    processes: async () => {
      passes += 1;
      // A reading lists the programs twice; the fault comes with its second listing.
      if (passes === 2) writeFileSync(`${program}.fault`, "ends");
      const began = performance.now();
      const row = { parent: 1, started: "Tue Nov  3 21:25:10 2026", residentBytes: 310_240 };
      return {
        rows: [
          { ...row, pid: WINDOW_SERVER, group: WINDOW_SERVER },
          { ...row, pid: 228, group: 228 },
        ],
        began,
        ended: performance.now(),
        beganWall: Date.now(),
      };
    },
    observed: (_observation, rows) => listed.push((rows ?? []).map((row) => row.graphicsMs)),
  });
  const faulted = await sampler.read();
  expect(faulted).toMatchObject({ status: "sampled", processes: { processCount: 2 } });
  expect(faulted).not.toHaveProperty("graphics");
  expect(listed).toEqual([[undefined, undefined]]);

  await vi.waitFor(async () => {
    await sampler.read();
    expect(listed.at(-1)).toEqual([803_802.99, 0]);
  });
  expect(started).toHaveLength(2);
});

it("goes on without a process stuck in a read, ends it, and asks a new one", async () => {
  const program = standIn();
  const programs = graphicsProgram(program);
  const ends: Promise<void>[] = [];
  let clock = 0;
  const graphics = new GraphicsReader(
    {
      spawn: () => {
        const child = programs.spawn();
        ends.push(new Promise((resolve) => child.onExit(() => resolve())));
        return child;
      },
    },
    () => clock,
  );
  readers.push(graphics);
  await vi.waitFor(async () => expect((await graphics.read()).busy).toBe(0.21));

  writeFileSync(`${program}.fault`, "hangs");
  expect(await graphics.read()).toEqual({});
  expect(await graphics.read()).toEqual({});
  expect(ends).toHaveLength(1);
  clock = GRAPHICS_SILENT_MS;
  await graphics.read();
  await ends[0];
  await vi.waitFor(async () => expect((await graphics.read()).busy).toBe(0.21));
  expect(ends).toHaveLength(2);
});

it.each([
  ["whose answer is garbled", () => standIn(), "garbles"],
  ["that cannot start", () => join(scratchDir("infinitary-graphics-"), "missing"), undefined],
])("goes on without a program %s, and lets it go", async (_name, made, fault) => {
  const program = made();
  if (fault) writeFileSync(`${program}.fault`, fault);
  let ended = 0;
  const graphics = new GraphicsReader({
    spawn: () => {
      const child = graphicsProgram(program).spawn();
      child.onExit(() => {
        ended += 1;
      });
      return child;
    },
  });
  readers.push(graphics);
  expect(await graphics.read()).toEqual({});
  await vi.waitFor(() => expect(ended).toBe(1));
});
