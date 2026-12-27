import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./scratchDirs";

/**
 * Runs as one computer's journal recorded them on 2026-12-27: minutes, declared
 * MiB at 4 processors, and which task started each.
 */
export const RECORDED: readonly [minutes: number, mib: number, task: number][] = [
  [0.18, 5500, 0],
  [6.4, 5500, 0],
  [0.24, 5500, 0],
  [4.81, 5500, 0],
  [3.42, 5500, 0],
  [2.16, 5500, 0],
  [1.03, 5500, 0],
  [0.43, 5500, 1],
  [0.88, 5500, 1],
  [0.9, 5500, 1],
  [0.07, 5500, 1],
  [0.05, 5500, 1],
  [0.04, 5500, 1],
  [0.04, 5500, 1],
  [0.03, 5500, 1],
  [0.33, 5500, 1],
  [3.42, 5500, 1],
  [0.03, 5500, 1],
  [0.45, 5500, 1],
  [0.92, 5500, 2],
  [0.02, 5500, 2],
  [0.02, 5500, 2],
  [1.05, 5500, 2],
  [3.25, 5500, 2],
  [0.18, 5500, 2],
  [0.1, 5500, 2],
  [0.58, 5500, 2],
  [8.13, 5500, 2],
  [0.63, 5500, 2],
  [0.35, 5500, 2],
  [0.1, 5500, 2],
  [0.09, 5500, 2],
  [0.89, 5500, 3],
  [0.83, 5500, 3],
  [6.28, 6000, 4],
  [0.39, 5500, 3],
  [0.84, 5500, 3],
  [0.4, 5500, 3],
  [0.36, 5500, 3],
  [0.08, 5500, 3],
  [6.53, 5500, 3],
  [0.36, 5500, 3],
  [3.11, 5500, 3],
  [6.25, 5500, 3],
  [1.04, 6000, 4],
  [0.05, 5500, 3],
  [0.63, 5500, 3],
  [4.2, 6000, 4],
];

export const START = Date.parse("2026-12-27T06:00:00.000Z");
export const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();
export const demandOf = (mib: number) => ({ cpu: 4, memoryBytes: mib * 1024 ** 2 });

/** One ended run's journal lines, joining at `from` minutes and starting at once. */
export function runLines(
  hold: string,
  from: number,
  minutes: number,
  of: { mib?: number; task?: number; command?: string } = {},
): object[] {
  const demand = demandOf(of.mib ?? 5500);
  const base = { taskId: `task-${of.task ?? 0}`, hold, demand };
  return [
    { at: at(from), event: "wait", ...base, ...(of.command ? { command: of.command } : {}) },
    { at: at(from), event: "admit", ...base },
    { at: at(from + minutes), event: "release", ...base, why: "its process group ended" },
  ];
}

export function journalOf(lines: readonly object[]): string {
  const file = join(scratchDir("run-forecast-"), "journal.jsonl");
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return file;
}

/** The recorded runs one after another, ten minutes apart. */
export const recordedLines = () =>
  RECORDED.flatMap(([minutes, mib, task], i) =>
    runLines(`past-${i}`, i * 10, minutes, { mib, task }),
  );
