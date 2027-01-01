import { cutText } from "@shared/textCut";
import {
  type FileSide,
  isManifest,
  isText,
  manifestFacts,
  mergeFile,
  sameBytes,
  withParts,
} from "./fileMerge";
import { bytesIn, CHANGE_WORDS_MAX, type ItemPlace, isStamped, withoutStamp } from "./ownCopy";
import type { KeptChange } from "./sharedCopyStore";

/**
 * Holds a change the person kept to themself back from a new version
 * (docs/listing-share.md, "Linked copies"): a drafted file may not hold a
 * line that change brought and the shared copy lacks, nor lack one it took
 * away and the shared copy still has.
 */

/** Shorter lines, such as a closing bracket, say nothing about where they came from. */
const TELLING_CHARS = 4;
const isTelling = (line: string) => line.length >= TELLING_CHARS;

/** Lines a refusal quotes from one file before it only counts the rest. */
const KEPT_LINES_SHOWN = 5;

/** What of a kept change one drafted file holds. */
export type HeldFile = {
  path: string;
  /** Lines to take out of the draft. */
  lines: string[];
  /** Lines to put back in it. */
  back: string[];
};

/** A kept change a draft would publish, with what each file holds of it. */
export type HeldChange = { change: KeptChange; files: HeldFile[] };

/** One file before the kept change and after it, as the shared copy has it now, and as drafted. */
export type KeptSides = { from: FileSide; to: FileSide; shared: FileSide; draft: FileSide };

/** Each kept change a draft would publish. */
export async function keptInDraft(
  place: ItemPlace,
  kept: readonly KeptChange[],
  scratchDir: string,
  /** One file as the shared copy has it now, and as the draft has it. */
  sidesOf: (path: string) => Promise<Pick<KeptSides, "shared" | "draft">>,
): Promise<HeldChange[]> {
  const found: HeldChange[] = [];
  for (const change of kept) {
    const files: HeldFile[] = [];
    for (const path of change.files) {
      const plain = (side: FileSide) =>
        side && isStamped(place.kind, path) ? Buffer.from(withoutStamp(side.toString())) : side;
      const { shared, draft } = await sidesOf(path);
      const held = await heldIn(scratchDir, path, {
        from: await bytesIn(place, change.from, path, scratchDir),
        to: await bytesIn(place, change.to, path, scratchDir),
        shared: plain(shared),
        draft: plain(draft),
      });
      if (held) files.push({ path, ...held });
    }
    if (files.length > 0) found.push({ change, files });
  }
  return found;
}

const linesOf = (side: FileSide) =>
  (side?.toString("utf8") ?? "").split("\n").map((line) => line.trim());

/** The lines of `a` that `b` holds fewer times. */
function beyond(a: FileSide, b: FileSide): string[] {
  const left = new Map<string, number>();
  for (const line of linesOf(b)) left.set(line, (left.get(line) ?? 0) + 1);
  return linesOf(a).filter((line) => {
    const count = left.get(line) ?? 0;
    left.set(line, count - 1);
    return count <= 0;
  });
}

/** What only the change brought or took away, by whole lines of the four sides. */
function onlyIn(sides: readonly (readonly string[])[]): Omit<HeldFile, "path"> | undefined {
  const [from, to, shared, draft] = sides.map((lines) => new Set(lines)) as [
    Set<string>,
    Set<string>,
    Set<string>,
    Set<string>,
  ];
  const lines = [...to].filter((line) => !from.has(line) && !shared.has(line) && draft.has(line));
  const back = [...from].filter((line) => !to.has(line) && shared.has(line) && !draft.has(line));
  return lines.length > 0 || back.length > 0 ? { lines, back } : undefined;
}

/** A manifest's facts one to a line, each entry of a list its own, so a comma or the layout tells nothing. */
function factLines(value: unknown, name = ""): string[] {
  if (value === undefined) return [];
  if (typeof value !== "object" || value === null) return [`${name}${JSON.stringify(value)}`];
  if (Array.isArray(value)) return value.map((one) => `${name}${JSON.stringify(one)}`);
  return Object.entries(value).flatMap(([key, one]) => factLines(one, `${name}${key}: `));
}

/** What of the kept change `from` → `to` the draft would publish, or undefined for nothing. */
export async function heldIn(
  scratchDir: string,
  path: string,
  { from, to, shared, draft }: KeptSides,
): Promise<Omit<HeldFile, "path"> | undefined> {
  if (sameBytes(from, to) || sameBytes(draft, shared)) return undefined;
  if (!draft)
    return to
      ? undefined
      : { lines: [], back: isText(shared) ? linesOf(shared).filter(Boolean) : [] };
  if (![from, to, shared, draft].every(isText))
    return sameBytes(draft, to) || (!from && !shared) ? { lines: [], back: [] } : undefined;
  const sides = [from, to, shared, draft];
  if (isManifest(path)) {
    const facts = sides.map(manifestFacts);
    if (facts.every((one, at) => one || !sides[at]))
      return onlyIn(facts.map((one) => factLines(one)));
  }
  const told = onlyIn(sides.map((side) => linesOf(side).filter(isTelling)));
  const lines = new Set(told?.lines);
  const back = new Set(told?.back);
  // Shorter lines, and one more or one fewer of a line others hold too, only git tells apart.
  const nothing = Buffer.alloc(0);
  const [before, after, sharedNow] = [from ?? nothing, to ?? nothing, shared ?? nothing];
  const without = await withParts(scratchDir, sharedNow, { from: after, to: before });
  // The part of it the shared copy has already is no secret of theirs.
  const known = await withParts(scratchDir, before, { from: without, to: sharedNow });
  const clean = await withParts(scratchDir, draft, { from: after, to: known });
  for (const line of beyond(draft, clean)) lines.add(line);
  for (const line of beyond(clean, draft)) back.add(line);
  // Beside another change git cannot tell them apart either, so there a short line counts too.
  const short = onlyIn(sides.map((side) => linesOf(side).filter((line) => line !== "")));
  const beside = { base: after, ours: draft, theirs: known };
  if (short && (await mergeFile(scratchDir, path, beside)) === "clash") {
    for (const line of short.lines) lines.add(line);
    for (const line of short.back) back.add(line);
  }
  // An empty file of theirs has no line to tell it by.
  const whole = !sameBytes(clean, draft) || (!from && !shared && sameBytes(draft, to));
  return whole || lines.size > 0 || back.size > 0
    ? { lines: [...lines], back: [...back] }
    : undefined;
}

/** What one file holds of a kept change, as a refusal quotes it. */
export function heldLines({ path, lines, back }: HeldFile): string {
  const quoted = (all: readonly string[]) => {
    const shown = all
      .filter((line) => line !== "")
      .slice(0, KEPT_LINES_SHOWN)
      .map((line) => JSON.stringify(cutText(line, CHANGE_WORDS_MAX)));
    const more = all.length - shown.length;
    // i18n-exempt: served to the crewmate as the share command's refusal
    return `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  };
  // i18n-exempt: served to the crewmate as the share command's refusal
  const said = [
    ...(lines.length > 0 ? [quoted(lines)] : []),
    ...(back.length > 0 ? [`put back ${quoted(back)}`] : []),
  ];
  // i18n-exempt: served to the crewmate as the share command's refusal
  return `${path}: ${said.join("; ") || "leave the file as the shared copy has it"}`;
}
