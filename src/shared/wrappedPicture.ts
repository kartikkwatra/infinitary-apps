import { z } from "zod";
import { USAGE_WRAPPED_PERIODS, type UsageWrappedQuery } from "./usageReadArgs";
import type { UsageWrapped } from "./usageWrapped";

/**
 * The Wrapped picture's rules (docs/usage.md, "Wrapped"; INF-8916's
 * approved plan): which looks there are, which numbers each shows, and how
 * pressing a number on the picture swaps it for another. Pure, so the view,
 * its tests and a later surface read the same rules.
 */

/** The looks the captain chose for the first build, in the order the view offers them. */
export const WRAPPED_LOOKS = ["tiles", "ring", "orbit"] as const;
export type WrappedLook = (typeof WRAPPED_LOOKS)[number];

export const WRAPPED_COLORS = ["space", "ember", "day"] as const;
export type WrappedColors = (typeof WRAPPED_COLORS)[number];

/**
 * The numbers a picture can show. `course` is the share of decisions where
 * the captain changed the crew's recommendation (Overruled), and `calls`
 * the decisions made.
 */
export const WRAPPED_NUMBERS = [
  "tasks",
  "day",
  "cost",
  "course",
  "hours",
  "peak",
  "merged",
  "run",
  "models",
  "calls",
  "tokens",
] as const;
export type WrappedNumber = (typeof WRAPPED_NUMBERS)[number];

/** What the view opens on: the approved plan's wrapped_plan settings (version 2). */
export const WRAPPED_DEFAULTS: {
  look: WrappedLook;
  colors: WrappedColors;
  order: readonly WrappedNumber[];
} = {
  look: "tiles",
  colors: "space",
  order: WRAPPED_NUMBERS,
};

/**
 * The Wrapped options as saved with the look (`Appearance.usageWrapped`).
 * Every value is an open string, so a look, colors or number a later build
 * adds never makes an older build's or view's read of the whole look fail;
 * `wrappedChoices` drops what this build does not know.
 */
export const usageWrappedSavedSchema = z.strictObject({
  look: z.string().max(32),
  colors: z.string().max(32),
  period: z.string().max(32),
  name: z.string().max(256),
  order: z.array(z.string().max(32)).max(64),
});
export type UsageWrappedSaved = z.infer<typeof usageWrappedSavedSchema>;

/** The options the view opens on: the saved ones this build knows, the plan's defaults for the rest. */
export type WrappedChoices = {
  look: WrappedLook;
  colors: WrappedColors;
  period: UsageWrappedQuery["period"];
  name: string;
  order: readonly WrappedNumber[];
};

function oneOf<T extends string>(list: readonly T[], value: string | undefined, fallback: T): T {
  return list.find((item) => item === value) ?? fallback;
}

/**
 * The saved options as this build reads them. The order keeps each known
 * number once, in its saved place, and puts every number it lacks after
 * them in the default order, so a swap always has its whole list.
 */
export function wrappedChoices(saved: UsageWrappedSaved | undefined | null): WrappedChoices {
  const known = (saved?.order ?? []).filter((number): number is WrappedNumber =>
    (WRAPPED_NUMBERS as readonly string[]).includes(number),
  );
  const kept = [...new Set(known)];
  return {
    look: oneOf(WRAPPED_LOOKS, saved?.look, WRAPPED_DEFAULTS.look),
    colors: oneOf(WRAPPED_COLORS, saved?.colors, WRAPPED_DEFAULTS.colors),
    period: oneOf(USAGE_WRAPPED_PERIODS, saved?.period, "year"),
    name: saved?.name ?? "",
    order: [...kept, ...WRAPPED_DEFAULTS.order.filter((number) => !kept.includes(number))],
  };
}

/** The numbers that can take a look's largest place: counts and measures, never the best weekday, the longest run, the decisions made or the models used. */
export const LEAD_NUMBERS: ReadonlySet<WrappedNumber> = new Set([
  "tasks",
  "hours",
  "course",
  "peak",
  "cost",
  "tokens",
  "merged",
]);

/** How many numbers each look has room for, its lead included. */
export const LOOK_ROOM: Readonly<Record<WrappedLook, number>> = {
  tiles: 5,
  ring: 4,
  orbit: 4,
};

/** Below this many recorded days a picture draws only its own days, never a mostly empty period. */
export const SHORT_RECORD_DAYS = 100;

/** The numbers the read answered: one nothing in the record feeds is absent, so it never shows. */
export function presentNumbers(read: UsageWrapped): ReadonlySet<WrappedNumber> {
  const present = new Set<WrappedNumber>();
  if (read.finished !== undefined) present.add("tasks");
  if (read.bestDay !== undefined) present.add("day");
  if (read.cost !== undefined && read.cost > 0) present.add("cost");
  if (read.decisions) {
    present.add("course");
    present.add("calls");
  }
  if (read.crewMs !== undefined) present.add("hours");
  if (read.peakCrew !== undefined) present.add("peak");
  if (read.merged !== undefined) present.add("merged");
  if (read.longestRunDays !== undefined) present.add("run");
  if (read.models.length > 0) present.add("models");
  if (read.tokens !== undefined && read.tokens > 0) present.add("tokens");
  return present;
}

/**
 * The numbers a look shows, in their places, lead first. The lead is the
 * first number in `order` that can lead (Crew orbit's is always peak crew
 * while the read has it); the rest follow in `order` until the look is full.
 */
export function shownNumbers(
  look: WrappedLook,
  order: readonly WrappedNumber[],
  present: ReadonlySet<WrappedNumber>,
): WrappedNumber[] {
  const available = order.filter((number) => present.has(number));
  const lead =
    look === "orbit" && present.has("peak")
      ? "peak"
      : (available.find((number) => LEAD_NUMBERS.has(number)) ?? available[0]);
  if (lead === undefined) return [];
  return [lead, ...available.filter((number) => number !== lead)].slice(0, LOOK_ROOM[look]);
}

/** `order` with `a` and `b` in each other's places. */
export function swapNumbers(
  order: readonly WrappedNumber[],
  a: WrappedNumber,
  b: WrappedNumber,
): WrappedNumber[] {
  return order.map((number) => (number === a ? b : number === b ? a : number));
}

/**
 * What the menu of the number in `place` offers: every number that, swapped
 * with it, lands in that very place. So each choice changes the picture, a
 * look offers only what it has room to draw, the lead offers only numbers
 * that can lead, and Crew orbit's other places never offer peak crew.
 */
export function placeChoices(
  look: WrappedLook,
  order: readonly WrappedNumber[],
  present: ReadonlySet<WrappedNumber>,
  place: number,
): WrappedNumber[] {
  const shown = shownNumbers(look, order, present);
  const here = shown[place];
  if (here === undefined) return [];
  return order.filter(
    (number) =>
      number !== here &&
      present.has(number) &&
      shownNumbers(look, swapNumbers(order, here, number), present)[place] === number,
  );
}

/**
 * The days a picture draws, oldest first: the period's own days, or only
 * the recorded ones when they span fewer than `SHORT_RECORD_DAYS`.
 */
export function drawnDays(read: UsageWrapped): UsageWrapped["days"] {
  if (!read.firstDay || !read.lastDay) return [];
  const first = read.days.findIndex((day) => day.date === read.firstDay);
  const last = read.days.findIndex((day) => day.date === read.lastDay);
  if (first < 0 || last < first) return read.days;
  const recorded = read.days.slice(first, last + 1);
  return recorded.length < SHORT_RECORD_DAYS ? recorded : read.days;
}
