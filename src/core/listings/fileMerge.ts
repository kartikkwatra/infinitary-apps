import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git } from "../workspace/git";
import { withoutStamp } from "./ownCopy";

/**
 * One file's three-way merge (docs/listing-share.md, "A new version"), which
 * says whether a copy still holds a change someone made. Text merges by
 * git's own line rules, an item's manifest key by key, since two people
 * changing two of its facts never clash, and a picture only as a whole.
 */

/** One side's bytes, or undefined where that side has no such file. */
export type FileSide = Buffer | undefined;
export type FileSides = {
  /** Before either side changed it. */
  base: FileSide;
  ours: FileSide;
  theirs: FileSide;
};

const CLASH = "clash" as const;
export type Merged = { bytes: FileSide } | typeof CLASH;

/** How git tells a binary file. */
const BINARY_SNIFF = 8_000;
export const isText = (side: FileSide) => !side?.subarray(0, BINARY_SNIFF).includes(0);

export const sameBytes = (a: FileSide, b: FileSide) =>
  a === undefined || b === undefined ? a === b : a.equals(b);

type Facts = Record<string, unknown>;

/** A manifest's own facts, without the version, which every share raises, and the app's stamp. */
export function manifestFacts(bytes: FileSide): Facts | undefined {
  try {
    const read: unknown = JSON.parse(withoutStamp(bytes?.toString("utf8") ?? ""));
    if (typeof read !== "object" || read === null || Array.isArray(read)) return undefined;
    const { version: _version, ...facts } = read as Facts;
    return facts;
  } catch {
    return undefined;
  }
}

export const isManifest = (path: string) => path === "manifest.json" || path === "runbook.json";

export const sameFact = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether two sides hold one file alike: a manifest by its facts, since every version raises its number. */
export function sameFile(path: string, a: FileSide, b: FileSide): boolean {
  if (sameBytes(a, b)) return true;
  const facts = isManifest(path) ? manifestFacts(a) : undefined;
  return facts !== undefined && sameFact(facts, manifestFacts(b));
}

function mergeManifests({ base, ours, theirs }: FileSides): Merged | undefined {
  const [was, held, brought] = [base, ours, theirs].map(manifestFacts);
  if (!was || !held || !brought || !ours) return undefined;
  const merged = JSON.parse(ours.toString("utf8")) as Facts;
  for (const key of new Set([...Object.keys(was), ...Object.keys(brought)])) {
    if (sameFact(was[key], brought[key]) || sameFact(held[key], brought[key])) continue;
    if (!sameFact(was[key], held[key])) return CLASH;
    if (brought[key] === undefined) delete merged[key];
    else merged[key] = brought[key];
  }
  return { bytes: Buffer.from(`${JSON.stringify(merged, null, 2)}\n`) };
}

/**
 * `ours` with what `theirs` changed since `base`. `clash` where both changed
 * the same or neighboring lines, one picture, or one side's file the other took away.
 */
export async function mergeFile(
  /** A folder of the app's own, where git works on copies. */
  scratchDir: string,
  path: string,
  sides: FileSides,
): Promise<Merged> {
  const { base, ours, theirs } = sides;
  if (sameBytes(base, theirs) || sameBytes(ours, theirs)) return { bytes: ours };
  if (sameBytes(base, ours)) return { bytes: theirs };
  if (!ours || !theirs) return CLASH;
  if (isManifest(path)) {
    const merged = mergeManifests(sides);
    if (merged) return merged;
  }
  if (![base, ours, theirs].every(isText)) return CLASH;
  return mergeText(scratchDir, { base: base ?? Buffer.alloc(0), ours, theirs });
}

/** `ours` with each part of the change `from` → `to` git can place in it, and its own lines where the two meet. */
export async function withParts(
  scratchDir: string,
  ours: Buffer,
  { from, to }: { from: Buffer; to: Buffer },
): Promise<Buffer> {
  if (from.equals(to) || ours.equals(to)) return ours;
  if (ours.equals(from)) return to;
  const merged = await mergeText(scratchDir, { base: from, ours, theirs: to }, "--ours");
  return merged === CLASH ? ours : (merged.bytes ?? ours);
}

async function mergeText(
  scratchDir: string,
  sides: { base: Buffer; ours: Buffer; theirs: Buffer },
  ...settle: string[]
): Promise<Merged> {
  const dir = join(scratchDir, `merge-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  try {
    for (const [name, bytes] of Object.entries(sides)) await writeFile(join(dir, name), bytes);
    try {
      await git(dir, ["merge-file", "--quiet", ...settle, "ours", "base", "theirs"]);
    } catch (caught) {
      // Git exits with the number of clashes, at most 127, and with more for a failure.
      const { code } = caught as { code?: unknown };
      if (typeof code === "number" && code > 0 && code <= 127) return CLASH;
      throw caught;
    }
    return { bytes: await readFile(join(dir, "ours")) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
