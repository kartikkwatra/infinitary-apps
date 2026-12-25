import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AppendLog, type LineSpot, lineAt } from "./appendLog";

/** Every line `log` reads back, with where it says each one sits. */
function scanned(log: AppendLog): { value: unknown; spot: LineSpot }[] {
  const lines: { value: unknown; spot: LineSpot }[] = [];
  log.scan(
    (value) => value,
    (value, spot) => {
      lines.push({ value, spot });
    },
  );
  return lines;
}

describe("an append-only log", () => {
  // A spot counts bytes, not characters: these lines hold characters of more than one byte.
  it("reads back every line it appended, each also by itself where it says it sits, however long", async () => {
    const log = new AppendLog(join(scratchDir("append-log-"), "calls.jsonl"));
    const values = [
      { n: 1 },
      { text: "é".repeat(1_500_000) },
      "ünïcode",
      { text: "a".repeat(3 * 1024 * 1024) },
      { n: 5 },
    ];
    const first = log.appendThenSync(values.slice(0, 2));
    const second = log.appendThenSync(values.slice(2));
    await Promise.all([first.synced, second.synced]);
    const spots = [...first.spots, ...second.spots];

    expect(scanned(log)).toEqual(values.map((value, index) => ({ value, spot: spots[index] })));
    expect(log.read((value) => value)).toEqual(values);
    expect(await Promise.all(spots.map((spot) => lineAt(log.file, spot)))).toEqual(values);
  });

  it("reads a line a stop cut short as absent, and starts the next append on a line of its own", async () => {
    const file = join(scratchDir("append-log-"), "calls.jsonl");
    writeFileSync(file, `${JSON.stringify({ n: 1 })}\n{"n":`);
    const log = new AppendLog(file);
    const { spots, synced } = log.appendThenSync([{ n: 2 }]);
    await synced;

    expect(readFileSync(file, "utf8")).toBe(`{"n":1}\n{"n":\n{"n":2}\n`);
    expect(scanned(log)).toEqual([
      { value: { n: 1 }, spot: { at: 0, bytes: 7 } },
      { value: { n: 2 }, spot: spots[0] },
    ]);
    expect(await lineAt(file, spots[0] as LineSpot)).toEqual({ n: 2 });
  });

  it("reads nothing at a spot the file no longer holds whole", async () => {
    const file = join(scratchDir("append-log-"), "calls.jsonl");
    const log = new AppendLog(file);
    const { spots, synced } = log.appendThenSync([{ n: 1 }, { n: 2 }]);
    await synced;
    writeFileSync(file, `${JSON.stringify({ n: 2 })}\n`);

    expect(await lineAt(file, spots[1] as LineSpot)).toBeUndefined();
    expect(await lineAt(join(file, "..", "gone.jsonl"), spots[0] as LineSpot)).toBeUndefined();
  });
});
