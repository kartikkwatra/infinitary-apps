import { readFile } from "node:fs/promises";
import type { MacMemory } from "./macMemory";

/** Well inside the second between two of the guard's looks. */
const READ_EVERY_MS = 100;

/**
 * A development run's memory reading, set in a file by a test: nothing ever
 * makes a computer truly short of memory to try the limit. Each field the file
 * leaves out reads as a computer with plenty; the programs stay the real ones.
 */
export async function setReading(memory: MacMemory, path: string): Promise<MacMemory> {
  type Set = Partial<ReturnType<MacMemory["reading"]>> & { installedBytes?: number };
  let now: Set = {};
  const read = async () => {
    // A file read while it is written over keeps the reading before.
    now = await readFile(path, "utf8")
      .then((text) => JSON.parse(text) as Set)
      .catch(() => now);
  };
  await read();
  setInterval(() => void read(), READ_EVERY_MS).unref();
  return {
    ...memory,
    reading: () => {
      const { critical = false, freeDiskBytes = null, swapUsedBytes = null } = now;
      return { critical, normal: !critical, freeDiskBytes, swapUsedBytes };
    },
    installedBytes: () => now.installedBytes ?? memory.installedBytes(),
  };
}
